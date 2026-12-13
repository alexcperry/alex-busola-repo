"""Offline: execute only pure diagnostic sanitizers, never import worker/providers."""
import ast
import asyncio
import json
import hashlib
from types import SimpleNamespace
from pathlib import Path
import unittest
import time
source = Path(__file__).resolve().parents[1] / 'workers/noise-input/agent.py'
tree = ast.parse(source.read_text())
functions = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in ('finite_disconnect_reason', 'finite_shutdown_reason', 'safe_diagnostic')]
namespace = {'json': json}
exec(compile(ast.Module(body=functions, type_ignores=[]), str(source), 'exec'), namespace)
class Diagnostics(unittest.TestCase):
    def test_known_numeric_and_unknown_are_bounded(self):
        sanitize = namespace['finite_disconnect_reason']
        for code in range(17): self.assertEqual(sanitize(code), code)
        for value in (True, False, None, -1, 17, 1.5, float('nan'), float('inf'), 'private-token', {}): self.assertIsNone(sanitize(value))
    def test_shutdown_payload_is_never_forwarded(self):
        sanitize = namespace['finite_shutdown_reason']
        self.assertEqual(sanitize('room disconnected'), 'room disconnected')
        self.assertEqual(sanitize('parent process shutdown'), 'parent process shutdown')
        for value in (None, {}, 'private-provider-payload', 'token=secret'): self.assertEqual(sanitize(value), 'unknown')
    def test_print_sink_failure_still_reaches_real_cleanup_blocks(self):
        # Extract the actual adjacent pre-delete diagnostic + await from BOTH
        # worker control-flow branches, not a reconstructed lifecycle mirror.
        entry = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == 'entrypoint')
        blocks = []
        for node in ast.walk(entry):
            for _, value in ast.iter_fields(node):
                if isinstance(value, list):
                    for index, item in enumerate(value[:-1]):
                        if (isinstance(item, ast.Expr) and isinstance(item.value, ast.Call)
                            and isinstance(item.value.func, ast.Name) and item.value.func.id == 'safe_diagnostic'
                            and isinstance(value[index+1], ast.Expr) and isinstance(value[index+1].value, ast.Await)
                            and isinstance(value[index+1].value.value, ast.Call)
                            and isinstance(value[index+1].value.value.func, ast.Attribute)
                            and value[index+1].value.value.func.attr == 'delete_room'):
                            blocks.append(value[index:index+2])
        self.assertEqual(len(blocks), 2)
        for exception in (BrokenPipeError, OSError):
            for body in blocks:
                calls = []
                async def delete_room(): calls.append('delete')
                def broken_print(*args, **kwargs): raise exception('sink failed')
                sandbox = {**namespace, 'print': broken_print, 'hashlib': hashlib,
                           'ctx': SimpleNamespace(room=SimpleNamespace(name='private-room'), delete_room=delete_room),
                           'room_hash': 'safehash', 'delete_trigger': 'unknown'}
                # Bind helper globals to injected failing sink.
                exec(compile(ast.Module(body=functions, type_ignores=[]), str(source), 'exec'), sandbox)
                fn = ast.AsyncFunctionDef(name='cleanup', args=ast.arguments(posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[]), body=body, decorator_list=[])
                module = ast.fix_missing_locations(ast.Module(body=[fn], type_ignores=[]))
                exec(compile(module, str(source), 'exec'), sandbox)
                asyncio.run(sandbox['cleanup']())
                self.assertEqual(calls, ['delete'])
    def test_bounded_lifecycle_and_sanitized_delete_diagnostics_are_retained(self):
        text = source.read_text()
        self.assertIn("@ctx.room.on('disconnected')", text)
        self.assertIn('ctx.add_shutdown_callback(shutdown_diagnostic)', text)
        self.assertIn('timeout=max(0, expires-time.time())', text)
        self.assertIn("delete_trigger = 'grant_expired'", text)
        self.assertIn("delete_trigger = 'event_queue_full'", text)
        self.assertIn("TRAVELER_REJOIN_GRACE_SECONDS = 10.0", text)
        self.assertIn("'traveler_participant_left'", text)
        self.assertIn("'initiator': 'worker_finally'", text)
        self.assertIn("hashlib.sha256(ctx.room.name.encode()).hexdigest()[:16]", text)
class FakeRoom:
    def __init__(self, participant, metadata, records):
        self.name = 'private-room'
        self.metadata = json.dumps(metadata)
        self.remote_participants = {participant.identity: participant}
        self.handlers = {}
        self.published = []
        self.local_participant = SimpleNamespace(publish_data=self.publish_data)
        self.records = records
    def on(self, event):
        def register(callback):
            self.handlers.setdefault(event, []).append(callback)
            return callback
        return register
    def emit(self, event, *args):
        for callback in self.handlers.get(event, []): callback(*args)
    async def publish_data(self, value, **kwargs):
        self.published.append(json.loads(value))

