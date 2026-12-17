import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Deliberate allowlist: never discover HTTP/provider tests with a filename glob.
export const OFFLINE_TEST_FILES = Object.freeze([
  'scripts/test-harness.mjs',
  'scripts/test-runtime-config.mjs',
  'scripts/test-llm-gateway.mjs',
  'scripts/test-speculative-route.mjs',
  'scripts/test-travel-calendar.mjs',
  'scripts/test-browserbase-page.mjs',
  'scripts/test-busola-brain-memory.mjs',
  'scripts/test-trusted-assistant-persona.mjs',
  'scripts/test-busola-profile-memory.mjs',
  'scripts/test-shared-traveler-profile.mjs',
  'scripts/test-cammy-demo-channels.mjs',
  'scripts/test-cammy-channels-route.mjs',
  'scripts/test-chat-route.mjs',
  'scripts/test-chat-stream.mjs',
  'scripts/test-conversation-followups.mjs',
  'scripts/test-conversation-context.mjs',
  'scripts/test-conversation-token.cjs',
  'scripts/test-demo-flow.mjs',
  'scripts/test-firecrawl-search.mjs',
  'scripts/test-live-hotel-discovery.mjs',
  'scripts/test-price-display.mjs',
  'scripts/test-real-travel-routing.mjs',
  'scripts/test-web-travel-search.mjs',
  'scripts/test-public-voice-preview.mjs',
  'scripts/test-sandbox-build-contract.mjs',
  'scripts/test-sandbox-lifecycle.mjs',
  'scripts/test-speech.mjs',
  'scripts/test-voice-service.mjs',
  'scripts/test-stop-cancellation.cjs',
  'scripts/test-voice-lifecycle.cjs',
  'scripts/test-browser-pcm-playback.mjs',
  'scripts/test-voice-turn-journal.cjs',
  'scripts/test-voice-decision-envelope.mjs',
  'scripts/test-voice-accepted-stream.cjs',
  'scripts/test-voice-continuation-ui.cjs',
  'scripts/test-voice-chat-route.cjs',
  'scripts/test-test-isolation.mjs',
  'scripts/test-travel-adviser.mjs',
  'scripts/test-traveler-foundation.mjs',
  'scripts/test-supply-qualification.mjs',
  'scripts/test-durable-conversation-context.mjs',
  'scripts/test-concierge-guidance.mjs',
  'scripts/test-trip-conversation-scope.mjs',
  'scripts/test-trip-conversation-ui.cjs',
  'scripts/test-trip-planner-intake.mjs',
  'scripts/test-trip-planner-plan.mjs',
  'scripts/test-trip-planner-sources.mjs',
  'scripts/test-public-source-work-limit.mjs',
  'scripts/test-public-structured-cards.mjs',
  'scripts/test-trip-planner-extract.mjs',
  'scripts/test-travel-ai-agent.mjs',
  'scripts/test-ai-plan-selection.mjs',
  'scripts/test-ai-planner-session.mjs',
  'scripts/test-concurrent-research.mjs',
  'scripts/test-client-profile-repository.mjs',
  'scripts/test-noise-boundary-normalization.mjs',
  'scripts/test-noise-input-client.cjs',
  'scripts/test-noise-input-broker.mjs',
  'scripts/test-team-research-route.mjs',
  'scripts/test-team-advisor.mjs',
  'scripts/test-travel-specialist-team.mjs',
  'scripts/test-voice-engagement-ready.cjs',
  'scripts/test-travel-team-panel.cjs',
  'scripts/test-travel-team-ui.cjs',
  'scripts/test-trip-details-panel.cjs',
  'scripts/test-memory-center.cjs',
  'scripts/test-destination-context.cjs',
]);

export function offlineInvocation(env = process.env) {
  return {
    args: ['--import', path.join(root, 'scripts/offline-test-guard.mjs'),
      '--test', '--test-concurrency=1', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
      ...OFFLINE_TEST_FILES],
    options: {
      cwd: root, stdio: 'inherit', timeout: 300000,
      // No inherited NODE_OPTIONS, credentials, live opt-in, alternate baseline,
      // jsdom path or snapshot-write switch may change what this gate exercises.
      env: { PATH: env.PATH, HOME: env.HOME, TMPDIR: env.TMPDIR,
        NODE_ENV: 'test', TZ: 'UTC', NEXT_TELEMETRY_DISABLED: '1' },
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { args, options } = offlineInvocation();
  const result = spawnSync(process.execPath, args, options);
  if (result.error) console.error(`Offline test runner failed: ${result.error.message}`);
  process.exitCode = result.status ?? 1;
}
