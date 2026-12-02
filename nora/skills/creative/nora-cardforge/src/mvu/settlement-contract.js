const { settleState, createSettlementSchema } = require('./settlement-runtime');

function normalizeMechanics(input, contract, { resolveFieldSchema, validateValue }) {
  if (input === undefined) return undefined;
  const fail = message => { throw Object.assign(Error(`MVU mechanics: ${message}`), { code: 'MVU_MECHANICS_INVALID' }); };
  const shape = (value, required, optional = []) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => ![...required, ...optional].includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail(`expected ${required.join(', ')}`);
  };
  const nodeAt = parts => {
    const node = resolveFieldSchema(contract, parts);
    if (!node) fail(`unknown path ${JSON.stringify(parts)}`);
    return node;
  };
  const list = (value, location, allowEmpty = false) => {
    if (!Array.isArray(value) || (!allowEmpty && !value.length) || value.length > 128) fail(`${location} needs ${allowEmpty ? '0' : '1'}–128 items`);
  };
  shape(input, ['command', 'actions'], ['derived']);
  const command = nodeAt(input.command);
  const properties = command.properties;
  if (command.type !== 'object' || Object.keys(properties).sort().join(',') !== 'action,seq'
      || properties.seq.type !== 'number' || !properties.seq.integer || properties.seq.min !== 0
      || properties.action.type !== 'enum') fail('command must be an object with seq (integer, min 0) and action (enum)');
  const overlap = (a, b) => a.slice(0, Math.min(a.length, b.length)).every((key, index) => key === b[index]);
  const writable = parts => {
    const node = nodeAt(parts);
    if (overlap(parts, input.command)) fail('effects and derived values cannot write the command');
    return node;
  };
  list(input.actions, 'actions');
  const names = new Set();
  for (const action of input.actions) {
    shape(action, ['name', 'requires', 'effects']);
    if (names.has(action.name) || !properties.action.enumValues.includes(action.name)) fail('action names must be unique enum members');
    names.add(action.name);
    list(action.requires, 'requires', true); list(action.effects, 'effects');
    for (const requirement of action.requires) {
      shape(requirement, ['path', 'op', 'value']);
      const node = nodeAt(requirement.path);
      if (!['eq', 'gte', 'lte'].includes(requirement.op) || (requirement.op !== 'eq' && node.type !== 'number')) fail('requires supports eq, or numeric gte/lte');
      validateValue(node, requirement.value, 'mechanics.requires');
    }
    for (const effect of action.effects) {
      shape(effect, ['path', 'op', 'value']);
      const node = writable(effect.path);
      if (effect.op === 'set') validateValue(node, effect.value, 'mechanics.effects');
      else if (effect.op !== 'add' || node.type !== 'number' || !Number.isFinite(effect.value)
        || (node.integer && !Number.isSafeInteger(effect.value))) fail('effects supports set, or finite numeric add');
    }
  }
  const initialCommand = input.command.reduce((data, key) => data[key], contract.initial);
  if (initialCommand.seq !== 0 || names.has(initialCommand.action)
    || properties.action.enumValues.some(name => name !== initialCommand.action && !names.has(name))) fail('initial request needs seq 0 and a dedicated empty action; implement all other enum actions');
  const derived = input.derived ?? [];
  list(derived, 'derived', true);
  const paths = derived.map(field => field.path);
  const checkExpression = (expression, index, depth = 0) => {
    if (depth > 16) fail('expression too deep');
    if (Object.hasOwn(expression || {}, 'value')) {
      shape(expression, ['value']); if (!Number.isFinite(expression.value)) fail('expression constant must be finite');
    } else if (expression?.path) {
      shape(expression, ['path']);
      if (nodeAt(expression.path).type !== 'number' || paths.slice(index).some(parts => overlap(parts, expression.path))) fail('derived dependencies must be numeric and ordered without cycles');
    } else {
      shape(expression, ['op', 'args']); list(expression.args, 'expression.args');
      if (!['add', 'subtract', 'multiply', 'min', 'max'].includes(expression.op) || (expression.op === 'subtract' && expression.args.length !== 2)) fail('unknown expression operator or arity');
      expression.args.forEach(arg => checkExpression(arg, index, depth + 1));
    }
  };
  for (const [index, field] of derived.entries()) {
    shape(field, ['path', 'expression']);
    if (writable(field.path).type !== 'number' || paths.some((parts, other) => other !== index && overlap(parts, field.path))) fail('derived targets need distinct numeric fields');
    if (input.actions.some(action => action.effects.some(effect => overlap(effect.path, field.path)))) fail('derived fields have one writer, their formula');
    checkExpression(field.expression, index);
  }
  const rules = structuredClone({ ...input, derived });
  settleState(contract.initial, null, rules);
  return rules;
}

function settlementSource() {
  return `${settleState.toString()}\n\n${createSettlementSchema.toString()}`;
}

module.exports = { normalizeMechanics, settlementSource };
