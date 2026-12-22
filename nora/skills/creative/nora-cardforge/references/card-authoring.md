# Card Authoring（原版 SillyTavern V2/V3 主规范）

Read this reference for new SillyTavern V2/V3 cards and their draft refinement. It adapts
the `card.md` discipline from Foreverse's character-card-skills under CC BY 4.0.
For retired 1.x NT World cards, see [legacy-nt-authoring.md](legacy-nt-authoring.md).

## Brief

Resolve these before drafting:

- The story premise, core play loop, character(s), and relationship dynamic.
- The player's role (and optional exclusive `userPersona` when named) and what each participant can reasonably know at the opening.
- The current event that starts play.
- The intended relationship or play experience without promising a fixed ending.
- Content boundaries, point of view, language, and target audience tags.

Ask only for choices that materially change the card. Keep undecided cosmetic
details editable rather than blocking the build.

## Field Ownership (Standard ST V2/V3)

- `Description` in `card.md` (`data.description`): primary character identity, appearance, history, habits, knowledge boundaries, and essential play rules injected into the model prompt.
- `Personality` (`data.personality`): character traits, temperament, speech tendencies, and reaction patterns consistent with `Description` (may be left empty when fully covered in `Description`, never artificially forced empty).
- `Scenario` (`data.scenario`): ongoing setting, premise, and initial relationship context (not a one-shot transcript of the opening turn).
- `First Message` (`data.first_mes`): an active opening scene that hands agency to the user; optional `Alternate Greeting N` (`data.alternate_greetings`) changes time, place, or relationship temperature.
- `Example Dialogue` (`data.mes_example`): repeatable voice and reaction patterns using `<START>`, `{{user}}`, and `{{char}}`—not canon events.
- `Lorebook` (`data.character_book`): world background, gameplay/narration rules, and conditional places, factions, or side characters. Keep rules needed every turn as constant entries and triggerable details as keyword entries.
- `Creator Notes` (`data.creator_notes`): user-facing premise, controls, attribution, and content notes (not the sole home of rules the model must follow).
- Player identity is an independent SillyTavern User Persona (can be bound exclusively via `st.card.create(..., userPersona)` with `setDefault: false` or `st.user_persona.upsert`); in-card background text does not overwrite global Persona.

Keep the same fact in one owner. Put mutable story state in runtime variables or
status blocks, never in a static biography. (Legacy 1.x NT World Core field layout is isolated in [legacy-nt-authoring.md](legacy-nt-authoring.md).)

## Opening Gate

The first message should establish place, immediate event, character action,
recognizable voice, and a clean opening for the user. It may observe visible user
context supplied by the premise. It must not decide the user's thoughts, speech,
consent, movement, or emotional response.

Use an alternate greeting to change time, location, or relationship temperature,
not merely paraphrase the first message.

## Dialogue Gate

When examples are needed, demonstrate the character's or narrator's recognizable voice
using `<START>`, `{{user}}` (the player), and `{{char}}` (the character/narrator).
Demonstrate disagreement, uncertainty, and ordinary behavior as
well as charm. A character should be able to refuse, misunderstand, change topic,
or pursue a goal without becoming random.

## Lorebook Gate

Use concrete trigger keys. A short generic key needs secondary keys. Keep constant
entries for rules needed every turn; keep places and events conditional. Set
minor characters to triggered in the cast array. Split unrelated facts so token budgeting can discard one
entry without losing an entire setting.

The supported heading format is:

```markdown
### Entry | keys: a, b | order: 250 | position: before_char
### Rule | constant | order: 900 | recursion: exclude
```

Advanced directives are documented in `card-project-format.md`.

For important triggered actors or lore, check a concrete positive and negative
input while reviewing the brief. Example: a merchant keyed by `商店` and `买地图`
should be eligible for `我去商店买地图`, not `我在车站休息`. Write the expected entry
or actor ID next to the example in the existing checklist, not a second keyword
database. If the intended input does not contain a key, revise the key or explain
the limitation instead of claiming that the model will infer the trigger.

Keyword matching is not intent understanding: `我不去商店` still contains `商店`.
Secondary keys can narrow matching but do not provide general negation handling.
Treat these as authoring examples until tested against the actual scan context,
enablement, budget and recursion settings. An actor's activation keys do not
force physical entrance into the scene. Original cards retain their own rules.

### MVU Lore Routing

For new MVU cards, decide the consumer of each instruction before writing its
entry. Use the existing MVU comment markers, not a new format or keyword guess:

| Content | Authoring location | Extra-model mode |
| --- | --- | --- |
| Narrator role, prose style, viewpoint, dialogue/length requirements | `### [mvu_plot]叙事规则 ...` in `card.md` | Story model only |
| Field meaning, update conditions, units and bounds | `features/mvu.json` | Compiler emits standard ST JSONPatch update rules (`legacy` baseline; 1.x NT `[nora_mvu/1]` is legacy-only) |
| World facts and gameplay conditions needed to understand actions | Unmarked lore entries; character details remain in ST standard fields | Available to both models, subject to activation and budget |

The marker belongs to the entry **heading/comment**, not its body. For example:

```markdown
### [mvu_plot]叙事规则 | constant | order: 100
用第三人称描述已发生的行动和可见后果，保持简洁，为玩家留下选择。

### 旅行条件 | constant | order: 110
前往车站需要10点能量；不足时只能休息或补给。
```

The energy field definition describes the corresponding state update: deduct 10
only when that journey actually happened. Do not hide this condition inside the
prose-style entry, or ask the variable model to write the next scene. If a draft
entry mixes biography, gameplay and writing instructions, split it by meaning:
retain shared facts, move only pure writing instructions to `[mvu_plot]`, and put
field updates in the field definition. Do not label the entire mixed entry plot-only.

Review the two resulting views: the story model must retain the facts and action
conditions needed to narrate; the variable model must retain the evidence and
conditions needed to update, without instructions to continue the story. The
compiler preserves markers and generates variable entries; it does not infer
which natural-language sentences are prose instructions. This semantic review is
an authoring check, not something a successful build proves.

In inline mode the original MVU router retains both types for the one combined
request. No-MVU cards need no routing marks. This is a new-card authoring rule,
not authorization to rewrite existing cards. User-selected model presets can
also inject instructions; card entry markers do not filter preset content.

## Review Loop

Review meaning and playability against the brief: opening agency, actor voice,
reachable facts, and consistent action conditions. Automated checks cannot judge
these. Resolve concrete findings in the same source project, then follow the
SKILL.md build step and [quality gates](quality-gates.md); an unrequested score
or a possible cosmetic improvement is not a reason to restart the workflow.

Attribution: Based on character-card-skills by the Foreverse team
(https://foreverse.app), CC BY 4.0. Adapted for Nora's project and runtime model.
