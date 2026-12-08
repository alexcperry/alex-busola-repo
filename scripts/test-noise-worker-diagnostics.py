"""Offline: execute only pure diagnostic sanitizers, never import worker/providers."""
import ast
import asyncio
import json
import hashlib
from types import SimpleNamespace
from pathlib import Path
import unittest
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
    def test_sdk_hook_is_observational(self):
        text = source.read_text()
        self.assertIn("@ctx.room.on('disconnected')", text)
        self.assertIn('ctx.add_shutdown_callback(shutdown_diagnostic)', text)
        self.assertIn('timeout=max(1, expires-time.time())', text)
        self.assertIn("delete_trigger = 'grant_expired'", text)
        self.assertIn("delete_trigger = 'event_queue_full'", text)
        self.assertIn("delete_trigger = 'traveler_participant_left'", text)
        self.assertIn("'initiator': 'worker_finally'", text)
        self.assertIn("hashlib.sha256(ctx.room.name.encode()).hexdigest()[:16]", text)
if __name__ == '__main__': unittest.main()
