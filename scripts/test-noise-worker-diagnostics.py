"""Offline: execute only pure diagnostic sanitizers, never import worker/providers."""
import ast
from pathlib import Path
import unittest
source = Path(__file__).resolve().parents[1] / 'workers/noise-input/agent.py'
tree = ast.parse(source.read_text())
functions = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in ('finite_disconnect_reason', 'finite_shutdown_reason')]
namespace = {}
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
    def test_sdk_hook_is_observational(self):
        text = source.read_text()
        self.assertIn("@ctx.room.on('disconnected')", text)
        self.assertIn('ctx.add_shutdown_callback(shutdown_diagnostic)', text)
        self.assertIn('timeout=max(1, expires-time.time())', text)
if __name__ == '__main__': unittest.main()
