# v0.2.4 staging quality repair

This candidate is not activated on the public sandbox. Headroom and OmniRoute selection remain central; no model pins or exclusions were added by these Busola changes.

## Corrected behavior

- Foreground speech cannot claim a full-trip budget fit without fresh complete prices for the same trip under the current cap. Future search goals remain conversational; the same predicate protects itinerary assembly and saved-plan projection.

- Compound direct instructions such as a budget/date edit followed by “don’t research yet” are accepted. Hypothetical, reported and quoted commands do not cancel delegated work.
- “Keep the current selection” before any products exist is an inert optional flag. Valid traveler facts still apply; nonempty invented IDs and malformed existing selections remain errors.
- Budget edits retain existing fresh sourced products even when some required components remain unpriced. Resume can reuse those selections without another search or model call.
- Intercity air selections expose departure-side and arrival-side airport access as unpriced dependencies when the current source contract has not sourced them. A component subtotal is not a complete trip budget. Separate room listings do not prove co-location; the app discloses that uncertainty without requiring a particular hotel.

## Verification and limits

The actual captured Edinburgh–Prague/Vienna response replays offline with the EUR 3,200 to EUR 2,950 cut, September 4–11 2027 dates, four Prague and three Vienna nights, one double room and the saved preferences. Offline replay is not a successful new provider run.

The earlier fresh desktop voice measurement was 4.608 seconds from estimated acoustic speech end to first non-silent decoded reply; its AI call took 2.576 seconds. It used a prerecorded input fixture through the real vendor path, not a physical iPhone or noisy venue. No lip-sync realism score was established.

The last actual unfamiliar-trip retry failed on the now-corrected empty-selection flag. Its correction reached the approved 30-dispatch staging ceiling. Further provider qualification and public activation are pending; do not infer success from offline tests.

Ten published source prices were retained in the Portugal–Spain fixture, including the Alfama tour and four plus five hotel nights. They are published estimates, not exact-date availability or confirmed bookings. That fixture’s selected intercity flight lacks two sourced airport-access connections, so full door-to-door cost remains incomplete. The follow-up must retrieve appropriate evidence or let the AI select a suitable fully evidenced alternative.

Local evidence root: /Users/atescivitci/cammy/_artifacts/busola-dual-task-20261205. Review combined-quality-repair, itinerary-coherence, NO-SELECTION-ACTUAL-REPLAY.json and production-mode-voice. No credentials or private traveler state are included in this document.
