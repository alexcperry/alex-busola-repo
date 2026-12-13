# Adviser continuity during background research

Staging candidate, based on a036499 (public v0.2.8). Public unchanged while Ates tests.

## Problem
The proactive adviser had a lifetime ceiling of three publications/six attempts per research job. It also required a new traveler answer or changed completed findings. After an acknowledgement, an AI wait, a transient failure, or a long source search with no new findings, it could stay silent indefinitely even though the adviser and research transports were independent.

## Change
Remove the lifetime ceiling so consultation can continue as the traveler answers. During active research only, a lightweight client wake may offer the AI another turn after 12 seconds without an adviser attempt. This is an opportunity for real consultation, not generated speech or a fabricated traveler turn. The AI can ask one relevant unknown preference or offer a contextual observation; it can still choose to wait. Two idle opportunities without another traveler answer bound repeated model calls. New answers renew those opportunities. Existing explicit quiet, unanswered question, input/voice activity, active foreground request, job identity, conversation generation and research completion guards remain. Server reservations prevent competing adviser inference; stale responses never overwrite newer conversation or a finished itinerary.

One Brain persistence, Headroom, OmniRoute automatic model selection, ElevenLabs and Simli are unchanged. No pins, exclusions, supplier changes or shared-service restarts.

## Validation
1,469 offline checks pass, including paced recovery without new findings, recovery after a failed optional inference, consultation beyond three publications, bounded idle attempts, unanswered questions, quiet, supersession and completion. Typecheck/build pass. Real staging voice/research proof is recorded separately in /Users/atescivitci/cammy/_artifacts/busola-adviser-continuity-20261213/VOICE. A passing offline timer test alone is not a humanlike voice claim.

Rollback: discard this candidate; no public app changes were activated.
