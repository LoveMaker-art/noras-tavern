// This function is also embedded verbatim in authored cards. It evaluates only
// the finite declarative operators below, never model-supplied code.
function settleState(candidate, previous, rules) {
  const copy = value => structuredClone(value);
  const get = (state, parts) => parts.reduce((value, key) => value?.[key], state);
  const put = (state, parts, value) => {
    const parent = get(state, parts.slice(0, -1));
    if (parent === null || typeof parent !== 'object') throw Error('结算路径不存在');
    parent[parts.at(-1)] = copy(value);
  };
  const equal = (a, b) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
  };
  const expression = (node, state) => {
    if (Object.hasOwn(node, 'value')) return node.value;
    if (node.path) return get(state, node.path);
    const values = node.args.map(arg => expression(arg, state));
    if (values.some(value => typeof value !== 'number' || !Number.isFinite(value))) throw Error('派生值需要有限数字');
    let result;
    switch (node.op) {
      case 'add': result = values.reduce((a, b) => a + b, 0); break;
      case 'subtract': result = values[0] - values[1]; break;
      case 'multiply': result = values.reduce((a, b) => a * b, 1); break;
      case 'min': result = Math.min(...values); break;
      case 'max': result = Math.max(...values); break;
      default: throw Error('未知派生运算');
    }
    if (!Number.isFinite(result)) throw Error('派生值不是有限数字');
    return result;
  };
  const state = copy(candidate);
  delete state.$internal;
  if (!previous) {
    for (const field of rules.derived) if (!equal(get(state, field.path), expression(field.expression, state))) throw Error('存档派生值与公式不符；保留原存档并检查来源');
    return state;
  }
  const before = copy(previous); delete before.$internal;
  const request = get(state, rules.command), oldRequest = get(before, rules.command);
  const protectedState = copy(state); put(protectedState, rules.command, oldRequest);
  if (equal(request, oldRequest)) {
    if (!equal(protectedState, before)) throw Error('受管值由程序结算；模型只能提交完整行动请求');
    return before;
  }
  if (request.seq !== oldRequest.seq + 1 || !Number.isSafeInteger(request.seq)) throw Error('行动序号必须为上次已提交序号加一；重复行动不得再次扣费');
  const action = rules.actions.find(item => item.name === request.action);
  if (!action) throw Error('未知行动或初始空行动不能结算');
  for (const requirement of action.requires) {
    const actual = get(before, requirement.path), expected = requirement.value;
    const passed = requirement.op === 'eq' ? equal(actual, expected)
      : requirement.op === 'gte' ? actual >= expected : actual <= expected;
    if (!passed) throw Error(`行动「${action.name}」前提不满足：${requirement.path.join('.')} ${requirement.op} ${JSON.stringify(expected)}`);
  }
  const result = copy(before); put(result, rules.command, request);
  for (const effect of action.effects) {
    put(result, effect.path, effect.op === 'set' ? effect.value : get(result, effect.path) + effect.value);
  }
  for (const field of rules.derived) put(result, field.path, expression(field.expression, result));
  // Upstream revalidates the settled result at update end. Accept that exact
  // result too; any other change to a managed value remains a rejection.
  if (!equal(protectedState, before) && !equal(state, result)) throw Error('受管值由程序结算；模型只能提交完整行动请求');
  return result;
}

function createSettlementSchema(z, base, rules, subscribe, toPath) {
  let previous = null;
  let commandError = '';
  subscribe('mag_variable_initialized', () => { previous = null; });
  // MVU emits this before invoking its Zod command validator in both targets.
  subscribe('mag_variable_update_started', variables => {
    previous = structuredClone(variables.stat_data);
    delete previous.$internal;
    commandError = '';
  });
  subscribe('mag_command_parsed', (_variables, commands) => {
    if (!commands.length) return;
    const pathOf = command => command.type !== 'set' ? null : command.nora
      ? command.nora.op === 'set' ? command.nora.path : null
      : command.args?.length === 2 ? toPath(command.args[0]) : null;
    const same = (a, b) => Array.isArray(a) && a.length === b.length && a.every((key, index) => key === b[index]);
    if (commands.length === 1 && same(pathOf(commands[0]), rules.command)) return;
    // Some models serialize an object update as its two leaves. Normalize only
    // this complete, disjoint request before the host counts/validates commands.
    // There is still one action, one validator and one native persistence path.
    const request = {};
    const nora = commands.every(command => Boolean(command.nora));
    try {
      if (commands.length !== 2 || (!nora && commands.some(command => command.nora))) throw Error();
      for (const command of commands) {
        const parts = pathOf(command), key = parts?.at(-1);
        if (!['seq', 'action'].includes(key) || !same(parts?.slice(0, -1), rules.command) || Object.hasOwn(request, key)) throw Error();
        request[key] = command.nora ? command.nora.value : JSON.parse(command.args[1]);
      }
      const content = commands.map(command => command.full_match || '').join('\n');
      commands.splice(0, commands.length, { type: 'set', full_match: content, reason: 'complete-action-request',
        args: [rules.command.map(key => `[${JSON.stringify(key)}]`).join(''), JSON.stringify(request)],
        ...(nora ? { nora: { op: 'set', path: [...rules.command], value: request } } : {}),
      });
    } catch {
      commandError = '本次更新只能提交一个完整行动请求；同时给出seq和action，其余字段由程序管理';
    }
  });
  subscribe('mag_command_parsed_ended_for_zod', () => { commandError = ''; });
  const input = base.extend({ $internal: z.unknown().optional() });
  return input.transform((candidate, context) => {
    try {
      if (commandError) throw Error(commandError);
      const result = settleState(candidate, previous, rules);
      const validated = base.safeParse(result);
      if (!validated.success) {
        for (const issue of validated.error.issues) context.addIssue(issue);
        return z.NEVER;
      }
      return validated.data;
    } catch (error) {
      context.addIssue({ code: 'custom', message: String(error.message || error) });
      return z.NEVER;
    }
  });
}

module.exports = { settleState, createSettlementSchema };
