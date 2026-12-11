# Vanilla SillyTavern JS-Slash-Runner bundle

Vanilla-compatible JS-Slash-Runner `4.11.2` pinned to upstream commit
`519599bc68247d8e759cc844a983f8f5252941a8` (`https://github.com/N0VI028/JS-Slash-Runner`).

Differences from upstream:
- `manifest.json` sets `"auto_update": false` for offline-bundled Nora 2.0 deployments.
- `dist/index.vanilla.js` applies only `deferred-json-editor` (lazy-loading `lib/jsoneditor.js`
  when the JSON editor mounts instead of at SillyTavern boot) with zero `nora-module/*`
  or legacy 1.x Nora runtime dependencies, so every static import resolves natively
  against unmodified official SillyTavern 1.19.1 (and avoids colliding with any cached
  1.x `dist/index.js` asset).
