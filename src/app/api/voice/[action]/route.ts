import { createVoiceService } from '@/lib/busola-voice-service.mjs';
import { readVoiceSecrets } from '@/lib/sandbox-voice-secrets.mjs';
import {readNoiseConfig} from '@/lib/noise-input-broker.mjs';
import { speakableReply } from '@/lib/spoken-text';

/**
 * Voice and avatar session broker. Provider keys are read from the canonical
 * vault on the server and are never sent to the browser: Deepgram is reached
 * with a short-lived grant, Simli with a compose token, and ElevenLabs audio
 * is streamed through this process.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const state = globalThis as typeof globalThis & { busolaSandboxVoice?: ReturnType<typeof createVoiceService> };

function handle(request: Request, context: { params: { action: string } }) {
  state.busolaSandboxVoice ??= createVoiceService({
    env: process.env,
    secrets: readVoiceSecrets,
    noiseConfig:readNoiseConfig,
    normalizeSpeech: speakableReply,
  });
  return state.busolaSandboxVoice(request, context.params.action);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
