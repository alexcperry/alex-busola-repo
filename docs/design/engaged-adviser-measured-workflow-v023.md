# Busola v0.2.3 staging — measured workflow and remaining limits

This is a staging assessment, not a live-deployment receipt. Measurements come from the real Chrome interface with synthetic prerecorded traveler speech, genuine speech/AI/audio/avatar services, and captured HTTP responses. This was not a physical iPhone or human acoustic quality test.

## Conversation and research work concurrently

```mermaid
flowchart TD
 U[Traveler: text or voice] --> IN[Voice input: LiveKit + Krisp VIVA → Deepgram nova-3\nLast transcript arrived 0.682s after clip ended]
 U --> CHAT[Busola adviser: One Brain trip/profile context\nRead 7.51ms; brief save+readback151.05ms]
 IN --> HOLD[Wait for complete utterance\nMeasured final-transcript→submission0.752s]
 HOLD --> CHAT
 CHAT --> CENTRAL[Headroom → OmniRoute model selection → chosen model\nCombined central response headers6.960s\nActual provider claude / model claude-opus-5]
 CENTRAL --> ADVICE[Warm reply: acknowledge preferences, answer naturally\nBrowser brain request→final reply7.453s]
 ADVICE --> TTS[ElevenLabs baseline voice\nFirst PCM0.168s after request]
 TTS --> FACE[Simli avatar/audio playback\nPCM→first decoded non-silent audio0.472s]
 FACE --> U
 CHAT --> DELEGATE[Delegate research immediately\nFull trip action search and actual job started]
 DELEGATE --> TEAM[Parallel specialists: flights, stays, transport, experiences]
 TEAM --> TOOLS[Public search/page retrieval: Firecrawl\nBrowserbase is an available fallback, not proven exercised here]
 TOOLS --> SOURCES[Supplier/operator/public-source pages\nValidate own product, price, currency, unit and applicability]
 SOURCES --> ENGINE[Evidence + itinerary engine\nCalendar/night counts, budget arithmetic, source links]
 ENGINE --> SYNTH[Headroom → OmniRoute → itinerary synthesis\nTurkey synthesis model phase16.954s in captured result]
 SYNTH --> PAGE[Update page with itinerary and prices]
 TEAM --> EVENTS[Meaningful finding/delegation events]
 EVENTS --> CHECK[Optional adviser check-in\nActual Lisbon publication3.655s; next call chose wait2.961s]
 CHECK --> ADVICE
 CHAT <--> BRAIN[One Brain: shared trip details and traveler profile\nSaved receipt matched later reload/readback]
 PAGE <--> BRAIN
```

Arrows show dependencies and parallel work, not a serial sum. The central box includes Headroom, OmniRoute and upstream response time together; this capture cannot assign a separate latency to each. Headroom does not receive an independently measured model-selection duration here. Busola did not pin or exclude models.

## Measured 9.528-second spoken-response gap

Preference clip: 10:23:13.207–10:23:19.144 UTC, December 3, 2026. First decoded response audio:10:23:28.672 UTC.

| Stage | Measured elapsed | Meaning |
|---|---:|---|
| Clip end → final transcript |0.682s|Combined microphone transport/noise processing/STT endpoint arrival; individual services unseparated|
| Final transcript → submitted turn |0.752s|Utterance coalescing, preserving natural pauses|
| Submit → brain request |~0.001s|Browser dispatch|
| Brain request → completed reply |7.453s|App/One Brain/Headroom/OmniRoute/model/validation together|
| TTS request → first PCM handed to renderer |0.168s|ElevenLabs HTTP/first audio plus app handling|
| First PCM → first decoded non-silent audio |0.472s|Simli/LiveKit/browser media together; not physical speaker onset|
| **Clip end → decoded audio** |**9.528s**|Dominant delay remains conversational inference, not avatar rendering|

Within the brain request, server logs show One Brain brief read7.51ms and brief write+readback151.05ms. Central policy check0.11ms, request-to-response-headers6960.29ms, response body parsing0.68ms. These nested observations must not be added again to the7.453s parent duration. The `/api/chat`200 response headers arrived early because its response is streamed; headers alone do not establish a completed AI reply.

## What the actual interface demonstrated

- Turkey–London: full request containing “might enjoy” started background research; the adviser continued naturally while specialists worked. Preference answer received a relevant response, with no additional search in that foreground call.
- Canonical itinerary: Boston→Istanbul May 14–18 (4 nights)→Cappadocia May 18–23 (5 nights)→London May 23–24 (1 night),2027;2 adults,USD 10,000. Eleven dated days. Bosphorus dinner cruise appears once,May 16. Numerical10-line sum3384.70USD. **The captured cruise proof initially lacked the per-person unit; see qualification note below.**
- Profile: save receipt for3 new facts matched later Google-independent One Brain readback version `9a9a5cadd309cfa97c13b3a37047a4e84437187cb264ecbe00675703934330d8`;4 active source-quoted facts cover comfortable travel, street photography, relaxed mornings and vegetarian food. Reload retained plan and facts.
- Separate Lisbon journey: actual proactive adviser said Lisbon’s hills suit a central base and trams/funiculars, while research ran. Published call: model3647ms,total3655ms (browser about3.67 s), provider `claude`,model `claude-opus-5`; next event chose waiting2961ms instead of repeating questions. This establishes actual event-driven optional engagement, not merely a prompt or mock test.
- Lisbon pricing was **partial**: only TAP flight party estimate305.82EUR was priced;3 components remained unpriced. This is honest missing-data behavior, not a complete-price pass. No firm future figures should be promised when no next job exists; final coordinator lifecycle instruction was corrected and still requires actual final qualification.

