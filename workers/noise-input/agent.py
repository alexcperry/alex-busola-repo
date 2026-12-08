"""Input-only worker: microphone -> Krisp VIVA -> Deepgram -> browser transcript events.

No LLM, traveler profile, app session cookie, itinerary, TTS or avatar runs here.
"""
import asyncio
import hashlib
import json
import os
import re
import time
from pathlib import Path

from livekit import agents, rtc
from livekit.agents import AgentServer, cli, stt
from livekit.plugins import deepgram, krisp

AGENT_NAME = os.environ.get('SANDBOX_NOISE_AGENT', 'busola-noise-input-v1')
if AGENT_NAME not in ('busola-noise-input-v1', 'busola-noise-input-v025-staging'):
    raise ValueError('Invalid noise input agent')
TOPIC = 'busola-noise-v1'
server = AgentServer(port=0 if AGENT_NAME == 'busola-noise-input-v025-staging' else 8081)


def true_utterance_boundary(event):
    """Recognize the installed Deepgram plugin's explicit UtteranceEnd carrier.

    Short speech_final endpoints carry prior nonempty transcript alternatives
    (or none). Only UtteranceEnd creates one empty alternative with a positive
    last-word end timestamp. Unknown SDK shapes stay soft endpoints.
    """
    alternatives = getattr(event, 'alternatives', None)
    if not isinstance(alternatives, (list, tuple)) or len(alternatives) != 1:
        return False
    alternative = alternatives[0]
    end = getattr(alternative, 'end_time', None)
    return (getattr(alternative, 'text', None) == '' and
            isinstance(end, (int, float)) and not isinstance(end, bool) and
            0 < end < float('inf'))


