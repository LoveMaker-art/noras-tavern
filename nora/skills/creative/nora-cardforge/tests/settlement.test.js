const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { z } = require('zod');
const lodash = require('lodash');
const { buildProject } = require('../src/project/project-engine');
const { createMvuPatch, validateCompiledMvu } = require('../src/mvu/mvu-compiler');
const spec = require('../resources/complex-examples/river-station/common/features/mvu.json');
const root = process.env.NORA_TAVERN_ROOT || path.resolve(__dirname, '../../../../..');
const plain = value => JSON.parse(JSON.stringify(value));

function compiled(target = 'nt') {
  return createMvuPatch({}, spec, { protocol: target === 'nt' ? 'nora-mvu/1' : 'legacy' });
}

test('model field schemas expose program ownership as readOnly, including when generic update tools enumerate every field', () => {
  const patch = compiled('st');
  const text = patch.operations.find(o => o.comment === '[mvu_update]变量更新规则').entry.content;
  const fields = text.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line)).filter(row => row.path);
  const command = fields.find(row => row.path.join('.') === '行动.请求');
  const money = fields.find(row => row.path.join('.') === '玩家.铜钱');
  const derived = fields.find(row => row.path.join('.') === '结算.备航物资');
  assert.equal(command.writer, 'model');
  assert.equal(command.schema.readOnly, false);
  for (const field of [money, derived]) {
    assert.equal(field.writer, 'program');
    assert.equal(field.schema.readOnly, true);
  }
});
function helper(patch, restored, protocol) {
  const callbacks = new Map();
  const context = vm.createContext({ z, _: lodash, structuredClone, console: { info() {}, warn() {}, error() {} },
    eventOn: (name, fn) => callbacks.set(name, [...(callbacks.get(name) || []), fn]), $: fn => typeof fn === 'function' ? fn() : {},
    parent: { NoraMvu: { protocol } },
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'app/native-extensions/nora-mvu/mvu-zod.js'), 'utf8').replace('export function registerMvuSchema', 'function registerMvuSchema'), context);
  const generated = patch.operations.find(o => o.name === 'Zod Schema').script.content;
  vm.runInContext(generated.replace(/^import[^\n]+\n/, '').replace('export const Schema', 'const Schema'), context);
  const state = { stat_data: plain(restored || patch.operations.find(o => o.key === 'cfMvuFieldContract').value.initial) };
  const emit = (name, ...args) => { for (const fn of callbacks.get(name) || []) fn(...args); };
  emit('mag_variable_initialized', state, 0);
  const run = commands => {
    emit('mag_variable_update_started', state);
    emit('mag_command_parsed', state, commands, '');
    const diagnostics = { command_count: commands.length, accepted_count: 0, errors: [] };
    emit('mag_command_parsed_for_zod', state, commands, '', diagnostics);
    emit('mag_command_parsed_ended_for_zod', state, commands, '');
    context.validationInput = plain(state.stat_data);
    assert.equal(vm.runInContext('Schema.safeParse(validationInput).success', context), true, 'the settled result survives final upstream-style revalidation');
    return diagnostics;
  };
  return {
    state, run,
    command: (value, path = '行动.请求') => run([{ type: 'set', args: [path, JSON.stringify(value)] }]),
  };
}

test('actual DeepSeek split request is normalized atomically before Nora command accounting and validation', async () => {
  const protocol = await import(pathToFileURL(path.join(root, 'app/engine/sillytavern/public/scripts/nora-compat/mvu-protocol.js')));
  // Captured natural NT response: the model set seq and action separately.
  const operations = [{ op: 'set', path: ['行动', '请求', 'seq'], value: 1 }, { op: 'set', path: ['行动', '请求', 'action'], value: '查验水尺' }];
  const commands = values => values.map(operation => ({ type: 'set', nora: operation,
    args: [operation.path.map(key => `[${JSON.stringify(key)}]`).join(''), JSON.stringify(operation.value)] }));
  const h = helper(compiled(), undefined, protocol);
  const result = h.run(commands(operations));
  assert.equal(result.accepted_count, result.command_count, 'existing Nora verification still accounts for every normalized command');
  assert.equal(result.accepted_count, 1);
  assert.equal(h.state.stat_data.行动.请求.seq, 1);
  assert.equal(h.state.stat_data.调查.水尺已查, true);
  assert.equal(h.state.stat_data.关系.阿岚, 1);
  const before = plain(h.state.stat_data);
  const invalid = [{ op: 'set', path: ['行动', '请求', 'seq'], value: 2 }, { op: 'set', path: ['行动', '请求', 'action'], value: '正式启航' }];
  assert.equal(h.run(commands(invalid)).accepted_count, 0, 'grouping does not waive business preconditions');
  assert.deepEqual(plain(h.state.stat_data), before);
  assert.equal(h.run(commands([invalid[0], { ...invalid[0], value: 3 }])).accepted_count, 0, 'overlapping writes are not grouped');
  assert.deepEqual(plain(h.state.stat_data), before);
});

