# AI-led public travel planner

This release replaces the public planner's rule-based conversation controller and offer ranking with model decisions. It does not introduce destination-specific trip scripts.

## Responsibilities

- `src/lib/travel-ai-agent.ts` contains the dialogue and recommendation prompts. `decideTravelTurn` chooses ask/search/revise/answer and writes the reply, evidence-backed brief updates and compact notes. `recommendTravelPlan` selects actual offer IDs, writes the schedule and explains its choices. There is no successful canned substitute when inference fails.
- `src/lib/trip-planner-session.ts` executes the selected tools. It persists the brief, preferences, source pool and selected plan; reuses fresh evidence for budget revisions; and sends rejected selections back to the model once. Source refresh and cache validity are factual tool behavior, not a hidden recommendation ranking.
- `src/lib/ai-plan-selection.ts` validates selected products, itinerary dates, protected products, comparable price bases and totals. It never swaps an AI choice for the cheapest item. `plannerLine` supplies quantity arithmetic.
- `src/lib/trip-planner-sources.ts` retains public web discovery, page reads, optional browser access and dated ECB conversion. The central AI source analyst in `trip-planner-extract.ts` interprets actual product identity, base-price versus supplement, travel relevance and pricing basis. Local code verifies cited text, numeric/currency evidence and source URLs, then computes quantities. Regex discoveries cannot enter the public planner as accepted prices without the semantic source contract. Existing firm-supplier API adapters remain in the repository. Public offers are estimates unless their evidence matches the requested dates, party and conditions; an advertised rate is not a confirmed booking.
- `src/app/api/chat/route.ts` routes every public/live chat turn through the AI controller, including clients that omit `plannerMode`. Only server-recorded assistant history is replayed. A failed turn retains traveler-authored history and any validated brief checkpoint, returns `aiStatus: unavailable`, and cannot count as a successful AI response.
- Durable state remains scoped to the existing browser/trip store. A generation check prevents a cancelled or cleared conversation from being recreated by a late response. A failed recommendation retains its validated budget update and separates the previous plan from the displayed brief, preventing cumulative budget-cut errors.

Legacy price memory is upgraded without resetting traveler data. Briefs, preferences, pending budget operations and prior product identities remain; unqualified prices and displayed old plans are retired for a fresh source read. This prevents old extraction mistakes surviving a release or causing the traveler to repeat known details.

Money in natural replies uses factual tool placeholders. The model owns the prose; executed arithmetic fills totals. The model can choose thoughtful optional enhancements from supplied evidence, including genuinely comparable cabin upgrades. No purchase or booking confirmation is fabricated.

## Verification

The offline suite includes injected model decisions rather than live inference. It demonstrates that an AI-chosen quieter hotel survives even when a cheaper one exists, invalid selections receive model feedback, budget cuts are computed once, the exact selected food tour stays protected, and reload/failure memory remains accurate. These checks do not establish real model quality or deployment success.

Live verification uses a trip selected once with OS randomness before its first browser run and retains that exact case through repairs. It requires real provider response identities on every turn, actual public source URLs and prices, correct revised budget arithmetic, the same protected tour, grounded follow-up answers, reload memory, and public asset/build equality. Unavailable or fallback replies fail that check.

## Routing and release status

The isolated candidate is `busola-ai-led-20261106`, branch `ates/ai-led-travel-20261106`, based on `b8fbe70b664ae5e830a228141c6503f2e84edfac`. Its public predecessor remains active until live verification passes.

The Busola-only combo `busola-ai-local-zero-cost` (ID `036cbaa6-7746-4fc8-853c-8fcbf392aa53`) must use OmniRoute's model-free automatic selection. The application submits the real conversation and structured response contract to authenticated central OmniRoute on port 20128. It does not select a model, connection, fixed provider, or successful fallback answer. OmniRoute owns task fitness, account availability, capability checks and dispatch admission. Actual response provider/model/request identity is retained for verification.

The earlier fixed 7B experiment did not meet live conversation quality and is not the intended application binding. A proposed fixed 27B upgrade was stopped before service/configuration changes on the user's instruction to use central model selection. The temporary worker and its created connection have been retired, with the original autoheal restored. Historical code and receipts are archived under the task artifacts. The current app requires no Busola-specific inference worker.

Artifacts and rollback details: `/Users/atescivitci/cammy/_artifacts/busola-ai-led-20261106`. The public predecessor remains active until the real browser journey passes and the Busola-only application is activated and independently checked. No shared service restart is part of that activation.

## Streaming HTTP contract

The public client posts to the same chat endpoint with `Accept: text/event-stream`. After normal request/session validation, the server sends `started`, actual `progress` stage events, and one final `result` containing `{status, body}`. The final body retains the existing chat JSON contract. Eight-second SSE comments keep the connection alive; they are never chat content or fabricated progress. The client surfaces final errors including generation conflicts, and rejects malformed or incomplete streams.

This prevents the Busola access proxy's 30-second response-header limit from cutting off valid model/source work. No proxy or shared service configuration change is required. Client Stop/disconnect aborts the model/source work and suppresses late memory writes. Existing callers without the streaming Accept header retain ordinary JSON responses and HTTP statuses.

Source analysis uses genuine per-component tasks with at most two running concurrently. Each task's actual serialized request is bounded, and every task still goes through OmniRoute automatic selection. Only source analysis asks for generic low reasoning effort; there is no fixed model or provider. Retrieval, interpretation and final itinerary generation have separate bounded work; the complete public AI turn has a 210-second ceiling.