def load_config():
    paths = [os.environ.get('SANDBOX_NOISE_CONFIG_PATH'), os.environ.get('CAMMY_SECRET_VAULT_PATH')]
    if not paths[1]:
        paths[1] = '/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env'
    allowed = {'LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'DEEPGRAM_API_KEY'}
    for path in paths:
        if not path:
            continue
        for line in Path(path).read_text().splitlines():
            match = re.match(r'^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$', line)
            if match and match[1] in allowed:
                os.environ.setdefault(match[1], match[2].strip('"\''))


class StrictIsolation(rtc.FrameProcessor):
    """Never let the SDK's fail-open filter behavior forward unprocessed frames."""
    def __init__(self, ready):
        self.delegate = krisp.voice_isolation()
        self.failure = False
        self.processed = False
        self.ready = ready

    @property
    def enabled(self):
        return True

    @enabled.setter
    def enabled(self, value):
        if not value:
            self.failure = True

    def _on_credentials_updated(self, **kwargs):
        try:
            self.delegate._on_credentials_updated(**kwargs)
        except Exception:
            self.failure = True

    def _on_stream_info_updated(self, **kwargs):
        try:
            self.delegate._on_stream_info_updated(**kwargs)
        except Exception:
            self.failure = True

    def _process(self, frame):
        try:
            if self.failure or not self.delegate.enabled:
                raise RuntimeError('Voice isolation unavailable')
            result = self.delegate._process(frame)
            if not self.processed:
                self.processed = True
                self.ready()
            return result
        except Exception:
            self.failure = True
            return rtc.AudioFrame(bytes(len(frame.data)), frame.sample_rate, frame.num_channels, frame.samples_per_channel)

    def _close(self):
        self.delegate._close()


def safe_diagnostic(record):
    # Diagnostics must never become a lifecycle dependency (closed stdout, etc.).
    try:
        print(json.dumps(record), flush=True)
    except Exception:
        pass


def finite_disconnect_reason(value):
    # Installed protocol numeric values only; never serialize provider payloads.
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 16 else None


def finite_shutdown_reason(value):
    return value if value in ('room disconnected', 'parent process shutdown', 'user requested', 'job crashed', 'simulation completed') else 'unknown'


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: agents.JobContext):
    @ctx.room.on('disconnected')
    def room_disconnected(reason):
        safe_diagnostic({'event': 'busola_noise_room_disconnected', 'disconnectReason': finite_disconnect_reason(reason)})

    async def shutdown_diagnostic(reason):
        safe_diagnostic({'event': 'busola_noise_job_shutdown', 'reason': finite_shutdown_reason(reason)})

    ctx.add_shutdown_callback(shutdown_diagnostic)
    await ctx.connect(auto_subscribe=agents.AutoSubscribe.AUDIO_ONLY)
    try:
        metadata = json.loads(ctx.job.metadata or ctx.room.metadata)
        if metadata.get('kind') != 'busola-noise-input-v1':
            raise ValueError('Wrong room kind')
        identity, nonce, expires = metadata['identity'], metadata['nonce'], metadata['expiresAt'] / 1000
        if not isinstance(identity, str) or not isinstance(nonce, str) or not 0 < expires-time.time() <= 1860:
            raise ValueError('Invalid input session')
    except Exception as error:
        safe_diagnostic({'event':'busola_noise_metadata_rejected','reason':type(error).__name__,'roomMetadataLength':len(ctx.room.metadata or '')})
        safe_diagnostic({'event': 'busola_noise_delete_attempt', 'initiator': 'worker_metadata_rejected', 'roomHash': hashlib.sha256(ctx.room.name.encode()).hexdigest()[:16]})
        await ctx.delete_room()
        return

    delete_trigger = 'unknown'
    room_hash = hashlib.sha256(ctx.room.name.encode()).hexdigest()[:16]
    queue = asyncio.Queue(maxsize=100)
    tasks = set()
    claimed = False
    done = asyncio.Event()
    sequence = 0

    def emit(kind, **fields):
        nonlocal delete_trigger
        if done.is_set():
            return
        try:
            queue.put_nowait({'type': kind, **fields})
        except asyncio.QueueFull:
            delete_trigger = 'event_queue_full'
            done.set()

    async def publish():
        nonlocal sequence
        while not done.is_set():
            item = await queue.get()
            sequence += 1
            await ctx.room.local_participant.publish_data(
                json.dumps({**item, 'nonce': nonce, 'sequence': sequence}).encode(),
                reliable=True, topic=TOPIC, destination_identities=[identity])

    async def handle_track(track):
        processor = StrictIsolation(lambda: emit('Ready', noiseIsolation='Krisp VIVA'))
        audio = rtc.AudioStream.from_track(track=track, sample_rate=16000, num_channels=1, noise_cancellation=processor)
        recognizer = deepgram.STT(model='nova-3', language='en-US', sample_rate=16000,
                                 smart_format=True, endpointing_ms=350, utterance_end_ms=1000,
                                 vad_events=True, interim_results=True)
        speech = recognizer.stream(conn_options=agents.APIConnectOptions(max_retry=0))

        async def feed():
            async for event in audio:
                if processor.failure:
                    emit('Error', code='voice_isolation_unavailable')
                    return
                speech.push_frame(event.frame)

        async def recognize():
            async for event in speech:
                if event.type == stt.SpeechEventType.START_OF_SPEECH:
                    emit('SpeechStarted')
                elif event.type in (stt.SpeechEventType.INTERIM_TRANSCRIPT, stt.SpeechEventType.FINAL_TRANSCRIPT):
                    alternative = event.alternatives[0] if event.alternatives else None
                    if alternative:
                        emit('Results', is_final=event.type == stt.SpeechEventType.FINAL_TRANSCRIPT,
                             speech_final=False, channel={'alternatives': [{'transcript': alternative.text,
                                                                          'confidence': alternative.confidence}]})
                elif event.type == stt.SpeechEventType.END_OF_SPEECH:
                    if true_utterance_boundary(event):
                        emit('UtteranceEnd', boundary='deepgram_utterance_end')
                    else:
                        # Short endpoint pauses still use browser coalescing.
                        emit('Results', is_final=True, speech_final=True, boundary='deepgram_soft_endpoint', channel={'alternatives': [{'transcript': '', 'confidence': 1.0}]})
        running = [asyncio.create_task(feed()), asyncio.create_task(recognize())]
        try:
            await asyncio.gather(*running)
        except asyncio.CancelledError:
            raise
        except Exception:
            emit('Error', code='speech_input_unavailable')
        finally:
            for task in running:
                task.cancel()
            await asyncio.gather(*running, return_exceptions=True)
            await speech.aclose()
            await audio.aclose()
            await recognizer.aclose()

    def subscribe(track, publication, participant):
        nonlocal claimed
        if claimed or participant.identity != identity or track.kind != rtc.TrackKind.KIND_AUDIO:
            return
        claimed = True
        task = asyncio.create_task(handle_track(track))
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    @ctx.room.on('track_subscribed')
    def track_subscribed(track, publication, participant):
        subscribe(track, publication, participant)

    @ctx.room.on('participant_disconnected')
    def participant_disconnected(participant):
        nonlocal delete_trigger
        if participant.identity == identity:
            delete_trigger = 'traveler_participant_left'
            done.set()

    for participant in ctx.room.remote_participants.values():
        for publication in participant.track_publications.values():
            if publication.track:
                subscribe(publication.track, publication, participant)
    publisher = asyncio.create_task(publish())
    try:
        await asyncio.wait_for(done.wait(), timeout=max(1, expires-time.time()))
    except asyncio.TimeoutError:
        delete_trigger = 'grant_expired'
    finally:
        done.set()
        for task in list(tasks) + [publisher]:
            task.cancel()
        await asyncio.gather(*tasks, publisher, return_exceptions=True)
        safe_diagnostic({'event': 'busola_noise_delete_attempt', 'initiator': 'worker_finally', 'trigger': delete_trigger, 'roomHash': room_hash})
        await ctx.delete_room()


if __name__ == '__main__':
    load_config()
    cli.run_app(server)
