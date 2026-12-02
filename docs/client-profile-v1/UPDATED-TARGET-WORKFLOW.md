# Busola — trusted travel advisor with a coordinated team

## Experience rule

Profile learning is opportunistic. No interrogation, questionnaire, completion target or required contact collection. An incomplete profile is normal. Ask a relevant optional question only when it naturally helps the current conversation. Acknowledge, listen or leave comfortable silence when that is better. Do not end every reply with a question. Only genuinely required trip facts can hold up a date-specific search; profile completeness cannot.

Example: “I’ll check flights and stays. You mentioned photography—would you enjoy exploring on foot?” Ask this only when relevant and not already answered. If the traveler wants quiet, let the team work quietly. Progress messages describe real work or findings, never invented progress or repeated filler.

## Updated target workflow

```mermaid
flowchart TB
    U[Traveler on phone or laptop\nText · voice · avatar] <--> A[Clear audio\nEcho reduction · noise and competing-voice isolation]
    A <--> C[Cammy — trusted Busola advisor\nListen · consult · remember · respond naturally]
    C -->|Delegate as soon as the brief is actionable| T[Coordinated specialist team\nFlights · stays · transfers · experiences]
    T --> W[Tool layer\nSupplier inventory when connected\nFirecrawl search · Browserbase browsing]
    W --> E[Evidence + itinerary engine\nSourced prices and links · coherent dates\nBudget and package comparisons]
    E --> R[Thoughtful recommendations\nExplain choices · optimize the trip\nOffer worthwhile upgrades without pressure]
    R --> C
    C --> H[Traveler chooses\nSupplier checkout or human travel-agent handoff]
    H --> S[Continuous service\nChanges · protected experiences\nIn-session updates · email · SMS · calls]
    S --> C
    C <-->|Shared context| B[ONE BRAIN\nTraveler profile · preferences · trip context\nWhat changed · what matters]
    B <--> D[Structured client database\nPeople · facts · interactions · contacts · trip links]
    T <-->|Shared context| B
    C --> M[Headroom + OmniRoute\nCentral model selection]
    T --> M
    C -->|New budget or preference| E
```

The advisor remains available throughout background research. A new preference updates the shared brief; a budget-only edit reuses matching fresh source evidence and re-optimizes. Changed destinations/dates refresh affected evidence. Old jobs cannot overwrite the latest traveler facts or publish after a clear/Stop. The client controls booking and can request human support; that connection must be verified before an operational claim.

## Implementation plan

1. Separate foreground conversation from background work. Research has its own request and completion, so it does not lock the advisor. Protect against duplicate jobs, stale publication and cancellation. Preserve useful completed source work for the current matching trip.
2. Make the advisor attentive. Brief, relevant replies; gentle clarification only when needed; no filler loops; no repeated questions. Deliver findings when the traveler is ready rather than speaking over them.
3. Build the client profile naturally. Store structured, traveler-supported facts, distinguish lasting preferences from trip-only choices, associate each fact with the right person, and retain correction history. Keep One Brain shared memory and the SQLite working projection synchronized. Do not infer family relationships, addresses or names.
4. Improve busy-place voice. Compare server-side voice isolation, microphone/speaker echo handling, interruptions and end-of-turn timing. Preserve the preferred ElevenLabs v4 Turbo voice as the reference. Select a conversation stack on measured interaction quality, not a voice sample or vendor claim. A native speech-to-speech engine changes conversation/model ownership and is an architecture comparison, not a cosmetic voice replacement. Preserve the central model-selection design during this work.
5. Qualify the integrated experience. Test unfamiliar trips, natural preference changes during research, a budget cut with protected experiences, profile recall on a new trip, noisy speech, interruptions, Stop/reconnect and phone/laptop layouts. Distinguish genuine model replies, source evidence, synthetic media tests and physical-device acceptance.
6. Release only the tested candidate, preserve the v0.1.8 rollback baseline, and refresh the handover/evidence after qualification. Routing remains owned by Lead and Helper.

## Proposed additions, removals and retained capabilities

Add: independent foreground/background operation; opportunistic structured learning; source-linked profile facts and family members; server-side noisy-room voice isolation; contextual delivery of completed findings; stale-result protection; visible structured profile/export.

Remove from the interaction: waiting for an entire itinerary before answering; repetitive filler; questions asked to fill empty fields; automatic survey-style follow-ups; repeated collection of known details; progress claims without evidence. Remove profile completeness as a readiness criterion.

Retain: One Brain; Headroom/OmniRoute model selection; real source evidence and supplier links; coherent multi-city scheduling; budget revision and protected experiences; thoughtful upgrades; supplier checkout; the human-support option; existing Cammy outbound persona/channels.

## Quality targets, not measured guarantees

- Aim for a substantive conversational reply in 1–2 seconds on ordinary turns; do not mask a 30-second foreground model wait with chatter.
- Research can take longer while the advisor remains usable. Update only for real progress, a useful question, a finding or an actionable failure.
- Measure interruption-to-audio-stop on the actual device, not just a control event.
- Verify that nearby voices do not become traveler requests and that noise processing preserves budgets, names and dates.

## Current evidence and limits

Source/staging only: separate research endpoint, advisor behavior, profile schema/export and synchronization changes. The public v0.1.8 baseline is unchanged. Earlier full offline suite passed 843 checks; final checks after the most recent wording/type refinements remain part of qualification.

One staging live-model follow-up returned in 3.718 seconds while research was still running. A separate foreground sample took 33.613 seconds; timing evidence was sent to Lead. A cold-latency improvement is not established. A synthetic noisy-audio LiveKit run activated Krisp VIVA, returned actual avatar/audio and retained the 1200-to-1500 EUR correction; this is not a physical café/mobile test. Local browser access is currently unavailable in this chat, so rendered mobile/laptop and subjective conversation acceptance remain unverified.
