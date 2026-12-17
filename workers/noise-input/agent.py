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
from livekit.plugins.deepgram import stt as deepgram_stt

AGENT_NAME = os.environ.get('SANDBOX_NOISE_AGENT', 'busola-noise-input-v1')
if AGENT_NAME not in ('busola-noise-input-v1', 'busola-noise-input-v025-staging'):
    raise ValueError('Invalid noise input agent')
TOPIC = 'busola-noise-v1'
TRAVELER_REJOIN_GRACE_SECONDS = 10.0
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


def finite_word_time(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and 0 <= value < float('inf'))


class BusolaSpeechStream(deepgram_stt.SpeechStream):
    """Worker-local adapter for pinned Deepgram 1.8.11 soft-endpoint loss.

    Forward only the actual provider UtteranceEnd, correlated to the latest
    final and current RTC generation. Never synthesize a silence deadline.
    """
    def __init__(self, *, boundary_context, **kwargs):
        self._boundary_context = boundary_context
        self._boundary_final = None
        self._boundary_sent = None
        super().__init__(**kwargs)

    def _process_stream_event(self, data):
        generation, floor, available = self._boundary_context()
        kind = data.get('type')
        if kind == 'UtteranceEnd':
            raw_end = data.get('last_word_end')
            end = self.start_time_offset + raw_end if finite_word_time(raw_end) else None
            pending = self._boundary_final
            accepted = not (not available or pending is None or pending[0] != generation
                    or end is None or end <= 0 or (floor is not None and end <= floor)
                    or abs(end - pending[1]) > 1e-6 or self._boundary_sent == pending)
            safe_diagnostic({'event': 'busola_noise_provider_utterance_end',
                             'timestamp': int(time.time()*1000),
                             'generation': generation, 'accepted': accepted})
            if not accepted:
                return
            self._boundary_sent = pending
            self._boundary_final = None
            was_speaking = self._speaking
            self._speaking = False
            self._event_ch.send_nowait(stt.SpeechEvent(
                type=stt.SpeechEventType.END_OF_SPEECH,
                alternatives=[stt.SpeechData(language=self._opts.language, text='', end_time=end)]))
            if was_speaking:
                self._on_end_of_speech()
            return
        if kind == 'SpeechStarted':
            self._boundary_final = None
        elif kind == 'Results':
            alternatives = data.get('channel', {}).get('alternatives', [])
            alternative = alternatives[0] if alternatives else {}
            if alternative.get('transcript'):
                # New unfinished speech fences an older final's boundary.
                self._boundary_final = None
                words = alternative.get('words', [])
                start = words[0].get('start') if words else None
                end = words[-1].get('end') if words else None
                if (data.get('is_final') and available and finite_word_time(start)
                        and finite_word_time(end) and end > start
                        and (floor is None or self.start_time_offset + start + 1e-6 >= floor)):
                    self._boundary_final = (generation, self.start_time_offset + end)
        super()._process_stream_event(data)


