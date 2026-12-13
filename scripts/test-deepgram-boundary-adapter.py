"""Replay the installed pinned SDK parser, without connections, audio or credentials."""
import ast
from pathlib import Path
from types import SimpleNamespace
import unittest
import time
from importlib.metadata import version
from livekit.agents import stt
from livekit.plugins.deepgram import stt as deepgram_stt
from livekit.plugins import deepgram

source = Path(__file__).resolve().parents[1] / 'workers/noise-input/agent.py'
tree = ast.parse(source.read_text())
names = {'finite_word_time', 'BusolaSpeechStream', 'BusolaSTT', 'true_utterance_boundary'}
ns = {'deepgram_stt': deepgram_stt, 'deepgram': deepgram, 'stt': stt, 'time': time, 'safe_diagnostic': lambda _: None}
exec(compile(ast.Module(body=[n for n in tree.body if getattr(n, 'name', None) in names], type_ignores=[]), str(source), 'exec'), ns)
Adapter = ns['BusolaSpeechStream']

class Replay(unittest.TestCase):
    def stream(self, offset=0):
        context = [1, None, True]
        stream = Adapter.__new__(Adapter)
        stream._boundary_context = lambda: tuple(context)
        stream._boundary_final = stream._boundary_sent = None
        stream._opts = SimpleNamespace(language='en-US', punctuate=True, smart_format=True)
        stream._input_ch = SimpleNamespace(start_time_offset=offset)
        events = []
        stream._event_ch = SimpleNamespace(send_nowait=events.append)
        stream._speaking = False
        stream._final_alternatives = []
        stream._pending_keyterm = None
        return stream, context, events
    def result(self, stream, start=0, end=1, final=True, soft=True, text='trip'):
        stream._process_stream_event({'type':'Results', 'metadata':{'request_id':'test'},
            'is_final':final, 'speech_final':soft, 'channel':{'alternatives':[{
                'transcript':text, 'confidence':1, 'words':[{'word':text, 'start':start, 'end':end}]}]}})
    def boundary(self, stream, end):
        stream._process_stream_event({'type':'UtteranceEnd', 'last_word_end':end})
    def actual(self, events):
        return [e for e in events if ns['true_utterance_boundary'](e)]
    def test_adapter_matches_pinned_sdk_and_worker_local_factory(self):
        self.assertEqual(version('livekit-plugins-deepgram'), '1.8.11')
        factory = ns['BusolaSTT'].__new__(ns['BusolaSTT'])
        factory._boundary_context = lambda: (1, None, True)
        factory._sanitize_options = lambda: 'options'
        factory._api_key = 'offline-not-a-credential'
        factory._ensure_session = lambda: 'offline-session'
        factory._opts = SimpleNamespace(endpoint_url='offline-url')
        factory._streams = set()
        captured = {}
        marker = object()
        original = ns['BusolaSpeechStream']
        def construct(**kwargs):
            captured.update(kwargs)
            return marker
        ns['BusolaSpeechStream'] = construct
        try:
            self.assertIs(factory.stream(conn_options='offline-connect'), marker)
        finally:
            ns['BusolaSpeechStream'] = original
        self.assertEqual(factory._streams, {marker})
        self.assertEqual(captured['opts'], 'options')
        self.assertEqual(captured['conn_options'], 'offline-connect')
        self.assertIs(captured['boundary_context'], factory._boundary_context)
    def test_real_boundary_survives_sdk_soft_endpoint_and_deduplicates(self):
        stream, _, events = self.stream()
        self.result(stream)
        self.assertFalse(stream._speaking) # actual SDK swallowed the later event before adapter
        self.assertEqual(len(self.actual(events)), 0)
        self.boundary(stream, 1)
        self.boundary(stream, 1)
        self.assertEqual(len(self.actual(events)), 1)
    def test_late_boundary_cannot_flush_new_interim_or_speech_start(self):
        for kind in ('interim', 'start'):
            stream, _, events = self.stream()
            self.result(stream)
            if kind == 'interim': self.result(stream, start=1.1, end=2, final=False, soft=False)
            else: stream._process_stream_event({'type':'SpeechStarted'})
            self.boundary(stream, 1)
            self.assertEqual(len(self.actual(events)), 0)
            self.result(stream, start=1.1, end=2)
            self.boundary(stream, 1)
            self.assertEqual(len(self.actual(events)), 0)
            self.boundary(stream, 2)
            self.assertEqual(len(self.actual(events)), 1)
    def test_rejoin_floor_generation_and_stream_offset(self):
        stream, ctx, events = self.stream(offset=10)
        self.result(stream)
        ctx[:] = [2, 11.5, False]
        self.boundary(stream, 1)
        ctx[2] = True
        self.boundary(stream, 1)
        self.result(stream, start=0, end=2) # crosses RTC gap
        self.boundary(stream, 2)
        self.assertEqual(len(self.actual(events)), 0)
        self.result(stream, start=1.5, end=2)
        self.boundary(stream, 2)
        self.assertEqual(self.actual(events)[0].alternatives[0].end_time, 12)
    def test_invalid_or_mismatched_boundary_is_never_hardened(self):
        for end in (None, True, -1, 0, float('inf'), float('nan'), '1', 0.9, 1.1):
            stream, _, events = self.stream()
            self.result(stream)
            self.boundary(stream, end)
            self.assertEqual(len(self.actual(events)), 0)
    def test_no_soft_endpoint_path_has_one_real_boundary(self):
        stream, _, events = self.stream()
        self.result(stream, soft=False)
        self.boundary(stream, 1)
        self.assertEqual(len(self.actual(events)), 1)
        self.assertFalse(stream._speaking)

if __name__ == '__main__': unittest.main()
