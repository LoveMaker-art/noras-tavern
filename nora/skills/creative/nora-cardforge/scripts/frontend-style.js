#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Reads the attributed CicaTavern design resource; does not call a model or build a UI.
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main(args) {
  const source = require('../resources/frontend-styles/source.json');
  const styles = await import(pathToFileURL(path.resolve(__dirname, '../resources/frontend-styles/cicatavern-styles.mjs')).href);
  if (args.length === 1 && args[0] === '--list') {
    return { source, styles: styles.SKIN_STYLE_KEYS.map(id => ({ id, name: styles.styleName(id) })) };
  }
  if (args.length !== 1 || !styles.cleanStyle(args[0])) {
    process.exitCode = 2;
    return { ok: false, error: 'Choose an exact style ID from --list. Usage: node scripts/frontend-style.js --list|<id>' };
  }
  const id = args[0];
  return {
    id, name: styles.styleName(id), source,
    adaptation: 'Design reference from CicaTavern. Its .status-* and .cover-* selectors describe that app, not a Nora API. Map the visual method to your actual Nora HTML. Keep real prose, declared variable paths and committed message snapshots; do not copy the original fixed-layout restrictions or optional runtime features as Nora requirements. See references/frontend-design.md.',
    guidance: styles.styleBlock(id),
    cssExamples: styles.styleExample(id),
  };
}

if (require.main === module) main(process.argv.slice(2))
  .then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n'))
  .catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });

module.exports = { main };