test('declared mechanisms execute through the actual Nora Zod helper with protected settlement and replay', () => {
  const patch = compiled(), h = helper(patch);
  const initial = plain(h.state.stat_data);
  assert.equal(h.command({ seq: 1, action: '正式启航' }).accepted_count, 0, 'cannot skip prerequisites');
  assert.deepEqual(plain(h.state.stat_data), initial);
  assert.equal(h.command(0, '玩家.铜钱').accepted_count, 0, 'model cannot overwrite managed money');
  assert.equal(h.command({ seq: 2, action: '查验水尺' }).accepted_count, 0, 'cannot skip the sequence');
  let seq = 0;
  for (const action of ['查验水尺', '核对航图', '约定渡河']) {
    assert.equal(h.command({ seq: ++seq, action }).accepted_count, 1);
  }
  assert.equal(h.state.stat_data.结算.互信, 1);
  const beforeBuy = plain(h.state.stat_data);
  const buy = { seq: ++seq, action: '购买灯油' };
  assert.equal(h.command(buy).accepted_count, 1);
  const afterBuy = plain(h.state.stat_data);
  assert.equal(afterBuy.玩家.铜钱, 4);
  assert.equal(afterBuy.物资.灯油, 1);
  assert.equal(h.command(buy).accepted_count, 1, 'identical request is an idempotent no-op');
  assert.deepEqual(plain(h.state.stat_data), afterBuy);
  assert.equal(h.command({ seq: seq + 1, action: '购买灯油' }).accepted_count, 0, 'a new duplicate purchase is rejected');
  assert.deepEqual(plain(h.state.stat_data), afterBuy);
  const replay = helper(patch, beforeBuy);
  assert.equal(replay.command(buy).accepted_count, 1);
  assert.deepEqual(plain(replay.state.stat_data), afterBuy, 'reprocessing from the same predecessor does not charge twice');
  const reload = helper(patch, afterBuy);
  for (const action of ['领取绳索', '准备登船', '正式启航']) assert.equal(reload.command({ seq: ++seq, action }).accepted_count, 1);
  assert.equal(reload.state.stat_data.驿站.阶段, '已渡河');
  assert.equal(reload.state.stat_data.玩家.铜钱, 3);
  assert.equal(reload.state.stat_data.物资.灯油, 0);
  assert.equal(reload.state.stat_data.物资.绳索, 1);
  assert.equal(reload.state.stat_data.结算.备航物资, 1);
  const refusal = helper(patch);
  assert.equal(refusal.command({ seq: 1, action: '留在驿站' }).accepted_count, 1);
  assert.equal(refusal.state.stat_data.驿站.阶段, '留下');
  assert.equal(refusal.state.stat_data.玩家.铜钱, 6);
});

test('invalid mechanics refuse unknown paths, cycles, contradictory writers, unsafe effects and initial drift', () => {
  const mutations = [
    s => { s.mechanics.command = ['没有这个字段']; },
    s => { s.mechanics.derived[0].expression = { path: ['结算', '互信'] }; },
    s => { s.mechanics.actions[0].effects.push({ path: ['结算', '互信'], op: 'set', value: 1 }); },
    s => { s.mechanics.actions[0].effects[0].op = 'execute'; },
    s => { s.mechanics.actions[0].effects[1].value = '1+1'; },
    s => { s.variables.find(f => f.field === '互信').default = 1; },
    s => { s.mechanics.actions.pop(); },
  ];
  for (const mutate of mutations) { const changed = structuredClone(spec); mutate(changed); assert.throws(() => createMvuPatch({}, changed)); }
});

test('partial requests and mixed managed writes cannot auto-repeat even a deliberately repeatable paid action', () => {
  const repeatable = structuredClone(spec);
  repeatable.mechanics.actions[0].requires = [];
  repeatable.mechanics.actions[0].effects = [{ path: ['玩家', '铜钱'], op: 'add', value: -1 }];
  const h = helper(createMvuPatch({}, repeatable, { protocol: 'nora-mvu/1' }));
  assert.equal(h.command({ seq: 1, action: '查验水尺' }).accepted_count, 1);
  const before = plain(h.state.stat_data);
  assert.equal(h.command(2, '行动.请求.seq').accepted_count, 0, 'a sequence alone cannot imply another paid action');
  assert.equal(h.run([{ type: 'set', args: ['行动.请求', '{"seq":2,"action":"查验水尺"}'] },
    { type: 'set', args: ['玩家.铜钱', '0'] }]).accepted_count, 0, 'reject the entire mixed request');
  assert.deepEqual(plain(h.state.stat_data), before);
  assert.equal(h.command({ seq: 2, action: '查验水尺' }).accepted_count, 1);
  assert.equal(h.state.stat_data.玩家.铜钱, 4);
});

for (const target of ['st', 'nt']) test(`${target} complete example materializes, builds and round-trips its actual contract`, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-settlement-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/complex-example.js'), '--target', target, '--output', project], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const built = buildProject(project);
  const card = JSON.parse(fs.readFileSync(path.join(project, built.manifest.artifacts.v2Json)));
  assert.equal(validateCompiledMvu(card).passed, true);
  const rules = card.data.character_book.entries.find(e => e.comment.endsWith('变量更新规则')).content;
  assert.ok(rules.includes(JSON.stringify(card.data.extensions.cfMvuFieldContract.mechanics)));
  assert.equal(!!card.data.extensions.nora_world, target === 'nt');
  assert.equal(spawnSync(process.execPath, [path.join(__dirname, '../scripts/complex-example.js'), '--target', target, '--output', project]).status, 1, 'preserve existing project');
});
