# Nora Tavern Card Forge

No-UI character-card creation, assessment, prose polishing, and authorized import
for Hermes and Codex. The folder is both a skill and a Node.js CLI package; its
writing scorer uses Python. Workflow instructions live in [SKILL.md](SKILL.md).

## Scope (v3.0 Vanilla SillyTavern default)

- **New cards (3.0 default)**: author a standard SillyTavern V2/V3 card project
  (`card.md` + optional `character_book` / regex / MVU / status UI), validate,
  export JSON / dual-metadata PNG, then stage and import via `st-mcp`
  (`prepare-import` → `st.character.import` → `st.character.inspect`). See
  [sillytavern-authoring.md](references/sillytavern-authoring.md).
- **Existing cards**: inspect and explain the original data, then hand the
  unchanged file to the `tavern` skill for `st.character.import`. Authorized
  prose polishing writes a new copy with exact, hash-bound text edits,
  preserving technical data. See [prose-polishing.md](references/prose-polishing.md).
- **MVU fields**: typed `nora-mvu-fields/v1` source drives initial values,
  generated Zod, and update rules; custom scripts and interactive UI are
  preserved and require runtime acceptance. See
  [field standard](references/variable-reference.md).
- **Legacy 1.x NT World Core**: retired in v3.0 (see [ADR 0015](../../../../docs/adr/0015-retire-modded-tavern-and-streamline-v3-release.md));
  legacy authoring and import notes remain isolated in
  [legacy-nt-authoring.md](references/legacy-nt-authoring.md) and
  [import-install.md](references/import-install.md) for historical reference only.

The CLI does not configure keys or call models. Default builds do not run the
optional `--score-writing` scorer.

## Local use

Run from this directory (`nora/skills/creative/nora-cardforge/`):

```bash
node scripts/nora-cardforge.js --help
node scripts/nora-cardforge.js init --project /tmp/my-card --name "角色名" --slug my-card
# Author card.md and optional feature files, then:
node scripts/nora-cardforge.js build --project /tmp/my-card
node scripts/nora-cardforge.js inspect --input fixtures/empty-v2.json
node scripts/nora-cardforge.js diagnose --input fixtures/empty-v2.json
```

For 3.0 ST staging and `st-mcp` handoff, use
[sillytavern-authoring.md](references/sillytavern-authoring.md). Preparing an
artifact does not import it; a completed import does not prove browser scripts
or MVU activated.

## Tests

Run from this directory (`nora/skills/creative/nora-cardforge/`):

```bash
npm install
npm test
```

Zod, YAML, and lodash are development-only test dependencies; the CLI adds no
production package dependency. Unit tests cover typed defaults, generated Zod,
rejected paths/types, display bindings, read-only inspection, metadata round
trips, and source/artifact-bound staging. Legacy runtime/portable integration
tests targeting the archived v2.x modded engine require a checkout of tag
`archive/v2-modded-tavern-final` via `NORA_TAVERN_ROOT`.
