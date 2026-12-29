# Vanilla SillyTavern JS-Slash-Runner bundle

Vanilla-compatible JS-Slash-Runner `4.13.2` pinned to upstream commit
`892ffa25ceb3aa2b42810f033ceeb5354b9cad17` (`https://github.com/N0VI028/JS-Slash-Runner`).

Differences from upstream:
- `manifest.json` sets `"auto_update": false` for offline-bundled Nora 3.x deployments.
- `dist/index.vanilla.js` applies only `deferred-json-editor` (lazy-loading `lib/jsoneditor.js`
  when the JSON editor mounts instead of at SillyTavern boot) with zero `nora-module/*`
  or legacy 1.x Nora runtime dependencies, so every static import resolves natively
  against unmodified official SillyTavern 1.20.1 (and avoids colliding with any cached
  1.x `dist/index.js` asset).
