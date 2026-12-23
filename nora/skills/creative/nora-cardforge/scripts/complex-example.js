#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const targetIdx = args.indexOf('--target');
const target = targetIdx >= 0 ? args[targetIdx + 1] : 'st';
const outputIdx = args.indexOf('--output');
const output = outputIdx >= 0 ? args[outputIdx + 1] : '';
const validLength = targetIdx >= 0 ? args.length === 4 : args.length === 2;
if (target !== 'st' || outputIdx < 0 || !output || output.startsWith('--') || !validLength) {
  throw Error('Usage: node scripts/complex-example.js [--target st] --output NEW_DIRECTORY');
}
const root = path.resolve(output);
if (fs.existsSync(root)) throw Error('Example output must be a new directory; preserve existing projects');
const source = path.resolve(__dirname, '../resources/complex-examples/river-station');
fs.cpSync(path.join(source, 'common'), root, { recursive: true });
fs.cpSync(path.join(source, 'st'), root, { recursive: true });
console.log(JSON.stringify({ target: 'st', project: root, status: 'source-example-only', runtimeVerified: false }));
