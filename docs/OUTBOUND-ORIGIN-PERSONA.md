# Origin-based outbound persona

The initiating application selects the role. A call or SMS initiated in Busola uses Cammy’s existing telephone number as sender and **Cammy Busola Travel Agent** as persona. The customer is the recipient. No inbound menu, keyword, new number, or change to normal Cammy incoming behavior is involved.

```mermaid
flowchart TD
 B[Busola sandbox request] --> C[Server-owned origin, persona, customer, trip and purpose]
 C --> S[SMS: existing Cammy sender with Busola identity]
 C --> P[Call: existing Cammy number via Twilio]
 P --> U[Customer answers]
 U --> V[Existing Cammy Whisper speech recognition]
 V --> A[Busola conversation using the bound traveler session]
 A <--> M[One Brain accepted preferences and trip facts]
 A --> H[Headroom: preserve travel facts while processing context]
 H --> O[OmniRoute automatic model selection]
 O --> R[Cammy Busola Travel Agent reply]
 R --> T[Existing Cammy Kokoro speech]
 T --> U
```

The browser supplies the customer destination and purpose, not the sender or persona. The Next server resolves the existing traveler session and validates any saved trip ID. A durable atomic action receipt prevents automatic duplicate dispatch after an uncertain outcome. The loopback telephone adapter reads the existing canonical Twilio sender and ADMIN_TOKEN. No additional secret or customer PIN is created.

The callback uses the Busola-owned public hostname. Only the signed callback and WebSocket paths are forwarded to the isolated adapter; its outbound placement endpoint stays loopback-only. Existing customer session, accepted conversation, saved trip ID, persona and purpose remain bound together. Signed server context carries the persona and purpose into the AI; public JSON cannot change them. One Brain remains the accepted-fact authority, with SQLite used for operational checkpoints, current prices and action receipts.

## Verification boundaries

No customer phone call or SMS is sent automatically during deployment. Local/mock-carrier tests establish dispatch shape, signatures, sender selection, one-use context, session continuity, audio segmentation and receipts. Live AI rehearsal checks persona and remembered facts without contacting a carrier. Actual carrier delivery, a customer answering and physical-device speech quality require the customer's explicit demo call/SMS action.

SMS currently sends outbound travel updates; customer replies still follow the existing Cammy inbound handler. Two-way Busola SMS conversation is not established by this outbound implementation. The telephone adapter is a single process with bounded in-memory call contexts; multi-worker/restart continuity is not a production scalability claim.
