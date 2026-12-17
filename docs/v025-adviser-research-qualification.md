# v0.2.5 staged adviser and research qualification — 7 December 2026

Status: staged and independently reviewed. Public v0.2.4 has not been changed by this work. This is not full itinerary/pricing or physical-phone acceptance.

## What changed

- A committed voice reply releases conversation scheduling after playback while optional profile/One Brain receipts continue. A pending, uncommitted consultation still preserves the decision/journal boundary.
- A committed chat tail no longer causes the page to discard a valid independent adviser response. Profile learning tolerates assistant-only token advancement but rejects clearing, newer traveler turns and pending corrections.
- Proactive adviser turns have a shorter output budget and omit repeated trip recaps. The existing consultation-first inference can emit a specific brief preference statement, without requiring another question or another model call. Budget/date/count/action statements wait for the validated decision. Statements are journaled as assistant statements, not traveler facts or answered questions.
- Required clarification/failure audio after an early statement is queued once, retains priority over research announcements, and clears on a new traveler turn or Stop.
- Research within the traveler budget is treated as a search criterion, not proof that a priced itinerary fits. Unsupported current-plan fit claims remain rejected. Hotel/activity-only research does not require a flight origin.

Headroom and OmniRoute source/settings, ranking, provider pool and model selection are unchanged. No named model or provider is pinned or excluded. All app inference retains the normal Headroom path and central automatic route; qualification used an isolated gateway snapshot behind that same Headroom with the full current pool and spending policy.

## Evidence and limits

Artifact directory: `/Users/atescivitci/cammy/_artifacts/busola-engaged-adviser-20261207`.

- Full offline suite: 1,335 passed; zero failed/skipped. Production build passed. Independent focused integration review: 236 passed. These checks do not substitute for live results.
- Actual browser voice used prerecorded synthetic microphone audio through the real transcription, model, ElevenLabs and Simli services. This was not a physical iPhone or busy-venue test. No lip-sync quality score is claimed.
- Earlier concurrent preference reply: 6.23 seconds acoustic speech end to first non-silent decoded output.
- Final first preference reply: 4.1991 seconds. Input/end-of-turn: 1.8708 seconds; AI to validated conversational prefix: 1.6535 seconds; TTS to first PCM: 0.1710 seconds; renderer to first decoded sound: 0.5038 seconds. Prefix and profile learning occurred during actual active research. One prefix/TTS delivery, with no duplicate full decision speech. Model identity reported by the central stream: `claude-sonnet-5-5`; the app did not pin it. Different requests and selected models prevent attributing the whole improvement solely to this patch or promising this timing universally.
- New watercolor/bookshop interests were saved with One Brain receipts and found on later app readback. EUR 900, two adults, one double room and the current dates were retained. See `FINAL-PREFERENCE-READBACK.json` and `voice-armed-overlap/MEASURED-TIMING.json`.
- A second accidental fixture activation while saving the capture happened after research had ended; it is excluded from acceptance. The recorded clip is 109.969 seconds. The first measured fixture remains independently identifiable by its turn and timestamps.
- Last research job did not pass complete itinerary/pricing acceptance: source interpretations were rejected and the bounded test-dispatch ceiling prevented completion. Prior runs produced partial itineraries with missing prices. Do not label these complete priced/verified bookings or a full sandbox quality pass.

The remaining measured adviser delay is primarily input/end-of-turn and central model response time. Four seconds is still above the desired humanlike experience. Keep this limitation explicit. Native NVIDIA adapter qualification is separate and is not established by these tests.

## Anthropic voice assessment

Anthropic documents voice conversations, interruptions and connected tools in Claude's mobile, desktop and web apps: https://support.claude.com/en/articles/11101966-use-voice-mode . This review did not establish a documented embeddable equivalent compatible with Busola's current Headroom/OmniRoute path. No voice provider was switched; ElevenLabs remains the baseline.

## Normal shared-route follow-up

Additional evidence: `/Users/atescivitci/cammy/_artifacts/busola-v025-normal-route-20261207`.

The follow-up runs use the actual shared Headroom8791 -> OmniRoute20128 path, build5343281, without the previous gateway snapshot or upstream override. The artifact-only model observer clones responses; it does not change routing, bodies, headers or provider results.

Additional app fixes:

