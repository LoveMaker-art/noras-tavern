# Third-Party Notices

This project adapts concepts and code from the following open-source projects.

## CicaTavern frontend style reference

- Author/source: Shikasar7, https://github.com/Shikasar7/CicaTavern
- Fixed commit: be80749ad013163653bd063577a61227e2f80a68
- Original path: server/forge/skin-styles.mjs
- License: AGPL-3.0-only; full text in LICENSES/CICATAVERN-AGPL-3.0.txt.
- Vendored unchanged: resources/frontend-styles/cicatavern-styles.mjs; identity in source.json beside it.
- scripts/frontend-style.js is the AGPL-3.0-only reference-reading wrapper. It returns selected upstream guidance without running CicaTavern or its providers.
- The Nora window-reader example and frontend probe are original GPL-3.0-or-later adaptations. Their visual direction references the attributed guide; they do not embed CicaTavern's runtime, renderer or model interface.

These files retain their stated licenses. This notice does not replace the license or attribution of the existing Nora engine, documentation or other third-party components.

## SillyTavern CardForge

- Source: https://github.com/Anastasia2372/sillytavern-cardforge
- License: GPL-3.0
- Use: character-card structure, diagnostics, MVU and status-bar compilation concepts.
- Changes: the Electron/Vue application was reduced to a deterministic no-UI engine and extended with project, validation and Hermes integration workflows.

## character-card-skills

- Source: https://github.com/foreverse-app/character-card-skills
- Tool code license: MIT
- Skill, card and documentation license: CC BY 4.0
- Use: `card.md` intermediate format and the vendored deterministic Chinese card scorer.
- Changes: the format was implemented in the Nora project engine with round-trip import and advanced-feature preservation.

Based on character-card-skills by the Foreverse team (https://foreverse.app), CC BY 4.0.
