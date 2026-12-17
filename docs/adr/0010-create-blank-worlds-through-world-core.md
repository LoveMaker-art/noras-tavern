# Create Blank Worlds Through World Core

- Status: Partially superseded; the shared Runtime Card choice below is historical. Durable creation through World Core remains accepted.
- Date: 2026-08-29

## Current Applicability

In v2.x, World creation rules (archived in [v1.65 Tavern product record](../product/history/20261201-product-1.65/tavern.md.txt)) required stable World identity, a default Story Session and independent runtime resources. New blank Worlds received World-owned Runtime Cards, as described by the archived v2.x World Core implementation (`app/engine/sillytavern/src/nora-world-core/README.md` and `st-backend-materializer.js` in tag `archive/v2-modded-tavern-final`; see [ADR 0015](0015-retire-modded-tavern-and-streamline-v3-release.md)). The original shared-card choice below does not describe v2.x creation and the modded World Core is retired in v3.0. Existing shared or external bindings retain their protection; this documentation update does not migrate or delete them.

## Original Decision (2026-08-29)

A blank World is created by the same durable, idempotent World Core command as an imported-card World. World Core supplies a shared internal Blank World Runtime while every World keeps its own identity and default Story Session; the browser never creates a placeholder character, chat, or World identity.

## Considered Options

- Restore browser-side blank-character creation: rejected because refreshes and partial failures can split World, card, and chat ownership again.
- Create one internal Runtime Card per blank World: rejected because the cards are identical compatibility infrastructure and would accumulate as false characters.
- Reuse one shared Blank World Runtime: accepted because Story Sessions remain independent while the compatibility artifact stays hidden and cannot be deleted with one World.