## Actual versus available partners

| Role | Observed or configured | Evidence boundary |
|---|---|---|
|Shared memory|One Brain|Actual save receipt and later matching version/facts readback|
|Context/routing|Headroom + OmniRoute|Actual central correlated logs; models remain selected centrally|
|Chosen AI on adviser samples|Reported `claude` / `claude-opus-5`|Observed identity, not a configured pin or promise all requests choose it|
|Speech input|LiveKit, Krisp VIVA, Deepgram nova-3|Genuine worker/browser path; individual latency not isolated|
|Voice output|ElevenLabs baseline voice|Genuine speech endpoint/PCM; captured voice-status responses reported `eleven_v4_turbo`|
|Face/playback|Simli over LiveKit|Real video/audio capture; realism/lip-sync quality not scored from timing alone|
|Public research|Firecrawl and fetched public pages|Supplier/price proofs retained; no claim individual search duration isolated|
|Browser fallback|Browserbase|Available integration; no actual-use proof from this capture|
|Price sources|Momondo/KAYAK,Viator,Turkey Family Tours,Rome2rio,Mog and Dog Travels,TripCosts;ECB conversion|Published estimates/guides, not exact-date inventory or supplier-confirmed bookings|

## Noise session and qualification limits

The new owned voice session remained active approximately160.9 seconds from Start to manual Stop (noise grant issued a little later), with no `noise_input_failed` diagnostic. Owned cleanup returned200. This failed to reproduce the earlier120.249-second auto-stop; it does not prove its initiating cause fixed. The old worker channel-close errors occurred after browser cleanup started. New finite pre-Stop failure diagnostics distinguish worker STT/Krisp, sequence/shape and connection failures without recording private payloads.

The initial selected Viator62.85USD proof had price/currency JSON-LD but no per-person unit text. A fresh own-product read found “From $62.85 per person”; the generic extractor now prioritizes and verifies that source unit. Old cached numeric proofs are invalidated by source contract v4, preserving trip facts/product identity as unpriced. **A fresh final run under this contract is required before claiming10 independently qualified prices.**

Remaining limits:9.528seconds is still a material conversational wait; avatar realism/lip-sync and physical iPhone noise/interruption quality need human/device assessment; published estimates do not establish requested cabin/date availability or bookings. No live v0.2.3 deployment is asserted by this handout.

## Evidence

- `voice-check-2/events.jsonl`, corresponding chat/research/adviser/memory responses and `capture.webm`.
- `staging-runtime-2.log`: correlated model/provider and nested memory/transport timings.
- `challenger/ACTUAL-STAGING-2-REVIEW.json`: schedule/profile/voice proof and initial unit-proof blocker.
- `challenger/cache-v4-final-tests.log`:147/147 agent/session checks; `activity-unit-final-tests.log`:100/100 extractor/card checks.

## Final qualification update

The third fresh run produced valid priced candidates for all 10 slots under v4, including an own-source Standard Bosphorus **Dinner** Cruise at EUR 20 per person (USD 21.71 after recorded ECB conversion). The previous basic-cruise substitution is no longer the accepted priced candidate. However, final central AI synthesis failed: fresh run 99.256 seconds/503, explicit saved-evidence resume 15.638 seconds/503. Resume skipped fresh search, but did not recover a completed itinerary. Deployment approval remains on hold. See `challenger/FINAL-V4-SOURCE-REVIEW.json`.

## Assembly recovery update

The earlier heavy assembly used the foreground 30-second policy; central logs identified a deadline-ended Inkling stream and a later Groq capacity rejection following another route timeout. Heavy final itinerary assembly now uses the existing central **background** policy and normal JSON transport, while the independent conversational adviser remains foreground. No model pins/exclusions or shared routing settings changed. The saved-source staging resume returned HTTP 200 in **43.916 seconds**, all 10 selected prices/links, USD 2,850.11, the correct dinner cruise (USD 43.42 for two), 11 days and 4+5+1 nights, without fresh search. This is a recovery pass, not a cold-first pass. An empty duplicate final-day row caused an avoidable model repair; the latest app normalizes only redundant blank rows, preserving meaningful content. Unsupported property adjectives/amenities are now explicitly prohibited; fresh final prose verification remains necessary.

## Final functional staging approval

Fresh actual Chrome text+synthetic-voice journey completed on the first research request in 75.348 seconds, with one approximately19.7-second final assembly and no repair. All10 source-linked component prices total USD2,697.52 under USD10,000, correct4+5+1nights/11days and dinner cruise once. Natural preference conversation, actual optional proactive question and reload retention were observed. The last spoken preference reply took12.1547seconds from clip end to decoded audio. Voice stayed connected approximately150.087seconds until manual Stop with no noise failure; Stop-current-reply reached Simli SILENT in about160ms. Functional staging is approved, **not** the humanlike latency/lip-sync quality target or physical iPhone validation. Public activation and public proof are separate. Bound receipt: `challenger/FINAL-FUNCTIONAL-STAGING-APPROVAL.json`.
