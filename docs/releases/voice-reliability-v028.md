# Busola 0.2.8 quality candidate

This release changes Busola only. Headroom and OmniRoute retain automatic model selection; no provider/model pins, exclusions, shared settings, or shared-service restart are part of this release.

## Changes

- Keep substantive pricing feedback when a malformed itinerary correction needs a bounded retry.
- Follow actual publisher product-detail and public ticket-item links within the existing two-read cap. Render at most one item landing, with no form submission or booking. Read its own price, adult unit and applicability rather than borrowing a parent-page amount.
- Preserve markdown card boundaries and CSS-rendered price/age-label boundaries. Do not stop a browser read while the source still displays a loading placeholder.
- Recognize explicit individual adult age-tier tariffs. Child prices and group/family totals remain excluded. A family-run venue is not a family ticket. Exact-date availability remains unconfirmed unless separately evidenced.
- Ignore unrelated agent departures after the microphone worker is assigned. Allow one bounded same-room continuation window for the assigned worker, with unchanged nonce/sender/sequence validation, expiry and Stop behavior. No replacement room or lease. Show microphone recovery status and log salted identity fingerprints without transcripts or credentials. The initiating cause of a previously observed worker departure remains unproven.
- An optional independent short consultation can run beside full intake under BUSOLA_INDEPENDENT_CONSULTATION=1. It uses the same central route, shared context and validation, cannot change memory or actions, expires after three seconds, and falls back to full intake. It is disabled by default. Only one accepted consultation is delivered; Stop cancels both calls.

## Evidence and limits

The combined offline suite passes 1,455 tests and the isolated sandbox builds. The actual Portugal-Spain conversation returns 12 sourced component prices, ten calendar days, four Lisbon nights and five Madrid nights. The EUR5,500 to EUR5,250 edit retains the food tour, selected products, source links, dates and room split without repeating source research; reload and One Brain readback pass. These are published estimates, not confirmed May inventory or bookings.

Before the independent-consultation experiment, measured decoded voice delays were 4.35 seconds initially, 5.10 seconds during research and 6.46 seconds for a budget edit. A forced input break recovered media in 6.659 seconds; a later forced avatar failure retained microphone and audio-only speech. The same input connection lasted over six minutes, and the spoken budget edit retained the trip facts. This is instrumented desktop-browser evidence, not a physical iPhone/noisy-venue qualification or a thirty-minute endurance test.

The independent-consultation live comparison is recorded separately. Do not infer latency acceptance or deployment from source tests, feature flags or this document. Current runtime and activation receipts are authoritative. Artifacts: /Users/atescivitci/cammy/_artifacts/busola-voice-recovery-20261212.

## Remaining-repair qualification, December 12

The worker now waits at most ten seconds (also bounded by the existing grant expiry) for the same traveler after a transport departure. It does not replace the room or Deepgram stream. Old SID tasks and pre-gap/cross-gap recognition are fenced; a mixed old/fresh speech-end carrier cannot suppress the fresh boundary. Explicit Stop, expiry and final room shutdown still clean up immediately. Eleven Python worker tests, three boundary/config tests and independent client/hook review pass.

The browser clears only unfinished speech fragments on input transport recovery, preserves submitted turns and trip state, and waits for a valid next worker packet before marking input ready. Duplicate reconnect notifications do not allocate a session. The recovery message asks the traveler to repeat an unfinished sentence rather than silently combining it with later speech.

A targeted validation check rejects reversed comparisons between the sourced trip-total and traveler-budget placeholders, with arithmetic feedback to the existing bounded AI correction loop. It does not write the reply, select inventory or alter routing. The observed false statement that EUR1,557.90 was above EUR5,500 is covered.

R6 sustained the existing input session for 382.679 seconds, with two injected signaling breaks and one avatar fault. Subsequent decoded responses took 4.772, 3.373 and 3.715 seconds. The spoken EUR5,500 to EUR5,250 cut retained Alfama, both rooms, dates and choices. Stop completed with HTTP200 cleanup and no remaining Busola input rooms. This proves post-recovery speech and audio-only continuity, not lossless audio during a break, a hard SDK rejoin, physical iPhone quality, noisy-venue performance or a latency target.

Public activation is still pending. Central cold-selection work belongs to Lead and is separately uninstalled; do not represent it as shipped with this application. The optional independent consultation remains an experiment, with no proven general latency win and disabled by default.
