# Browserbase and One Brain integration — 2026-11-14

## Browser reading

`readPlannerPage` now tries Browserbase first and retains the local Chrome worker as a fallback when a remote read is unavailable and the request still has time. It reads the existing BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID from the canonical server vault. It creates fresh isolated sessions, not a saved authenticated operator context. It uses REST for lifecycle and a Node CDP WebSocket for page reads; no new model SDK or browser-side model choice is introduced.

Sessions are bounded, cancellation propagates to DNS/CDP, and release is independently attempted and checked. Unconfirmed cleanup stops fallback rather than silently opening another browser session. Source text remains public evidence, not model instructions or a verified price by itself. Existing semantic price extraction and validation still run through Headroom and OmniRoute. The source engine only uses a browser when useful; operator pages that already provide usable direct HTML need no browser session. Traces identify Browserbase or local Chrome when the browser path runs.

Live proof used the real app `readPlannerPage` wrapper, not only a standalone provider client: Browserbase returned the Metro Lisboa airport page and fare text in4.89s. The agent's direct independent session readback also confirmed COMPLETED. No credential/connect URL or saved browser context is copied into this repository.

## Shared memory

`busola-brain-memory.mjs` provides exact scoped read, save and clear operations through the existing One Brain API. Scope comes from the server's tenant/traveler identity, with a deterministic hashed record key in the established cammy namespace. No client-supplied traveler ID or semantic search across travelers is used. This adapter shares validated brief facts, preferences, pins, source/product identities and a bounded summary. It does not copy raw chat, hidden reasoning, credentials, cookies or live price amounts as reusable quotes.

The local SQLite state remains authoritative for an active trip and for source freshness. If local planner memory is missing, a newer eligible shared brief can supply AI context; no shared plan/quote is reused. Past trip dates and budget are labeled historical rather than becoming a new active search automatically. Writes require actual One Brain version compare-and-swap and an exact version/digest readback; acknowledgments alone are not a save claim. Reads default750ms, writes/clear1500ms; a failure preserves local operation and returns a diagnostic status.

Existing memory controls are honored. Memory-off blocks shared reads and writes; pausing during a running turn is checked again before save. Clear and erase write durable local timestamp floors before/with the bounded remote tombstone attempt, so remote failure or CAS conflict cannot reintroduce older cleared facts. The optional shared Headroom memory module remains disabled in the central service; this Busola adapter is a distinct explicit integration and does not change that service configuration.

A browser-cookie identity does not establish same-person linkage on a second physical device. Stable cross-device traveler/account linkage is a separate product identity requirement; the adapter does not guess it. Authorized team/tools with the same record identity can use the shared One Brain facts. Other privileged clients of the shared cammy namespace remain governed by that existing service's access contract; this does not claim a new per-record authorization layer.

Synthetic live adapter proof covered create/read/update, a real409 VERSION_CONFLICT on stale CAS, clear/tombstone and refusal of a late older write. Route tests cover clear during remote failure, memory pause and pause-during-turn. Public integrated verification enables memory only for its own synthetic traveler; it does not change existing travelers' preferences.

## Recommendation evidence validation

Selected intercity transport modes are checked against explicit product/source evidence. Contradictory narrative is returned to the AI for correction; the application does not substitute scripted prose. Optional alternatives and local transit suggestions remain available. The full integrated suite passes 667 tests.
