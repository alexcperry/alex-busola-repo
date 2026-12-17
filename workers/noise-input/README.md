# Busola input-only voice isolation worker

This worker is an optional staging microphone transport. It applies LiveKit/Krisp
VIVA voice isolation before Deepgram transcription. It does not own conversation,
profile memory, model selection, voice generation or avatar rendering. Those stay
in Busola -> Headroom -> OmniRoute, ElevenLabs and Simli.

Use Python 3.11+ in a dedicated virtual environment. Install the exact packages in
requirements.txt, then run `python agent.py download-files` once if required by the
installed plugins, and `python agent.py start`. Set SANDBOX_NOISE_CONFIG_PATH to an
existing server-only dotenv with LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET.
The default credential vault supplies DEEPGRAM_API_KEY; environment overrides are
supported. Never commit credentials or copy them into browser configuration.

Busola staging must set SANDBOX_NOISE_INPUT=1 plus SANDBOX_NOISE_CONFIG_PATH. The
worker registers the named dispatch `busola-noise-input-v1`. Each microphone start
creates one private input room, publishes the existing microphone track, waits for
actual processed audio before claiming readiness, and returns ordered transcription
events. No LLM or TTS runs here. Stop/disconnect removes the room; uncertain cleanup
prevents automatic replacement. Browser audio processing remains on as well.

This is one single-host demo worker, not a load-tested production deployment.
Use a supervised service and redundant workers with appropriate capacity before
production. Physical noisy-room and mobile acceptance require actual devices.