class FakeTrack:
    kind = 'audio'
    def __init__(self, sid):
        self.sid = sid
        self.frames = asyncio.Queue()
        self.close_error = False

def participant(identity='private-traveler', sid='first-sid'):
    track = FakeTrack(sid+'-audio')
    publication = SimpleNamespace(sid=track.sid, track=track)
    return SimpleNamespace(identity=identity, sid=sid, disconnect_reason=0,
                           track_publications={publication.sid: publication}), track, publication

def frame():
    return SimpleNamespace(sample_rate=16000, num_channels=1, samples_per_channel=160,
                           data=memoryview(bytes(320)))

class WorkerHarness:
    def __init__(self, expires_in=2, grace=0.03):
        self.counts = {'connect': 0, 'delete': 0, 'recognizer': 0, 'stream': 0,
                       'speech_close': 0, 'recognizer_close': 0, 'filter_close': 0,
                       'audio_open': 0, 'audio_close': 0}
        self.records = []
        self.audio_frames = []
        self.asr = asyncio.Queue()
        self.first, self.track, self.publication = participant()
        self.track.frames.put_nowait(frame())
        metadata = {'kind': 'busola-noise-input-v1', 'identity': self.first.identity,
                    'nonce': 'private-nonce', 'expiresAt': (time.time()+expires_in)*1000}
        self.room = FakeRoom(self.first, metadata, self.records)
        self.shutdown = []
        async def connect(**kwargs): self.counts['connect'] += 1
        async def delete_room(): self.counts['delete'] += 1
        self.ctx = SimpleNamespace(room=self.room, job=SimpleNamespace(metadata=json.dumps(metadata)),
                                   connect=connect, delete_room=delete_room,
                                   add_shutdown_callback=self.shutdown.append)
        owner = self
        class Filter:
            enabled = True
            def _process(self, value): return value
            def _on_credentials_updated(self, **kwargs): pass
            def _on_stream_info_updated(self, **kwargs): pass
            def _close(self): owner.counts['filter_close'] += 1
        class Audio:
            @classmethod
            def from_track(cls, *, track, noise_cancellation, **kwargs):
                owner.counts['audio_open'] += 1
                return cls(track, noise_cancellation)
            def __init__(self, track, processor): self.track, self.processor = track, processor
            def __aiter__(self): return self
            async def __anext__(self):
                value = await self.track.frames.get()
                if value is None: raise StopAsyncIteration
                if isinstance(value, Exception): raise value
                return SimpleNamespace(frame=self.processor._process(value))
            async def aclose(self):
                owner.counts['audio_close'] += 1
                if self.track.close_error: raise RuntimeError('private retired audio failure')
        class Speech:
            start_time_offset = 0.0
            def __aiter__(self): return self
            async def __anext__(self):
                value = await owner.asr.get()
                if value is None: raise StopAsyncIteration
                if isinstance(value, Exception): raise value
                return value
            def push_frame(self, value): owner.audio_frames.append(value)
            async def aclose(self): owner.counts['speech_close'] += 1
        class STT:
            def __init__(self, **kwargs): owner.counts['recognizer'] += 1
            def stream(self, *, conn_options):
                owner.counts['stream'] += 1
                assert conn_options.max_retry == 0
                return Speech()
            async def aclose(self): owner.counts['recognizer_close'] += 1
        rtc = SimpleNamespace(FrameProcessor=object, AudioStream=Audio,
                              TrackKind=SimpleNamespace(KIND_AUDIO='audio'), AudioFrame=lambda *args: frame())
        agents = SimpleNamespace(JobContext=object, AutoSubscribe=SimpleNamespace(AUDIO_ONLY='audio'),
                                 APIConnectOptions=lambda **kwargs: SimpleNamespace(**kwargs))
        events = SimpleNamespace(START_OF_SPEECH='start', INTERIM_TRANSCRIPT='interim',
                                 FINAL_TRANSCRIPT='final', END_OF_SPEECH='end')
        ns = {'asyncio': asyncio, 'hashlib': hashlib, 'json': json, 'time': time,
              'rtc': rtc, 'agents': agents, 'deepgram': SimpleNamespace(STT=STT), 'BusolaSTT': STT,
              'krisp': SimpleNamespace(voice_isolation=Filter), 'stt': SimpleNamespace(SpeechEventType=events),
              'server': SimpleNamespace(rtc_session=lambda **kwargs: lambda fn: fn),
              'AGENT_NAME': 'busola-noise-input-v025-staging', 'TOPIC': 'busola-noise-v1',
              'TRAVELER_REJOIN_GRACE_SECONDS': grace}
        names = ('true_utterance_boundary', 'StrictIsolation', 'safe_diagnostic',
                 'finite_disconnect_reason', 'finite_shutdown_reason', 'entrypoint')
        selected = [node for node in tree.body if getattr(node, 'name', None) in names]
        exec(compile(ast.Module(body=selected, type_ignores=[]), str(source), 'exec'), ns)
        ns['safe_diagnostic'] = self.records.append
        self.task = asyncio.create_task(ns['entrypoint'](self.ctx))
    async def until(self, predicate):
        for _ in range(500):
            if predicate(): return
            await asyncio.sleep(0)
        raise AssertionError('Expected worker event did not arrive')
    async def ready(self, count=1):
        await self.until(lambda: sum(item['type']=='Ready' for item in self.room.published) == count)
    def leave(self, person=None):
        person = person or self.first
        if self.room.remote_participants.get(person.identity) is person:
            self.room.remote_participants.pop(person.identity)
        self.room.emit('participant_disconnected', person)
    def rejoin(self, identity='private-traveler', sid='new-sid', audio=True):
        person, track, publication = participant(identity, sid)
        self.room.remote_participants[identity] = person
        self.room.emit('participant_connected', person)
        self.room.emit('track_subscribed', track, publication, person)
        if audio: track.frames.put_nowait(frame())
        return person, track, publication
    def result(self, text, start=0, end=0.005):
        self.asr.put_nowait(SimpleNamespace(type='final', alternatives=[SimpleNamespace(
            text=text, confidence=0.9, start_time=start, end_time=end)]))
    async def drain(self):
        for _ in range(15): await asyncio.sleep(0)
    async def close(self):
        if not self.task.done(): self.room.emit('disconnected', 5)
        await asyncio.wait_for(self.task, 0.5)

