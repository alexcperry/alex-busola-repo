# AI-led public travel planner

This release replaces the public planner's rule-based conversation controller and offer ranking with model decisions. It does not introduce destination-specific trip scripts.

## Responsibilities

- `src/lib/travel-ai-agent.ts` contains the dialogue and recommendation prompts. `decideTravelTurn` chooses ask/search/revise/answer and writes the reply, evidence-backed brief updates and compact notes. `recommendTravelPlan` selects actual offer IDs, writes the schedule and explains its choices. There is no successful canned substitute when inference fails.
- `src/lib/trip-planner-session.ts` executes the selected tools. It persists the brief, preferences, source pool and selected plan; reuses fresh evidence for budget revisions; and sends rejected selections back to the model once. Source refresh and cache validity are factual tool behavior, not a hidden recommendation ranking.
- `src/lib/ai-plan-selection.ts` validates selected products, itinerary dates, protected products, comparable price bases and totals. It never swaps an AI choice for the cheapest item. `plannerLine` supplies quantity arithmetic.
- `src/lib/trip-planner-sources.ts` retains public web discovery, page reads, optional browser access, evidence qualification and dated ECB conversion. Existing firm-supplier API adapters remain in the repository. Public offers are estimates unless their evidence matches the requested dates, party and conditions; an advertised rate is not a confirmed booking.
- `src/app/api/chat/route.ts` routes every public/live chat turn through the AI controller, including clients that omit `plannerMode`. Only server-recorded assistant history is replayed. A failed turn retains traveler-authored history and any validated brief checkpoint, returns `aiStatus: unavailable`, and cannot count as a successful AI response.
- Durable state remains scoped to the existing browser/trip store. A generation check prevents a cancelled or cleared conversation from being recreated by a late response. A failed recommendation retains its validated budget update and separates the previous plan from the displayed brief, preventing cumulative budget-cut errors.

Money in natural replies uses factual tool placeholders. The model owns the prose; executed arithmetic fills totals. The model can choose thoughtful optional enhancements from supplied evidence, including genuinely comparable cabin upgrades. No purchase or booking confirmation is fabricated.

## Verification

The offline suite includes injected model decisions rather than live inference. It demonstrates that an AI-chosen quieter hotel survives even when a cheaper one exists, invalid selections receive model feedback, budget cuts are computed once, the exact selected food tour stays protected, and reload/failure memory remains accurate. These checks do not establish real model quality or deployment success.

Live acceptance requires a new randomly selected trip after the production build, real provider response identities on every turn, actual public source URLs and prices, correct revised budget arithmetic, the same protected tour, grounded follow-up answers, reload memory, and public asset/build equality. Unavailable or fallback replies fail that check.

## Routing and release status

The isolated candidate is `busola-ai-led-20261106`, branch `ates/ai-led-travel-20261106`, based on `b8fbe70b664ae5e830a228141c6503f2e84edfac`. Its public predecessor remains active until live verification passes.

During diagnosis an isolated strict native-local combo was created, `busola-ai-local-zero-cost`, ID `036cbaa6-7746-4fc8-853c-8fcbf392aa53`. It uses the existing local provider connection; it has not been activated in the public app. Its first small probe eventually returned HTTP 200 after 104 seconds, longer than the client's timeout, because shared large-context work occupied the local model. All prior combos were preserved. On Ates's instruction, further router/worker changes were held for the assigned OmniRoute owner. No dedicated worker or new provider connection was created.

Artifacts and rollback details: `/Users/atescivitci/cammy/_artifacts/busola-ai-led-20261106`. Routing configuration must be reconciled with that owner before activation. Shared service restart is not part of the Busola app activation.
