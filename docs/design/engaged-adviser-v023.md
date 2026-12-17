# Busola v0.2.3 — engaged adviser design

## Traveler experience
The same Busola adviser acknowledges the request, delegates immediately and includes one useful optional question in its normal reply when appropriate. Research does not lock conversation or microphone. The adviser remembers explicit answers through the existing client-profile/One Brain pipeline, answers naturally and follows the traveler’s topic. No profile completion target, repeated checklist or invented relationships. Quiet and declines are respected; an unanswered question waits for the traveler.

Meaningful research events can support short contextual findings or a relevant recommendation. The adviser remains available during final assembly, stops optional interjections when the itinerary is ready, and yields immediately to typing/speech. No fixed filler loop, fake traveler messages or fabricated progress. Ordinary traveler-led dialogue is not capped. Bounded unsolicited check-ins prevent the adviser from dominating.

## Coordination
One shared trip and existing One Brain profile, with SQLite working checkpoints/prices. Assistant-only check-ins advance the conversation basis without spending user-change rebase attempts. Genuine traveler changes update the trip; unaffected fresh source evidence is reused. Research and final assembly proceed independently. Context/version/generation/lease checks prevent stale speech, lost replies or competing writes. Background findings update the rendered page through existing SSE events.

## Providers and current measurements
These are baseline measurements from v0.2.2, not proof of v0.2.3 behavior. New staging/public measurements will replace or sit beside these observations.

- Browser capture and LiveKit/Krisp noise input → Deepgram transcription. Individual service latency not independently measured in latest run.
- Busola coalescing/turn control → One Brain shared facts + local working state → Headroom → OmniRoute central model selection. No pinned/excluded models or shared-service changes.
- Actual public v0.2.2 budget/cabin reply6.731s; memory reply during research3.768s. These include transport, application/memory and inference, not separate Headroom/model-selection times. Intake0.603s may include caching and is not cold-model evidence.
- Parallel specialist flights/stays/transfers/experiences → Firecrawl search/page reads; Browserbase fallback when needed → supplier pages. The actual public research/specialist phase55.799s; individual providers not separated yet.
- Final sourced, calendar-validated itinerary assembly17.450s; entire research request73.249s. Ten published price estimates with supplier links, not confirmed inventory.
- ElevenLabs baseline voice → Simli avatar playback. Prior actual synthetic-browser end-of-utterance→decoded-audio9.5215s; individual STT/TTS/render portions not independently measured. Physical iPhone/acoustic speaker/lip-sync quality unverified.

## Verification required
Initial natural invitation before any specialist completion; ongoing traveler replies during research; casual lasting-preference capture and reload; no repeated/declined questions; grounded findings; no lost background work or stale completion; voice barge-in/Stop safety; actual rendered page behavior; unchanged Headroom/OmniRoute route selection; public build/assets and full trip proof before calling deployment complete. Record timestamps and actual model/provider only when reported. Unknown per-box timings remain explicitly unmeasured rather than estimated.