- Quality feedback counts strictly verified claims before display caps and duplicate removal. Valid third offers/duplicates no longer create false source failures; invalid amounts remain rejected.
- Intercity air selections require independently sourced airport-access legs at each end, with separate party arithmetic. Ground-only intercity selections do not acquire these charges. Airport slots include a bounded official-network fare discovery query; no reverse-direction fare is cloned.
- Prospective research/planning within a budget is distinguished from claims that existing products fit. Separate affirmative product-fit clauses still require evidence.
- A redundant continue field is a no-op only when trusted state says research is already running, no actual lifecycle directive exists, and its exact keys/evidence identify the latest traveler turn. It cannot start/resume stopped research or override Stop.
- The input worker preserves distinguishable true Deepgram UtteranceEnd events; short endpoints keep the correction grace. Isolated staging worker name/ephemeral port avoid competing with the public worker. Production defaults remain unchanged.

Measured ordinary prerecorded voice during genuine research: 5.5535 seconds acoustic end to first decoded sound. Components: input1.5364s, AI-to-speech-request3.3075s, ElevenLabs firstPCM0.1812s, decoded media0.5284s. New botanical-garden/pottery preferences were accepted and displayed. True UtteranceEnd was not observed in this sample, so no latency gain is attributed to that normalization. This remains above the desired humanlike speed; no physical-phone/noisy-room acceptance is claimed.

Follow-up full offline suite: 1,350 passed, zero failed/skipped. Independent source review passed for the bounded airport search, strict evidence accounting, continuation no-op, speech-boundary provenance and budget-language changes.

The complete normal-route trip/budget-cut rerun and final browser capture remain qualification gates. Mac lock blocked the next browser retest; the user was asked to unlock it. Public activation is not established by these source/offline findings.

### Complete priced itinerary and corrected budget-cut check

`pricing-8/VERIFICATION.private.json` records a functional pass: London -> Lisbon11–15May -> Madrid15–20May2027, three adults/two rooms, four Lisbon nights/five Madrid nights, ten dated itinerary days and12 independently sourced published-price components including both intermediate airport legs. The5500->5250EUR cut retained the Alfama tour and every selected source/price/date; subsequent app and One Brain readback passed. These are advertised estimates, not confirmed date/party bookings. The initial8.835s reply and6.188s cut exceeded the5s foreground test target.

A subsequent narrow evidence-link repair handles an unambiguous leading budget-cut imperative followed by a condition on retaining choices. It does not infer an amount, change the AI-selected operation or accept conditional/reversed cuts. `budget-citation-live/RESULT.private.json` verifies the same sourced itinerary,5500->5250EUR and unchanged12 evidence lines after reload, with the cut accepted in3.28543s and retention returned in31.48ms. No repeat source lookup was needed. The remaining voice-speed limitation and locked-Mac browser qualification hold remain explicit; there has been no public activation.

## Final normal-route staging qualification

The Mac was unlocked for two actual browser/media runs during real research. Independent timing audit confirms ordinary preference replies at4.3610s and4.8336s acoustic end to first non-silent decoded audio, excluding greeting and later research announcements. New preferences were retained. Each accepted reply used one consultation/TTS response. These prerecorded-input samples are not physical iPhone/noisy-room/lip-sync acceptance and do not establish a universal sub-five-second bound; the earlier5.5535s variation remains recorded.

Further causal fixes remove redundant continuation validation from an already authorized fresh search and recognize bounded neither/nor uncertainty rather than rejecting it as a confirmed booking. Separate booking assertions remain rejected. Shared-source discovery passes at most two fresh same-city URLs, never sibling fares/proofs; the current leg is re-read and independently verified. The general evidence anchor now recognizes suffix currencies such as1,92€, matching the strict price parser, and bounded airport context retains network fare/unit alongside airport coverage. Activity must-have relevance no longer requires unrelated interests in every transport component. No operator shortcut was expanded.

Final full offline suite:1358passed,0failed,0skipped; typechecking and independent scoped reviews pass. `source-sharing-live-2/RESULT.private.json` records the real app's complete12-price result, EUR5250budget, Alfama protection and four/five night calculations; research took18.7595s after a2.6746s accepted foreground request. All12 lines have public source links and verified published-price arithmetic; requested-date/party availability remains unconfirmed. `final-staging-budget` records the final reset/cut/retention/reload check. Headroom8791 and OmniRoute20128/build5343281 remain intact, with no model pins/exclusions. Lead/Helper collaboration messages have been posted; no unreceived peer verdict is claimed.

Public activation and post-activation evidence are recorded separately in `/Users/atescivitci/cammy/_artifacts/busola-v025-normal-route-20261207/ACTIVATION.json` and the public verification artifacts. Do not infer activation from this staging report alone.
