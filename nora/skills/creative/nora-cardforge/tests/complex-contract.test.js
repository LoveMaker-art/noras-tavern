const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildProject } = require('../src/project/project-engine');

for (const target of ['st', 'nt']) test(`${target}: built model rules include enums, bounds and complete nested containers`, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-contract-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const example = target === 'st' ? 'st-window-reader' : 'window-reader';
  fs.cpSync(path.join(__dirname, '../resources/frontend-examples', example), root, { recursive: true });
  const source = JSON.parse(fs.readFileSync(path.join(root, 'features/mvu.json')));
  source.variables = [
    { group: '故事', field: '阶段', type: 'enum', enumValues: ['候船', '出发'], default: '候船', description: '准备完成且玩家同意后出发。' },
    { group: '故事', field: '伙伴.档案', type: 'record', values: { type: 'object', properties: {
      信任: { type: 'number', min: -3, max: 8, integer: true, description: '明确帮助或失约时变化。' },
      线索: { type: 'array', items: { type: 'enum', enumValues: ['船票', '灯号'] } },
    } }, default: {}, description: '以稳定人物ID登记；档案子项全部必填。' },
  ];
  fs.writeFileSync(path.join(root, 'features/mvu.json'), JSON.stringify(source));
  // This test concerns the delivered model contract, independent of a particular UI.
  fs.unlinkSync(path.join(root, 'features/statusbar.html'));
  const configFile = path.join(root, 'card.project.json');
  const config = JSON.parse(fs.readFileSync(configFile)); config.features.statusbar = null;
  fs.writeFileSync(configFile, JSON.stringify(config));
  const built = buildProject(root);
  const card = JSON.parse(fs.readFileSync(path.join(root, built.manifest.artifacts.v2Json)));
  const rules = card.data.character_book.entries.find(e => e.comment.endsWith('变量更新规则')).content;
  const fields = rules.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.deepEqual(fields[0].schema.enum, ['候船', '出发']);
  const records = fields[1].schema;
  assert.equal(records.type, 'object');
  assert.ok(records.propertyNames.pattern, 'model sees the same dynamic-key restrictions');
  const item = records.additionalProperties;
  assert.deepEqual(item.required, ['信任', '线索']);
  assert.equal(item.additionalProperties, false);
  assert.equal(item.properties.信任.type, 'integer');
  assert.equal(item.properties.信任.minimum, -3);
  assert.equal(item.properties.信任.maximum, 8);
  assert.match(item.properties.信任.description, /失约/);
  assert.deepEqual(item.properties.线索.items.enum, ['船票', '灯号']);
});
