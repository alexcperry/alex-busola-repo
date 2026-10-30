"use client";

import { useRef, useState, useCallback } from "react";

/** Legacy hook retained only for source compatibility. The active UI uses useSandboxVoice. */
export function useDeepgram() {
  const [transcript, setTranscript] = useState("");
  const [interim, setInterim] = useState("");
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSilenceRef = useRef<((captured: string) => void) | null>(null);

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  };

  const start = useCallback(async (onSilence?: (captured: string) => void) => {
    setError(null);
    setTranscript("");
    setInterim("");
    onSilenceRef.current = onSilence || null;

    let token: string;
    try {
      const res = await fetch("/api/deepgram-token");
      const data = await res.json();
      if (!data.token) throw new Error("No token returned");
      token = data.token;
    } catch {
      setError("Could not get auth token");
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
    } catch {
      setError("Microphone access denied");
      return;
    }

    const params = new URLSearchParams({
      model: "nova-2",
      language: "en-US",
      smart_format: "true",
      interim_results: "true",
      utterance_end_ms: "1000",
      vad_events: "true",
    });

    const ws = new WebSocket(
      `wss://api.deepgram.com/v1/listen?${params}`,
      ["token", token]
    );
    wsRef.current = ws;

    ws.onopen = () => {
      setListening(true);
      const recorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (e) => {
        if (ws.readyState === WebSocket.OPEN && e.data.size > 0) {
          ws.send(e.data);
        }
      };
      recorder.start(250);
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);

      if (msg.type === "Results") {
        const text = msg.channel?.alternatives?.[0]?.transcript ?? "";
        const isFinal = msg.is_final;

        if (isFinal && text) {
          setTranscript((prev) => {
            const updated = prev ? prev + " " + text : text;
            // Reset silence timer with the latest full transcript
            clearSilenceTimer();
            silenceTimerRef.current = setTimeout(() => {
              if (onSilenceRef.current) onSilenceRef.current(updated);
            }, 2000);
            return updated;
          });
          setInterim("");
        } else if (!isFinal && text) {
          clearSilenceTimer();
          setInterim(text);
        }
      }

      if (msg.type === "UtteranceEnd") {
        clearSilenceTimer();
        setTranscript((prev) => {
          silenceTimerRef.current = setTimeout(() => {
            if (onSilenceRef.current) onSilenceRef.current(prev);
          }, 500);
          return prev;
        });
      }
    };

    ws.onerror = () => setError("WebSocket error");
    ws.onclose = () => setListening(false);
  }, []);

  const stop = useCallback(() => {
    clearSilenceTimer();
    mediaRecorderRef.current?.stop();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    wsRef.current?.close();
    setListening(false);
    setInterim("");
  }, []);

  const reset = useCallback(() => {
    setTranscript("");
    setInterim("");
    setError(null);
  }, []);

  return { transcript, interim, listening, error, start, stop, reset };
}