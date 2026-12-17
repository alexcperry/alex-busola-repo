'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSandboxVoice } from '@/hooks/useSandboxVoice';

export interface VoiceAvatarPanelProps {
  onSpeculate?:(text?:string)=>void;
  announcement?:{id:string;text:string;required?:boolean}|null;
  /**
   * Runs one orchestrator turn for spoken input and returns the sentence the
   * avatar should speak. Throwing surfaces as a voice error rather than
   * silence.
   */
  onVoiceTurn: (text: string,options?:{signal?:AbortSignal;turnId?:string;onCommittedReply?:(text:string)=>void;onConsultationReply?:(text:string)=>void}) => Promise<string>;
  /** First sentence spoken once the renderer connects. */
  greeting: string;
  /** Called when the hook cancels a turn or the session stops. */
  onVoiceStop?: () => void;
  /** Mirrors the live interim transcript to the caller. */
  onInterim?: (text: string) => void;
  /** Whether an optional research milestone may be offered without interrupting speech. */
  onEngagementReadyChange?: (ready:boolean) => void;
  /** Server session ceiling. The sandbox renderer token expires at thirty minutes. */
  sessionLimitMs?: number;
  /** Idle ceiling the hook enforces between turns. */
  idleLimitMs?: number;
}

type VoiceStatus =
  | { state: 'unchecked' }
  | { state: 'checking' }
  | { state: 'configured' }
  | { state: 'unconfigured'; missing: string[]; detail: string }
  | { state: 'unreachable'; detail: string };

type VoiceTurnResponse = { text: string; trace?: { turnId?: string }; timing?: Record<string, number> } | undefined;