class SameRoomRecovery(unittest.IsolatedAsyncioTestCase):
    async def test_hard_rejoin_keeps_one_provider_and_fences_late_old_asr(self):
        worker = WorkerHarness()
        try:
            await worker.ready()
            worker.result('before departure')
            await worker.until(lambda: any(item['type']=='Results' for item in worker.room.published))
            worker.result('queued old final')
            worker.track.close_error = True
            worker.leave()
            worker.result('old final while absent')
            _, new_track, _ = worker.rejoin()
            await worker.ready(2)
            # First resumed frame does not establish that a later old ASR packet is new.
            worker.result('late old final after new audio', start=0, end=0.005)
            worker.result('cross-gap mixed utterance', start=0.005, end=0.015)
            worker.result('new clean utterance', start=0.01, end=0.02)
            await worker.until(lambda: any(item.get('channel', {}).get('alternatives', [{}])[0].get('transcript')=='new clean utterance' for item in worker.room.published))
            words = [item['channel']['alternatives'][0]['transcript'] for item in worker.room.published if item['type']=='Results']
            self.assertEqual(words, ['before departure', 'new clean utterance'])
            self.assertEqual(worker.counts['recognizer'], 1)
            self.assertEqual(worker.counts['stream'], 1)
            self.assertEqual(worker.counts['connect'], 1)
            self.assertEqual(len(worker.audio_frames), 2)
            self.assertEqual([item['sequence'] for item in worker.room.published], list(range(1, len(worker.room.published)+1)))
            self.assertTrue(all(item['nonce']=='private-nonce' and '_generation' not in item for item in worker.room.published))
            self.assertFalse(any(item['type']=='Error' for item in worker.room.published))
            # An old SID's late unsubscribe/disconnect cannot retire the new feed.
            worker.room.emit('track_unsubscribed', worker.track, worker.publication, worker.first)
            worker.room.emit('participant_disconnected', worker.first)
            new_track.frames.put_nowait(frame())
            await worker.until(lambda: len(worker.audio_frames)==3)
            self.assertFalse(worker.task.done())
        finally: await worker.close()
        self.assertEqual(worker.counts['delete'], 1)
        self.assertEqual(worker.counts['speech_close'], 1)
        self.assertEqual(worker.counts['recognizer_close'], 1)
        self.assertEqual(worker.counts['filter_close'], 1)
        self.assertEqual(worker.counts['audio_open'], 2)
        self.assertEqual(worker.counts['audio_close'], 2)

    async def test_permanent_absence_has_one_nonrenewing_grace_and_deletes(self):
        worker = WorkerHarness(grace=0.03)
        await worker.ready(); worker.leave()
        self.assertFalse(worker.task.done())
        await asyncio.sleep(0.02); worker.room.emit('participant_disconnected', worker.first)
        await asyncio.wait_for(worker.task, 0.025)
        self.assertEqual(worker.counts['delete'], 1)
        self.assertEqual(worker.counts['stream'], 1)
        self.assertTrue(any(row.get('trigger')=='traveler_participant_left' for row in worker.records))

    async def test_another_identity_or_trackless_rejoin_cannot_cancel_grace(self):
        for same_identity in (False, True):
            worker = WorkerHarness()
            await worker.ready(); worker.leave()
            worker.rejoin(identity='private-traveler' if same_identity else 'unrelated-traveler', audio=not same_identity)
            await asyncio.wait_for(worker.task, 0.2)
            self.assertEqual(worker.counts['delete'], 1)
            self.assertEqual(worker.counts['stream'], 1)
            self.assertEqual(sum(item['type']=='Ready' for item in worker.room.published), 1)

    async def test_explicit_stop_and_grant_expiry_never_wait_for_rejoin_or_open_a_new_stream(self):
        worker = WorkerHarness(grace=1)
        await worker.ready(); worker.leave(); worker.room.emit('disconnected', 5)
        await asyncio.wait_for(worker.task, 0.1)
        self.assertEqual(worker.counts['delete'], 1)
        expiring = WorkerHarness(expires_in=0.05, grace=1)
        await expiring.ready(); expiring.leave()
        await asyncio.wait_for(expiring.task, 0.15)
        self.assertEqual(expiring.counts['delete'], 1)
        self.assertEqual(expiring.counts['stream'], 1)
        self.assertTrue(any(row.get('trigger')=='grant_expired' for row in expiring.records))

    async def test_unknown_new_asr_timing_fails_honestly_without_replacement_provider(self):
        worker = WorkerHarness()
        try:
            await worker.ready(); worker.leave(); worker.rejoin(); await worker.ready(2)
            worker.result('unknown timestamp transcript', start=None, end=None)
            await worker.until(lambda: any(item['type']=='Error' for item in worker.room.published))
            self.assertFalse(any(item.get('channel') for item in worker.room.published))
            self.assertEqual(worker.counts['stream'], 1)
        finally: await worker.close()

    async def test_resumed_soft_endpoint_uses_current_generation_and_sourced_maximum_end_time(self):
        worker = WorkerHarness()
        alternative = lambda text, start, end: SimpleNamespace(text=text, start_time=start, end_time=end, confidence=0.9)
        endpoint = lambda alternatives: worker.asr.put_nowait(SimpleNamespace(type='end', alternatives=alternatives))
        try:
            await worker.ready(); worker.leave(); worker.rejoin(); await worker.ready(2)
            endpoint([alternative('old words', 0, 0.005), alternative('new words', 0.01, 0.02)])
            await worker.drain()
            self.assertFalse(any(item.get('speech_final') for item in worker.room.published), 'A timestamp alone cannot establish a current-generation utterance.')
            worker.result('new clean utterance', start=0.01, end=0.02)
            await worker.until(lambda: any(item['type']=='Results' for item in worker.room.published))
            endpoint([alternative('old words first', 0, 0.005), alternative('new clean utterance', 0.01, 0.02)])
            await worker.until(lambda: any(item.get('boundary')=='deepgram_soft_endpoint' for item in worker.room.published))
            soft = next(item for item in worker.room.published if item.get('boundary')=='deepgram_soft_endpoint')
            self.assertTrue(soft['speech_final'])
            self.assertEqual(soft['channel']['alternatives'][0]['transcript'], '')
            count = len(worker.room.published)
            for alternatives in ([], [alternative('old', 0, 0.005)], [alternative('', None, 0.01)], [alternative('', None, None)],
                                 [alternative('', None, float('nan'))], [alternative('', None, 'unknown')], [alternative('', None, True)]):
                endpoint(alternatives)
            await worker.drain()
            self.assertEqual(len(worker.room.published), count, 'Wholly stale or unknown-time endpoints remain held, never attributed to the new utterance.')
            endpoint([alternative('', 0, 0.02)])
            await worker.until(lambda: any(item['type']=='UtteranceEnd' for item in worker.room.published))
            self.assertEqual(worker.counts['stream'], 1)
            self.assertFalse(any(item['type']=='Error' for item in worker.room.published))
            self.assertEqual([item['sequence'] for item in worker.room.published], list(range(1, len(worker.room.published)+1)))
        finally: await worker.close()

    async def test_departure_diagnostics_are_finite_timestamped_and_hashed(self):
        worker = WorkerHarness()
        try:
            await worker.ready(); worker.first.disconnect_reason = 3; worker.leave()
            row = next(row for row in worker.records if row['event']=='busola_noise_traveler_departed')
            self.assertEqual(row['disconnectReason'], 3)
            self.assertEqual(row['currentParticipant'], True)
            self.assertIsInstance(row['timestamp'], int)
            self.assertEqual(len(row['roomHash']), 16)
            self.assertEqual(len(row['participantHash']), 16)
            self.assertNotIn('private-traveler', json.dumps(worker.records))
            self.assertNotIn('private-room', json.dumps(worker.records))
            self.assertNotIn('private-nonce', json.dumps(worker.records))
        finally: await worker.close()

if __name__ == '__main__': unittest.main()