class BusolaSTT(deepgram.STT):
    """Pinned 1.8.11 stream factory; only this worker uses the adapter."""
    def __init__(self, *, boundary_context, **kwargs):
        self._boundary_context = boundary_context
        super().__init__(**kwargs)

    def stream(self, *, conn_options):
        stream = BusolaSpeechStream(
            boundary_context=self._boundary_context, stt=self, conn_options=conn_options,
            opts=self._sanitize_options(), api_key=self._api_key,
            http_session=self._ensure_session(), base_url=self._opts.endpoint_url)
        self._streams.add(stream)
        return stream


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
    done = asyncio.Event()
    delete_trigger = 'unknown'

    @ctx.room.on('disconnected')
    def room_disconnected(reason):
        nonlocal delete_trigger
        safe_diagnostic({'event': 'busola_noise_room_disconnected', 'disconnectReason': finite_disconnect_reason(reason), 'timestamp': int(time.time()*1000)})
        if not done.is_set():
            delete_trigger = 'room_disconnected'
            done.set()

    async def shutdown_diagnostic(reason):
        nonlocal delete_trigger
        safe_diagnostic({'event': 'busola_noise_job_shutdown', 'reason': finite_shutdown_reason(reason), 'timestamp': int(time.time()*1000)})
        if not done.is_set():
            delete_trigger = 'job_shutdown'
            done.set()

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

    room_hash = hashlib.sha256(ctx.room.name.encode()).hexdigest()[:16]
    traveler_hash = hashlib.sha256(identity.encode()).hexdigest()[:16]
    queue = asyncio.Queue(maxsize=100)
    tasks = set()
    sequence = 0
    generation = 0
    participant_sid = None
    active_track = None
    feed_task = None
    retired_feed = None
    grace_task = None
    grace_deadline = None
    participant_present = asyncio.Event()
    input_available = asyncio.Event()
    recognizer = speech = processor = None
    pushed_seconds = 0.0
    recognition_floor = None
    recognized_generation = None
    recognition_failed = False

    def track_task(task):
        tasks.add(task)
        def finished(task):
            tasks.discard(task)
            if not task.cancelled():
                task.exception()  # Retired cleanup faults cannot escape into a new feed.
        task.add_done_callback(finished)
        return task

    def emit(kind, **fields):
        nonlocal delete_trigger
        if done.is_set():
            return
        try:
            queue.put_nowait({'type': kind, **fields, '_generation': generation})
        except asyncio.QueueFull:
            delete_trigger = 'event_queue_full'
            done.set()

    async def publish():
        nonlocal sequence, delete_trigger
        try:
            while not done.is_set():
                item = await queue.get()
                await participant_present.wait()
                if item['type'] != 'Error':
                    await input_available.wait()
                if done.is_set() or item.pop('_generation') != generation:
                    continue
                # A sequence is allocated only at the one actual send point.
                # No reset or replay can hide an uncertain in-flight packet.
                sequence += 1
                await ctx.room.local_participant.publish_data(
                    json.dumps({**item, 'nonce': nonce, 'sequence': sequence}).encode(),
                    reliable=True, topic=TOPIC, destination_identities=[identity])
        except asyncio.CancelledError:
            raise
        except Exception:
            delete_trigger = 'event_publish_failed'
            done.set()

    async def expire_gap(deadline):
        nonlocal delete_trigger
        await asyncio.sleep(max(0, deadline-asyncio.get_running_loop().time()))
        if not done.is_set() and grace_deadline == deadline:
            delete_trigger = 'grant_expired' if time.time() >= expires else 'traveler_participant_left'
            done.set()

    def begin_gap():
        nonlocal generation, active_track, feed_task, retired_feed, grace_task, grace_deadline, recognition_floor, recognized_generation, delete_trigger
        if done.is_set():
            return
        input_available.clear()
        if active_track is not None:
            generation += 1
            active_track = None
            retired_feed, feed_task = feed_task, None
            if retired_feed and retired_feed is not asyncio.current_task():
                retired_feed.cancel()
        # Deepgram word timestamps use the same stream offset. Its provider
        # clock counts fed samples, not the wall-clock pause between tracks.
        recognition_floor = pushed_seconds + (getattr(speech, 'start_time_offset', 0.0) if speech else 0.0)
        recognized_generation = None
        if grace_deadline is None:
            remaining = expires-time.time()
            if remaining <= 0:
                delete_trigger = 'grant_expired'
                done.set()
                return
            grace_deadline = asyncio.get_running_loop().time()+min(TRAVELER_REJOIN_GRACE_SECONDS, remaining)
            grace_task = track_task(asyncio.create_task(expire_gap(grace_deadline)))

    def mark_audio_available(current):
        nonlocal grace_task, grace_deadline, delete_trigger
        if done.is_set() or current != generation:
            return False
        if time.time() >= expires or grace_deadline is not None and asyncio.get_running_loop().time() >= grace_deadline:
            delete_trigger = 'grant_expired' if time.time() >= expires else 'traveler_participant_left'
            done.set()
            return False
        recovering = grace_deadline is not None
        if grace_task:
            grace_task.cancel()
        grace_task = grace_deadline = None
        input_available.set()
        emit('Ready', noiseIsolation='Krisp VIVA')
        if recovering:
            safe_diagnostic({'event': 'busola_noise_traveler_rejoined', 'timestamp': int(time.time()*1000), 'roomHash': room_hash, 'participantHash': traveler_hash, 'generation': generation})
        return True

    async def recognize():
        nonlocal recognized_generation, recognition_failed
        try:
            async for event in speech:
                if done.is_set() or not input_available.is_set():
                    continue
                alternative = event.alternatives[0] if event.alternatives else None
                if recognition_floor is not None:
                    # Results arriving after new audio may still describe the
                    # old/cross-gap utterance. Never relabel it as a new turn.
                    if event.type == stt.SpeechEventType.END_OF_SPEECH:
                        # Soft endpoints may carry several final alternatives,
                        # beginning with words from before the RTC gap. Their
                        # text is never forwarded: use the sourced last word
                        # boundary only after recognizing this generation.
                        ends = [value for item in event.alternatives or []
                                if isinstance((value := getattr(item, 'end_time', None)), (int, float))
                                and not isinstance(value, bool) and 0 < value < float('inf')]
                        if recognized_generation != generation or not ends or max(ends) <= recognition_floor:
                            continue
                    elif event.type == stt.SpeechEventType.START_OF_SPEECH:
                        if recognized_generation != generation:
                            continue
                    elif alternative and alternative.text:
                        start, end = getattr(alternative, 'start_time', None), getattr(alternative, 'end_time', None)
                        if not all(isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value < float('inf') for value in (start, end)) or end <= start:
                            recognition_failed = True
                            emit('Error', code='speech_input_unavailable')
                            return
                        if start+1e-6 < recognition_floor:
                            continue
                        recognized_generation = generation
                    elif recognized_generation != generation or not alternative or getattr(alternative, 'end_time', 0) < recognition_floor:
                        continue
                if event.type == stt.SpeechEventType.START_OF_SPEECH:
                    emit('SpeechStarted')
                elif event.type in (stt.SpeechEventType.INTERIM_TRANSCRIPT, stt.SpeechEventType.FINAL_TRANSCRIPT):
                    if alternative:
                        emit('Results', is_final=event.type == stt.SpeechEventType.FINAL_TRANSCRIPT,
                             speech_final=False, channel={'alternatives': [{'transcript': alternative.text,
                                                                          'confidence': alternative.confidence}]})
                elif event.type == stt.SpeechEventType.END_OF_SPEECH:
                    if true_utterance_boundary(event):
                        emit('UtteranceEnd', boundary='deepgram_utterance_end')
                    else:
                        emit('Results', is_final=True, speech_final=True, boundary='deepgram_soft_endpoint', channel={'alternatives': [{'transcript': '', 'confidence': 1.0}]})
            if not done.is_set():
                recognition_failed = True
                emit('Error', code='speech_input_unavailable')
        except asyncio.CancelledError:
            raise
        except Exception:
            recognition_failed = True
            emit('Error', code='speech_input_unavailable')

    async def feed_track(track, current, previous):
        nonlocal processor, recognizer, speech, pushed_seconds
        if previous:
            await asyncio.gather(previous, return_exceptions=True)
        if done.is_set() or current != generation:
            return
        if speech is None:
            # One provider connection for this job, also across RTC hard rejoins.
            recognizer = BusolaSTT(boundary_context=lambda: (generation, recognition_floor, input_available.is_set()), model='nova-3', language='en-US', sample_rate=16000,
                                     smart_format=True, endpointing_ms=350, utterance_end_ms=1000,
                                     vad_events=True, interim_results=True)
            speech = recognizer.stream(conn_options=agents.APIConnectOptions(max_retry=0))
            processor = StrictIsolation(lambda: None)
            track_task(asyncio.create_task(recognize()))
        audio = rtc.AudioStream.from_track(track=track, sample_rate=16000, num_channels=1, noise_cancellation=processor)
        first = True
        try:
            async for event in audio:
                if done.is_set() or current != generation or recognition_failed:
                    return
                if processor.failure:
                    emit('Error', code='voice_isolation_unavailable')
                    return
                if first:
                    if not mark_audio_available(current):
                        return
                    first = False
                speech.push_frame(event.frame)
                pushed_seconds += event.frame.samples_per_channel/event.frame.sample_rate
            if current == generation:
                begin_gap()
        except asyncio.CancelledError:
            raise
        except Exception:
            # A retired RTC reader must not emit an Error into a new generation.
            if current == generation and not done.is_set():
                begin_gap()
        finally:
            await audio.aclose()

    def adopt(participant):
        nonlocal participant_sid
        if done.is_set() or participant.identity != identity:
            return False
        current = ctx.room.remote_participants.get(identity)
        if current is not None and current.sid != participant.sid:
            return False
        if participant_sid is not None and participant_sid != participant.sid:
            begin_gap()
        participant_sid = participant.sid
        participant_present.set()
        return True

    def subscribe(track, publication, participant):
        nonlocal active_track, feed_task, generation
        if track.kind != rtc.TrackKind.KIND_AUDIO or not adopt(participant) or active_track is not None:
            return
        generation += 1
        active_track = publication.sid
        feed_task = track_task(asyncio.create_task(feed_track(track, generation, retired_feed)))

    @ctx.room.on('track_subscribed')
    def track_subscribed(track, publication, participant):
        subscribe(track, publication, participant)

    @ctx.room.on('participant_connected')
    def participant_connected(participant):
        if adopt(participant):
            for publication in participant.track_publications.values():
                if publication.track:
                    subscribe(publication.track, publication, participant)

    @ctx.room.on('track_unsubscribed')
    def track_unsubscribed(track, publication, participant):
        if participant.identity == identity and participant.sid == participant_sid and publication.sid == active_track:
            begin_gap()

    @ctx.room.on('participant_disconnected')
    def participant_disconnected(participant):
        if participant.identity != identity:
            return
        current = participant.sid == participant_sid
        safe_diagnostic({'event': 'busola_noise_traveler_departed', 'timestamp': int(time.time()*1000), 'roomHash': room_hash, 'participantHash': traveler_hash, 'currentParticipant': current, 'disconnectReason': finite_disconnect_reason(getattr(participant, 'disconnect_reason', None))})
        if current:
            participant_present.clear()
            begin_gap()

    for participant in ctx.room.remote_participants.values():
        if not adopt(participant):
            continue
        for publication in participant.track_publications.values():
            if publication.track:
                subscribe(publication.track, publication, participant)
    publisher = asyncio.create_task(publish())
    try:
        await asyncio.wait_for(done.wait(), timeout=max(0, expires-time.time()))
    except asyncio.TimeoutError:
        delete_trigger = 'grant_expired'
    finally:
        done.set()
        pending = list(tasks) + [publisher]
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        await asyncio.gather(*(item.aclose() for item in (speech, recognizer) if item is not None), return_exceptions=True)
        if processor is not None:
            try:
                processor._close()
            except Exception:
                pass
        safe_diagnostic({'event': 'busola_noise_delete_attempt', 'initiator': 'worker_finally', 'trigger': delete_trigger, 'roomHash': room_hash})
        await ctx.delete_room()


if __name__ == '__main__':
    load_config()
    cli.run_app(server)
