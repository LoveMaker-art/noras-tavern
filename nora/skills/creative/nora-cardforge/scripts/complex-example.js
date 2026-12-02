#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const target = args[args.indexOf('--target') + 1];
const output = args[args.indexOf('--output') + 1];
if (!args.includes('--target') || !['st', 'nt'].includes(target) || !args.includes('--output') || !output || output.startsWith('--') || args.length !== 4) {
  throw Error('Usage: node scripts/complex-example.js --target st|nt --output NEW_DIRECTORY');
}
const root = path.resolve(output);
if (fs.existsSync(root)) throw Error('Example output must be a new directory; preserve existing projects');
const source = path.resolve(__dirname, '../resources/complex-examples/river-station');
fs.cpSync(path.join(source, 'common'), root, { recursive: true });
fs.cpSync(path.join(source, target), root, { recursive: true });
console.log(JSON.stringify({ target, project: root, status: 'source-example-only', runtimeVerified: false }));
