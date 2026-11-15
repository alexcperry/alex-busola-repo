# Live outbound Busola persona

Busola-originated outbound SMS/calls use Cammy’s existing number and the persona **Cammy Busola Travel Agent**. The public sandbox controls, scoped context, local phone adapter and signed callback proxy are activated. Normal Cammy incoming behavior, Headroom/OmniRoute model settings and the stable traveler database remain unchanged.

720 application tests and 22 phone protocol/audio tests pass. Live public AI verification restored the existing 10-component sourced trip, recalled €5,250 and Alfama, and used the correct Cammy Busola identity without a new source search. Public readiness is verified; no carrier call or SMS has been sent and physical answering/audio/delivery is not claimed.

Use the customer mobile number in the public sandbox and explicitly choose Send this SMS or Call this customer. The sender is selected server-side. No inbound menu/keyword or new number is needed. Outbound SMS only: inbound customer replies continue through the existing Cammy handler.

Active release: `/Users/atescivitci/cammy/busola-sandboxes/releases/busola-outbound-persona-20261114`. Adapter: `io.simplesmartai.busola-phone-adapter`, loopback7465, public callback-only forwarding through the dedicated Busola access proxy. All credentials remain in the existing canonical vault.

See OUTBOUND-ORIGIN-PERSONA.md, CAMMY-BUSOLA-PHONE-CANDIDATE.md and the release receipt for setup, limits and rollback. The older candidate-only/inbound-selection status is superseded.
