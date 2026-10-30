"use client";

import { useCallback, useRef } from "react";

/** Legacy hook retained only for source compatibility. The active UI uses useSandboxVoice. */
export function useSpeak() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const finishRef = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    requestRef.current?.abort();
    requestRef.current = null;
    audioRef.current?.pause();
    finishRef.current?.();
    finishRef.current = null;
    audioRef.current = null;
  }, []);

  const speak = useCallback(async (text: string) => {
    stop();
    const controller = new AbortController();
    requestRef.current = controller;

    const res = await fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    });

    if (!res.ok) {
      throw new Error('Speech could not be generated');
    }

    const blob = await res.blob();
    if (controller.signal.aborted) return;
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audioRef.current = audio;
    // Resolve only when playback ends, not when playback has merely started.
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        audio.pause();
        audio.onended = null;
        audio.onerror = null;
        URL.revokeObjectURL(url);
        if (audioRef.current === audio) {
          audioRef.current = null;
          finishRef.current = null;
        }
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => finish(new Error('Speech playback timed out')), 120000);
      finishRef.current = () => finish();
      audio.onended = () => finish();
      audio.onerror = () => finish(new Error('Speech playback failed'));
      audio.play().catch(() => finish(new Error('Browser blocked speech playback')));
    });
  }, [stop]);

  return { speak, stop };
}
