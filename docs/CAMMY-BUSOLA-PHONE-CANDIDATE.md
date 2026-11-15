# Outbound Cammy Busola Travel Agent telephone adapter

Candidate only; no telephone calls, callback updates, shared-service restarts or activation performed by this agent.

## Definitive flow

Traveler explicitly requests a call in Busola → Busola Next server resolves its existing traveler session → authenticated loopback outbound endpoint → existing Cammy Twilio number calls the **customer** → signed opaque-context callback on Busola’s own public hostname → signed call-bound WebSocket → existing Cammy Whisper STT → Busola `/api/chat` → normal Headroom/OmniRoute selection → Busola answer → existing Cammy Kokoro TTS → customer.

Persona is exactly **Cammy Busola Travel Agent**, owned by the adapter and selected because the originating application is Busola. There is no inbound menu, spoken keyword, Cammy owner persona/private brain, independently selected model, new number, or change to Cammy’s normal incoming behavior.

## Next server contract

`POST http://127.0.0.1:7465/busola/phone/outbound`

Header: `Authorization: Bearer <existing canonical ADMIN_TOKEN>` read from the canonical vault, server-side only.

```json
{"to":"<customer E.164 number>","sessionCookie":"<verified existing Busola session cookie>","purpose":"Brief travel discussion purpose, at most 600 characters","origin":"busola-sandbox"}
```

The Next server must extract the existing verified Busola session from its authenticated request. Never take the cookie or persona from browser JSON. The destination comes from the customer’s explicit request; the existing Cammy number is **From**, never implicitly the recipient. The endpoint fixes the persona and origin; conflicting supplied values are rejected.

Success: HTTP 200 `{"callSid":"CA...","persona":"Cammy Busola Travel Agent","origin":"busola-sandbox","status":"queued"}`. This is carrier acceptance, not a completed call. Errors: 403 missing server authorization, 400 invalid request, 502 unknown/rejected carrier outcome. **Do not automatically retry** a 502; carrier acceptance might be uncertain. No secrets appear in responses.

## Isolated setup and callback mounting

Existing Python: `/Users/atescivitci/cammy/cammy-pipecat/.venv/bin/python`.

Run `scripts/cammy_busola_phone.py` with `BUSOLA_PHONE_PUBLIC_ORIGIN=https://busola-sandbox.simplesmartai.io`. It binds `127.0.0.1:7465`. Existing Twilio SID, auth token and `TWILIO_NUMBER_LOCAL` are read from the canonical vault. No values should be copied into documentation or shell history. Optional `BUSOLA_PHONE_APP_URL` is loopback only, default `http://127.0.0.1:3221`; `BUSOLA_PHONE_PREFIX` defaults `/busola/phone`.

The Busola-owned access proxy on port 3228 must forward **only** signed callback paths `/busola/phone/entry/<opaque-context>` and `/busola/phone/ws` to port 7465, including WebSocket upgrade, before browser BasicAuth. Do **not** publicly forward `/busola/phone/outbound`; it is loopback server-to-server only. Twilio callback signatures are verified against the configured exact public URL. No shared Cammy incoming webhook or shared Caddy change is required by this design.

Contexts expire after five minutes, bind destination/session/purpose, become one-use at the signed callback, and then become a 60-second one-use stream ticket bound to account and call SID. The expected call SID returned by Twilio is checked; if the callback arrives before the REST acknowledgement, the signed account plus opaque context plus exact destination binds it without losing context. The WebSocket receives only a stream ticket, never the Busola cookie.

## Session and speech scope

The trusted session cookie is carried into Busola’s existing session, keeping its existing opt-in memory policy. Caller ID never selects an identity, Cammy owner memory, or a cross-device profile. Before the first telephone turn, GET `/api/chat` with the trusted cookie restores the accepted conversation and token, retaining the current itinerary/cache. Every POST is signed with the existing ADMIN_TOKEN using the server persona HMAC contract. Accepted conversation tokens and turns remain isolated per call and clear on disconnect. The existing Busola server owns shared One Brain retrieval and saving. Cross-call transcript synchronization is not implemented here.

Only `phone_migration/speech.py` and `speech_services.py` are imported from existing release `/Users/atescivitci/cammy/_backups/vapi-migrate-20261113/releases/5f3be63aa3c480044304f89b333fee1a05d42cdd`. Whisper defaults to local port 7460; Kokoro to 7450. No Cammy runtime/persona/model/owner toolchain is imported.

## Evidence and limits

22 hermetic tests cover outbound authentication, existing-number From selection, fixed persona, signed opaque callback → stream roundtrip, context/call mismatch, traveler cookie/token isolation, one-use tickets, failed chat without replay, and unchanged default Cammy routes. Existing SpeechClient, Whisper/Kokoro classes, Pipecat 1.3 serializer and WebSocket parameters were instantiated without provider calls.

No real carrier, live microphone/audio, live Busola phone conversation, or barge-in acceptance is claimed. Full itinerary generation can cause silence while Busola works. Actual device call testing follows isolated activation and explicit caller request.

```bash
/Users/atescivitci/cammy/cammy-pipecat/.venv/bin/python -m unittest discover -s scripts -p test_cammy_busola_phone.py -v
```

Primary protocol references: [Twilio Media Streams](https://www.twilio.com/docs/voice/media-streams), [signatures](https://www.twilio.com/docs/usage/security), [WebSocket events](https://www.twilio.com/docs/voice/media-streams/websocket-messages).

Local readiness: GET `/busola/phone/health` returns only `ready` and the fixed persona, with no numbers, credentials, or external calls. Carrier callback-before-REST-ack is covered by a serialized ASGI roundtrip test; the retained context row binds the call SID even after its one-use callback map entry is consumed.

Audio smoke also runs the actual installed Silero VAD processor with synthetic PCM silence (no false transcript), followed by explicit speech boundary events through the actual segmented Whisper service and WAV validation using a stubbed transcriber. This proves pipeline segmentation/wiring, not real speech recognition. Runtime pipeline now includes Silero VAD before STT. Self-calls to the existing sender number are refused. Uvicorn access logs are disabled to avoid opaque callback context URLs entering access logs.

The call opens with a fixed warm availability question rather than reading the raw task purpose. The purpose is included in every signed AI request as `channelPurpose` (at most 600 characters), so it guides the server-verified conversation while remaining bound to the traveler cookie and HMAC.
