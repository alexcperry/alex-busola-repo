'use client';

import { useEffect, useRef } from 'react';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ConversationPanelProps {
  messages: ChatMessage[];
  input: string;
  onInputChange: (value: string) => void;
  onSubmit: () => void;
  loading: boolean;
  error: string | null;
  /** Questions the orchestrator needs answered before it can search well. */
  clarifyingQuestions: string[];
  /** Starter prompts, shown only while the thread is empty. */
  suggestions: string[];
  onUseSuggestion: (text: string) => void;
  canResumeItinerary?: boolean;
  onRetry?: () => void;
  onClear?: () => void;
  /** Short, human status line such as "Hotel agent searching". */
  statusLine?: string | null;
  /** Mirrors the voice transcript into the thread view while speaking. */
  voiceInterim?: string | null;
}

/**
 * Spec 14.1. Conversation is the primary interface. The composer stays usable
 * while a search runs, the status line names the work in progress, and any
 * failure is stated as text with a retry control rather than a silent spinner.
 */
export default function ConversationPanel({
  messages,
  input,
  onInputChange,
  onSubmit,
  loading,
  error,
  clarifyingQuestions,
  suggestions,
  onUseSuggestion,
  onRetry,
  canResumeItinerary,
  onClear,
  statusLine = null,
  voiceInterim = null,
}: ConversationPanelProps) {
  const threadRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const useSuggestion = (text: string) => {
    onUseSuggestion(text);
    composerRef.current?.focus();
  };

  useEffect(() => {
    const node = threadRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages.length, statusLine, voiceInterim]);

  const canSend = Boolean(input.trim()) && !loading;

  return (
    <section className="bu-card" aria-label="Trip conversation">
      <div className="bu-card-head">
        <h2 className="bu-h">Describe the trip</h2>
        <div className="bu-badge-row">
          <span className="bu-badge">{messages.length} turns</span>
          {onClear ? (
            <button
              type="button"
              className="bu-btn bu-btn-quiet bu-btn-sm"
              onClick={onClear}
              disabled={loading || !messages.length}
            >
              Clear thread
            </button>
          ) : null}
        </div>
      </div>

      {messages.length === 0 ? (
        <div className="bu-stack-sm">
          <p className="bu-empty">
            Where are you leaving from, and where would you like to go? Tell me what you already know about dates, travelers, your total budget, and anything you’d like to keep.
          </p>
          {suggestions.length ? (
            <div className="bu-stack-sm">
              <p className="bu-eyebrow">Starter requests</p>
              <div className="bu-chips">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="bu-chip"
                    onClick={() => useSuggestion(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="bu-thread" ref={threadRef} role="log" aria-label="Conversation history">
          {messages.map((message, index) => (
            <div
              key={`${index}-${message.role}`}
              className={`bu-msg ${message.role === 'user' ? 'bu-msg-user' : 'bu-msg-assistant'}`}
            >
              <span className="bu-msg-role">{message.role === 'user' ? 'Traveler' : 'Busola'}</span>
              {message.content}
            </div>
          ))}
          {voiceInterim ? (
            <div className="bu-msg bu-msg-user bu-msg-interim">
              <span className="bu-msg-role">Traveler, speaking</span>
              {voiceInterim}
            </div>
          ) : null}
        </div>
      )}

      <div aria-live="polite" className="bu-stack-sm bu-mt-md">
        {loading ? (
          <p className="bu-note bu-note-info">
            <span className="bu-pulse" aria-hidden="true" />{' '}
            {statusLine || 'Routing the request to specialist agents.'}
          </p>
        ) : null}
        {canResumeItinerary && onRetry ? (
          <button type="button" className="bu-btn bu-btn-sm" onClick={onRetry}>Resume itinerary</button>
        ) : null}
        {error ? (
          <div className="bu-note bu-note-danger">
            <p>{error}</p>
            {onRetry && !canResumeItinerary ? (
              <button
                type="button"
                className="bu-btn bu-btn-sm bu-mt-sm"
                onClick={onRetry}
              >
                Try the request again
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {clarifyingQuestions.length ? (
        <section className="bu-note bu-note-accent bu-mt-md">
          <p className="bu-eyebrow">Needed to search well</p>
          <div className="bu-chips bu-mt-sm">
            {clarifyingQuestions.map((question) => (
              <button
                key={question}
                type="button"
                className="bu-chip bu-chip-question"
                onClick={() => useSuggestion(question)}
              >
                {question}
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <form
        className="bu-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) onSubmit();
        }}
      >
        <div>
          <label className="bu-label" htmlFor="bu-composer-input">
            Trip request
          </label>
          <textarea
            ref={composerRef}
            id="bu-composer-input"
            className="bu-textarea"
            value={input}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                if (canSend) onSubmit();
              }
            }}
            placeholder="Four nights in Lisbon in May for two, walkable neighbourhood, flexible cancellation"
            rows={3}
            maxLength={2000}
          />
        </div>
        <div className="bu-row bu-row-between">
          <p className="bu-xs bu-muted">
            Press Enter to send. Shift and Enter adds a line.
          </p>
          <button type="submit" className="bu-btn bu-btn-primary" disabled={!canSend}>
            {loading ? 'Searching' : 'Send request'}
          </button>
        </div>
      </form>
    </section>
  );
}
