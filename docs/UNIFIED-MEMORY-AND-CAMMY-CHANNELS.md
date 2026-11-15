# One Brain and existing Cammy demo channels

## Design and implementation

Headroom's generic memory feature defaults off and supports its own SQLite or Qdrant/Neo4j store. There is no installed One Brain backend behind that switch. Enabling it would add a separate memory system. Busola instead reads its canonical scoped One Brain accepted profile and trip facts before AI turns, with no forced Headroom bypass. OmniRoute retains automatic model choice; no model/provider setting was changed.

SQLite retains session identity, accepted conversation/checkpoint mechanics, current source evidence/price cache and action receipts. It is an operational cache, not a second authoritative traveler fact store. Newer One Brain trip facts reconcile every turn. A budget-only change preserves fresh source evidence; dates/destination/party changes invalidate mismatched quotes. Accepted preferences are included in AI context and source hints. Pending sensitive-field consent remains local until accepted. Read/write/unconfirmed receipts distinguish One Brain unavailability from absent data. Existing memory opt-in/pause/erase settings remain effective.

Shared continuity requires the same server-owned traveler scope. This release does not identify arbitrary browser cookies or caller IDs as the same person.

## Reused Cammy capabilities

- `/api/channels/transcribe` -> existing local Whisper service on 7460.
- `/api/channels/speak` -> existing local Kokoro service on 7450.
- `/api/channels/sms` -> existing Cammy orchestrator SMS sender on 8787, using its existing Twilio number and canonical credentials. The browser never chooses a sender. An atomic scoped action receipt precedes the send; uncertain outcomes are not automatically retried.
- `/api/channels/status` reports configured/healthy separately from actual message delivery or telephone connection.
- The existing avatar/voice option remains available. New Cammy speech goes through the same Busola conversation and Headroom/OmniRoute path.

## Telephone status

The isolated candidate in `scripts/cammy_busola_phone.py` reuses Cammy Pipecat, local speech and Twilio media transport. It does not launch a Cammy persona or use owner-private memory. Fifteen protocol tests and runtime construction checks pass. It is **not activated on the existing number**. The current Cammy entry has no Busola runtime-persona dispatcher. A namespaced proxy mount and an explicit per-call Busola routing choice must be integrated before real carrier testing. No shared phone/Caddy service or Twilio callback was changed. No number was bought, call placed or SMS sent during development. See CAMMY-BUSOLA-PHONE-CANDIDATE.md for exact setup and remaining limits.

## Rollback

Keep `/Users/atescivitci/cammy/busola-sandboxes/releases/busola-routing-contract-20261114` and its persistent SQLite location. The candidate is isolated; rollback a later Busola-only activation by restoring the saved LaunchAgent pointer and using the existing health-gated restart helper. Never replace the stable traveler database or enable Headroom native memory as a workaround.
