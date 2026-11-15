# Busola on the existing Cammy telephone line — inactive adapter candidate

This candidate adds an isolated Busola voice application. It does not buy a number, change Twilio, send SMS, make calls, change Caddy, restart Cammy, or activate callbacks. Existing Cammy routes and its default persona remain untouched.

## Exact request flow

Existing Cammy Twilio number → explicit caller selection of Busola in the existing dispatcher → signed POST `/busola/phone/entry` → one-use call/account-bound stream ticket → signed WSS `/busola/phone/ws` → Twilio mu-law stream → existing Cammy local Whisper STT → Busola `/api/chat` → normal Busola Headroom/OmniRoute model selection → Busola reply → existing Cammy local Kokoro TTS → Twilio audio stream.

The adapter imports only `phone_migration/speech.py` and `speech_services.py` from the existing phone release. It never invokes Cammy’s owner persona, private brain, model client, or tool permissions. It does not select a model. Search, itinerary, and Busola memory behavior belong to the existing Busola backend.

## Files and setup

- `scripts/cammy_busola_phone.py`: FastAPI signed entry/WebSocket routes and Pipecat bridge.
- `scripts/test_cammy_busola_phone.py`: hermetic signed HTTP/WebSocket and chat-session tests.
- Existing Python: `/Users/atescivitci/cammy/cammy-pipecat/.venv/bin/python`.
- Existing speech source: `/Users/atescivitci/cammy/_backups/vapi-migrate-20261113/releases/5f3be63aa3c480044304f89b333fee1a05d42cdd`.
- Local speech defaults: Whisper `127.0.0.1:7460/inference`; Kokoro `127.0.0.1:7450/tts`.

For an approved future isolated launch, set `BUSOLA_PHONE_PUBLIC_ORIGIN` to the existing shared HTTPS telephone hostname, then run the script with the existing Python. It binds **127.0.0.1:7465** by default. Optional settings: `BUSOLA_PHONE_PORT`, `BUSOLA_PHONE_APP_URL` (loopback only, default `http://127.0.0.1:3221`), `BUSOLA_PHONE_PREFIX` (default `/busola/phone`), and `BUSOLA_PHONE_SPEECH_ROOT`. It reads only the existing Twilio account SID and auth token from the canonical vault; do not put these values in commands, documentation, URLs, or logs.

## Required shared-line routing — not activated

1. Preserve the existing number and default Cammy inbound webhook.
2. The existing dispatcher must explicitly identify a Busola choice (for example an IVR option or a spoken Busola keyword) and return a **POST TwiML Redirect** to `https://<existing-phone-host>/busola/phone/entry`. Do not change the entire number’s webhook to Busola.
3. The shared HTTPS proxy must route **only** `/busola/phone/entry` and `/busola/phone/ws` to `127.0.0.1:7465`, preserving the externally configured URL and WebSocket upgrades. All other paths retain existing routing.
4. SMS keyword routing is owned by the existing SMS dispatcher; this voice adapter does not implement or activate SMS.

These shared callback/proxy changes remain outside this candidate’s authorization. They require integration with the existing dispatcher and the current no-shared-restart/Caddy boundary to be lifted by the parent task. No outgoing calls or callback mutations have been performed.

## Traveler scope and memory

Each call owns a new Busola session and accepted-message ledger by default. The Busola opt-in memory setting remains authoritative; telephone caller ID alone is **not** a verified traveler identity and is never used to select Cammy’s owner record. This does not claim cross-call or cross-device continuity.

A trusted server dispatcher may resolve an already authenticated Busola traveler binding and call `run_pipecat_call(..., session_cookie=trusted_cookie)` or construct `BusolaConversation(..., session_cookie=trusted_cookie)`. The cookie must come from server-side identity resolution, never Twilio caller-supplied parameters, a raw URL, spoken text, or a phone-number-only match. Invalid bindings and unexpected cookie replacement are rejected before accepted history is changed. This hook reuses the same Busola session; it does not itself implement identity verification or opt the traveler into memory.

## Recovery and limits

No automated chat retry occurs after a timeout or uncertain response. Only real Busola replies are spoken; there is no alternate Cammy AI fallback. Accepted conversation tokens and cookies stay in memory for the call and are cleared on disconnect. Tickets expire in 60 seconds, are one-use and account/call-bound. Calls are bounded to 30 minutes by default. Full itinerary requests can create long audio silence while Busola works; progress speech and barge-in acceptance require a genuine device call test. The offline tests verify protocol logic, not carrier delivery, speech recognition, audio quality, or a live end-to-end phone call.

## Validation

Run without contacting any external provider:

```bash
/Users/atescivitci/cammy/cammy-pipecat/.venv/bin/python -m unittest discover -s scripts -p test_cammy_busola_phone.py -v
```

Twilio protocol references: [Media Streams](https://www.twilio.com/docs/voice/media-streams), [webhook signatures](https://www.twilio.com/docs/usage/security), and [WebSocket messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages).