function clockText(ms: number): string {
  if (ms <= 0) return '0:00';
  const total = Math.ceil(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

const PHASE_TEXT: Record<string, string> = {
  off: 'Not connected',
  connecting: 'Opening the session',
  listening: 'Listening',
  thinking: 'Working on the answer',
  speaking: 'Speaking',
};

/**
 * Spec 12 item 11. Consent is a separate, explicit click: no microphone and no
 * avatar session is opened until the traveler ticks the consent box and presses
 * start. When voice is not configured the panel says exactly what is missing
 * and offers no start control at all.
 */
export default function VoiceAvatarPanel({
  onVoiceTurn,
  onSpeculate,
  announcement,
  greeting,
  onVoiceStop,
  onInterim,
  onEngagementReadyChange,
  sessionLimitMs = 1800000,
  idleLimitMs = 1800000,
}: VoiceAvatarPanelProps) {
  const [status, setStatus] = useState<VoiceStatus>({ state: 'unchecked' });
  const [consented, setConsented] = useState(false);
  const [turnError, setTurnError] = useState('');
  const [transcript, setTranscript] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [sessionStartedAt, setSessionStartedAt] = useState<number | null>(null);
  const [lastActivityAt, setLastActivityAt] = useState<number | null>(null);

  const startedAt = useRef<number | null>(null);
  const activityAt = useRef<number | null>(null);
  const statusRequest = useRef<AbortController | null>(null);
  const turnGeneration = useRef(0);
  const greetingRef = useRef(greeting);
  greetingRef.current = greeting;
  const turnRef = useRef(onVoiceTurn);
  turnRef.current = onVoiceTurn;
  const stopRef = useRef(onVoiceStop);
  stopRef.current = onVoiceStop;

  // The hook's VoiceTurnResult type lives in a module owned by another agent,
  // so the return is left unannotated here and the hook validates the shape.
  const handleTurn = useCallback(
    async (
      text: string,
      _retry?: boolean,
      _action?: unknown,
      turnId?: string,
      options?:{signal:AbortSignal;onCommittedReply?:(answer:{text:string;trace?:{turnId?:string}})=>void;onConsultationReply?:(answer:{text:string;trace?:{turnId?:string}})=>void},
    ): Promise<VoiceTurnResponse> => {
      const generation = ++turnGeneration.current;
      setTurnError('');
      setTranscript((prior) => [...prior.slice(-19), `Traveler: ${text}`]);
      activityAt.current = Date.now();
      try {
        let early=false;
        const reply = await turnRef.current(text,{signal:options?.signal,turnId,onConsultationReply:reply=>{
          if(generation!==turnGeneration.current||early)return;
          early=true;setTranscript(prior=>[...prior.slice(-19),`Busola: ${reply}`]);
          options?.onConsultationReply?.({text:reply,trace:{turnId}});
        },onCommittedReply:reply=>{
          if(generation!==turnGeneration.current||early)return;
          early=true;setTranscript(prior=>[...prior.slice(-19),`Busola: ${reply}`]);
          options?.onCommittedReply?.({text:reply,trace:{turnId}});
        }});
        if (generation !== turnGeneration.current) return undefined;
        activityAt.current = Date.now();
        setLastActivityAt(activityAt.current);
        if(!early)setTranscript((prior) => [...prior.slice(-19), `Busola: ${reply}`]);
        activityAt.current = Date.now();
        return { text: reply, trace: { turnId }, timing: {} };
      } catch (error) {
        if (generation !== turnGeneration.current || (error instanceof Error && error.name === 'AbortError')) return undefined;
        const message = error instanceof Error ? error.message : 'The spoken turn failed.';
        setTurnError(message);
        setTranscript((prior) => [...prior.slice(-19), `Session: ${message}`]);
        return undefined;
      }
    },
    [],
  );

  const handleGreeting = useCallback(() => {
    const text = greetingRef.current;
    setTranscript((prior) => [...prior.slice(-19), `Busola: ${text}`]);
    return text;
  }, []);

  const handleStop = useCallback(() => {
    ++turnGeneration.current;
    setTurnError('');
    stopRef.current?.();
  }, []);

  const voice = useSandboxVoice(handleTurn, handleGreeting, handleStop, true,onSpeculate);
  useEffect(()=>{if(announcement)voice.announce(announcement.text,announcement.required);},[announcement,voice.announce]);

  // Readiness is checked only on an explicit click. This check does not grant
  // microphone consent or open a session; start() rechecks readiness separately.
  const checkVoiceStatus = useCallback(async () => {
    if (statusRequest.current) return;
    const controller = new AbortController();
    statusRequest.current = controller;
    setStatus({ state: 'checking' });
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/voice/status', { signal: controller.signal });
      if (statusRequest.current !== controller) return;
      if (controller.signal.aborted) throw new Error('Voice readiness check timed out.');
      if (!response.ok) {
        setStatus({
          state: 'unreachable',
          detail: `The voice status endpoint answered ${response.status}.`,
        });
        return;
      }
      const data: unknown = await response.json().catch(() => null);
      if (statusRequest.current !== controller) return;
      if (controller.signal.aborted) throw new Error('Voice readiness check timed out.');
      if (typeof data !== 'object' || data === null || !('configured' in data) ||
          typeof data.configured !== 'boolean') {
        setStatus({
          state: 'unreachable',
          detail: 'The voice readiness check returned an invalid response. Please try again.',
        });
        return;
      }
      if (data.configured) {
        setStatus({ state: 'configured' });
      } else {
        setStatus({
          state: 'unconfigured',
          missing: 'missing' in data && Array.isArray(data.missing)
            ? data.missing.filter((item): item is string => typeof item === 'string')
            : [],
          detail: 'error' in data && typeof data.error === 'string' && data.error
            ? data.error
            : 'Voice credentials are not present in this sandbox.',
        });
      }
    } catch {
      if (statusRequest.current === controller) {
        setStatus({
          state: 'unreachable',
          detail: controller.signal.aborted
            ? 'The voice readiness check timed out. Please try again.'
            : 'The voice status endpoint could not be reached from this browser.',
        });
      }
    } finally {
      clearTimeout(timeout);
      if (statusRequest.current === controller) statusRequest.current = null;
    }
  }, []);

  useEffect(() => () => {
    ++turnGeneration.current;
    const pending = statusRequest.current;
    statusRequest.current = null;
    pending?.abort();
  }, []);

  useEffect(() => {
    onInterim?.(voice.interim);
  }, [voice.interim, onInterim]);

  useEffect(()=>{
    onEngagementReadyChange?.(!voice.active||!voice.inputRecovering&&voice.phase==='listening'&&!voice.interim.trim());
  },[voice.active,voice.inputRecovering,voice.phase,voice.interim,onEngagementReadyChange]);

  useEffect(() => {
    if (voice.active && startedAt.current === null) {
      const stamp = Date.now();
      startedAt.current = stamp;
      activityAt.current = stamp;
      setSessionStartedAt(stamp);
      setLastActivityAt(stamp);
    }
    if (!voice.active) {
      startedAt.current = null;
      activityAt.current = null;
      setSessionStartedAt(null);
      setLastActivityAt(null);
    }
  }, [voice.active]);

  useEffect(() => {
    if (!voice.active) return;
    const stamp = Date.now();
    activityAt.current = stamp;
    setLastActivityAt(stamp);
  }, [voice.phase, voice.active]);

  useEffect(() => {
    if (!voice.active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [voice.active]);

  const sessionRemaining =
    sessionStartedAt === null ? sessionLimitMs : sessionLimitMs - (now - sessionStartedAt);
  const idleRemaining =
    lastActivityAt === null || voice.phase !== 'listening'
      ? idleLimitMs
      : idleLimitMs - (now - lastActivityAt);

  const canStart = status.state === 'configured' && consented && !voice.active;
  const meterSegments = 8;
  const activeSegments = Math.round(Math.min(1, voice.micLevel) * meterSegments);

  return (
    <section className="bu-card" aria-label="Voice and avatar">
      <div className="bu-card-head">
        <div>
          <p className="bu-eyebrow">Voice and avatar</p>
          <h2 className="bu-h">Speak to Busola</h2>
        </div>
        <div className="bu-badge-row">
          <span className={`bu-badge ${voice.active ? 'bu-badge-accent' : ''}`}>
            {voice.active ? <span className="bu-pulse" aria-hidden="true" /> : null}
            {PHASE_TEXT[voice.phase] || voice.phase}
          </span>
          {voice.muted ? <span className="bu-badge bu-badge-warn">Microphone muted</span> : null}
        </div>
      </div>

      {status.state === 'unchecked' ? (
        <p className="bu-note bu-note-info" role="status">
          Voice readiness has not been checked. Check availability before starting.
          This check does not open the microphone or an avatar session.
        </p>
      ) : null}

      {status.state === 'configured' && !voice.active ? (
        <p className="bu-note bu-note-info" role="status">
          Voice is configured. Review the consent below before starting a session.
        </p>
      ) : null}

      {status.state === 'checking' ? (
        <p className="bu-note bu-note-info" role="status">
          <span className="bu-pulse" aria-hidden="true" /> Checking whether voice is configured in
          this sandbox. No microphone is accessed by this check.
        </p>
      ) : null}

      {status.state === 'unconfigured' ? (
        <div className="bu-note bu-note-warn" role="status">
          <p className="bu-eyebrow">Voice not configured</p>
          <p className="bu-mt-xs">{status.detail}</p>
          {status.missing.length ? (
            <ul className="bu-bullets bu-mt-sm">
              {status.missing.map((item) => (
                <li key={item} className="bu-mono">
                  {item}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="bu-xs bu-mt-sm">
            The start control is withheld while voice is unconfigured. Typed conversation works
            normally.
          </p>
        </div>
      ) : null}

      {status.state === 'unreachable' ? (
        <div className="bu-note bu-note-danger" role="status">
          <p className="bu-eyebrow">Voice status unavailable</p>
          <p className="bu-mt-xs">{status.detail}</p>
          <p className="bu-xs bu-mt-sm">
            Voice is treated as not configured until the status endpoint answers.
          </p>
        </div>
      ) : null}

      <div className="bu-avatar-layout bu-mt-md">
        <div className="bu-avatar-frame">
          {/* The hook replaces this node's children with its own video and
              audio elements, so React keeps it empty by design. */}
          <div className="bu-avatar-stage" ref={voice.avatarRef} />
          {!voice.framesReady ? (
            <div className="bu-avatar-poster-layer">
              <img
                className="bu-avatar-poster"
                src="/busola-avatar-travel-concierge-v3.png"
                alt="Busola travel concierge"
              />
            </div>
          ) : null}
          {!voice.framesReady ? (
            <div className="bu-avatar-overlay">
              <p className="bu-avatar-idle">
                {voice.avatarUnavailable
                  ? 'Audio conversation is active. The avatar is temporarily unavailable.'
                  : voice.phase === 'connecting'
                  ? 'Opening the avatar session. The first video frame has not arrived yet.'
                  : voice.active
                    ? 'Connected. Waiting for the first video frame.'
                    : 'Meet Busola, your travel concierge. Start voice when you are ready.'}
              </p>
            </div>
          ) : null}
        </div>

        <div className="bu-stack-sm bu-mt-md">
          <section className="bu-note bu-note-stat" aria-label="Session limits">
            <p className="bu-eyebrow">Session limits</p>
            <dl className="bu-kv bu-mt-sm">
              <dt>Session ceiling</dt>
              <dd className="bu-num">{clockText(sessionLimitMs)} per session</dd>
              <dt>Estimated remaining</dt>
              <dd className="bu-num">
                {voice.active ? clockText(sessionRemaining) : 'Session is not open'}
              </dd>
              <dt>Idle ceiling</dt>
              <dd className="bu-num">{clockText(idleLimitMs)} between turns</dd>
              <dt>Idle remaining</dt>
              <dd className="bu-num">
                {voice.active && voice.phase === 'listening'
                  ? clockText(idleRemaining)
                  : 'Not counting down'}
              </dd>
            </dl>
            <p className="bu-xs bu-muted bu-mt-sm">
              Remaining time is estimated in this browser. The server token expiry is the binding
              limit and stops the session on its own.
            </p>
          </section>

          <section className="bu-note bu-note-stat" aria-label="Microphone">
            <p className="bu-eyebrow">Microphone</p>
            <p className="bu-sm bu-mt-xs">
              {voice.device || 'No input device is selected.'}
              {voice.noiseProtection==='isolated'?' · Voice isolation active':voice.noiseProtection==='browser'?' · Browser audio cleanup':''}
            </p>
            <div className="bu-meter bu-mt-sm" aria-hidden="true">
              {Array.from({ length: meterSegments }, (_, index) => (
                <span
                  key={index}
                  className={`bu-meter-seg ${index < activeSegments ? 'bu-meter-seg-on' : ''}`}
                  style={{ '--seg-h': `${6 + index * 1.6}px` } as React.CSSProperties}
                />
              ))}
            </div>
            <p className="bu-xs bu-muted bu-mt-xs">
              {voice.active
                ? `Input level ${Math.round(voice.micLevel * 100)} of 100`
                : 'No audio is captured while the session is closed.'}
            </p>
          </section>
        </div>
      </div>

      {status.state === 'configured' && !voice.active ? (
        <section className="bu-note bu-note-accent bu-mt-md">
          <p className="bu-eyebrow">Consent required</p>
          <ul className="bu-bullets bu-mt-sm">
            <li>Starting opens the microphone and streams audio for transcription.</li>
            <li>Starting opens a metered avatar renderer session.</li>
            <li>The session stops automatically at the stated limits.</li>
            <li>Stop ends capture and releases the microphone immediately.</li>
          </ul>
          <label className="bu-check bu-mt-md" htmlFor="voice-consent">
            <input
              id="voice-consent"
              type="checkbox"
              checked={consented}
              onChange={(event) => setConsented(event.target.checked)}
            />
            <span>
              I consent to microphone capture and an avatar renderer session for this sandbox demo.
            </span>
          </label>
        </section>
      ) : null}

      <div className="bu-btn-row bu-mt-md">
        {!voice.active ? (
          <button
            type="button"
            className="bu-btn"
            onClick={() => void checkVoiceStatus()}
            disabled={status.state === 'checking'}
          >
            {status.state === 'checking'
              ? 'Checking voice availability'
              : status.state === 'unchecked'
                ? 'Check voice availability'
                : status.state === 'configured'
                  ? 'Recheck voice availability'
                  : 'Retry voice availability'}
          </button>
        ) : null}
        {status.state === 'configured' ? (
          <button
            type="button"
            className="bu-btn bu-btn-primary"
            onClick={() => void voice.start()}
            disabled={!canStart}
          >
            {voice.phase === 'connecting' ? 'Opening session' : 'Start voice session'}
          </button>
        ) : null}
        <button
          type="button"
          className="bu-btn"
          onClick={() => void voice.stop()}
          disabled={!voice.active}
        >
          Stop session
        </button>
        <button
          type="button"
          className="bu-btn"
          onClick={() => voice.toggleMute()}
          disabled={!voice.active}
        >
          {voice.muted ? 'Unmute microphone' : 'Mute microphone'}
        </button>
        <button
          type="button"
          className="bu-btn"
          onClick={() => voice.cutOff()}
          disabled={!voice.active}
        >
          Stop the current reply
        </button>
      </div>

      {status.state === 'configured' && !consented && !voice.active ? (
        <p className="bu-xs bu-muted bu-mt-sm">
          Start stays disabled until consent is given.
        </p>
      ) : null}

      {voice.soundBlocked ? (
        <div className="bu-note bu-note-warn bu-mt-md">
          <p>The browser blocked audio playback, so the reply cannot be heard yet.</p>
          <button
            type="button"
            className="bu-btn bu-btn-sm bu-mt-sm"
            onClick={() => void voice.enableSound()}
          >
            Enable sound
          </button>
        </div>
      ) : null}

      <div aria-live="polite" className="bu-mt-md">
        {voice.inputRecovering ? <p role="status" className="bu-note">Your microphone is recovering. Please repeat any unfinished sentence; your saved trip is safe.</p> : null}
        {voice.error ? <p className="bu-note bu-note-danger">{voice.error}</p> : null}
        {turnError ? <p className="bu-note bu-note-danger">{turnError}</p> : null}
      </div>

      <section className="bu-mt-md" aria-label="Live transcript">
        <p className="bu-label">Live transcript</p>
        <div className="bu-transcript" role="log">
          {transcript.length ? (
            <>
              {transcript.map((line, index) => (
                <p key={`${index}-${line.slice(0, 12)}`}>{line}</p>
              ))}
              {voice.interim ? (
                <p className="bu-muted">{`Traveler, speaking: ${voice.interim}`}</p>
              ) : null}
            </>
          ) : (
            <p className="bu-muted bu-sm">
              {voice.active
                ? 'Connected. Nothing has been transcribed yet.'
                : 'No transcript yet. Start a session to speak.'}
            </p>
          )}
        </div>
      </section>
    </section>
  );
}
