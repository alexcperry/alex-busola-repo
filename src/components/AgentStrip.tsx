'use client';

import type { Category, OrchestratorResponse } from '@/lib/contract';
import { CATEGORY_TEXT, DataModeBadge, formatElapsed } from './OptionCard';

export type ActiveAgent = OrchestratorResponse['activeAgents'][number];

export interface PendingAgent {
  category: Category;
  label: string;
}

export interface AgentStripProps {
  /** Agents the orchestrator reported as having run. */
  agents: ActiveAgent[];
  /** Agents dispatched but not yet reported. Drives the running state. */
  pending?: PendingAgent[];
  loading: boolean;
  activityLabel?: string | null;
  totalMs?: number | null;
  phases?: Record<string, number> | null;
  dataModeSummary?: { live: number; mock: number } | null;
}

/**
 * Spec 14.1. Shows which specialist agents actually ran, how long each took,
 * how many results it returned, whether it ran against mock or live supplier
 * data, and the exact error when one failed. Nothing here is a bare spinner:
 * every pending row names the agent it is waiting on.
 */
export default function AgentStrip({
  agents,
  pending = [],
  loading,
  activityLabel,
  totalMs = null,
  phases = null,
  dataModeSummary = null,
}: AgentStripProps) {
  const reported = new Set(agents.map((agent) => agent.category));
  const waiting = pending.filter((agent) => !reported.has(agent.category));
  const failed = agents.filter((agent) => agent.error);
  const succeeded = agents.filter((agent) => !agent.error);
  const phaseRows = phases ? Object.entries(phases) : [];

  return (
    <section className="bu-card" aria-label="Specialist agent activity">
      <div className="bu-card-head">
        <h2 className="bu-h">Agent activity</h2>
        <div className="bu-badge-row">
          {loading ? (
            <span className="bu-badge bu-badge-accent">
              <span className="bu-pulse" aria-hidden="true" />
              Working
            </span>
          ) : (
            <span className="bu-badge">{agents.length ? 'Run complete' : 'Idle'}</span>
          )}
          {dataModeSummary ? (
            <span className="bu-badge bu-badge-mock bu-num">
              {`${dataModeSummary.mock} mock, ${dataModeSummary.live} live`}
            </span>
          ) : null}
          {typeof totalMs === 'number' ? (
            <span className="bu-badge bu-num">{formatElapsed(totalMs)} total</span>
          ) : null}
        </div>
      </div>

      <div aria-live="polite" aria-atomic="false" className="bu-stack-sm">
        <p className="bu-sr">
          {loading
            ? activityLabel || 'Busola is preparing your response.'
            : agents.length
              ? `${agents.length} specialist agents ran. ${failed.length} reported an error.`
              : 'No specialist agent has run yet.'}
        </p>

        {!agents.length && !waiting.length ? (
          <p className="bu-empty">
            {loading ? activityLabel || 'Your travel team is working.' : 'Tell Busola about your trip to begin.'}
          </p>
        ) : (
          <ul className="bu-agents">
            {agents.map((agent) => (
              <li
                key={agent.category}
                className={`bu-agent ${agent.error ? 'bu-agent-failed' : ''}`}
              >
                <p className="bu-agent-name">
                  <span>{agent.label || CATEGORY_TEXT[agent.category]}</span>
                </p>
                <p className="bu-agent-meta">
                  <span>{formatElapsed(agent.elapsedMs)}</span>
                  <span>
                    {agent.resultCount} {agent.resultCount === 1 ? 'result' : 'results'}
                  </span>
                </p>
                <div className="bu-badge-row" style={{ marginBlockStart: 6 }}>
                  <DataModeBadge live={agent.mode === 'live'} />
                  {agent.error ? <span className="bu-badge bu-badge-danger">Failed</span> : null}
                  {!agent.error && agent.resultCount === 0 ? (
                    <span className="bu-badge bu-badge-warn">No match</span>
                  ) : null}
                </div>
                {agent.error ? (
                  <p className="bu-xs" style={{ marginBlockStart: 6 }}>
                    {agent.error}
                  </p>
                ) : null}
              </li>
            ))}

            {waiting.map((agent) => (
              <li key={`pending-${agent.category}`} className="bu-agent bu-agent-running">
                <p className="bu-agent-name">
                  <span className="bu-pulse" aria-hidden="true" />
                  <span>{agent.label || CATEGORY_TEXT[agent.category]}</span>
                </p>
                <p className="bu-agent-meta">
                  <span>{activityLabel || 'Preparing your response'}</span>
                </p>
              </li>
            ))}
          </ul>
        )}

        {failed.length ? (
          <p className="bu-note bu-note-warn">
            {failed.length} of {agents.length} agents failed. The results below are partial and
            exclude every category listed as failed.
          </p>
        ) : null}
      </div>

      {phaseRows.length ? (
        <div className="bu-table-wrap" style={{ marginBlockStart: 12 }}>
          <table className="bu-table">
            <caption>Phase timings</caption>
            <thead>
              <tr>
                <th scope="col">Phase</th>
                <th scope="col">Elapsed</th>
              </tr>
            </thead>
            <tbody>
              {phaseRows.map(([phase, ms]) => (
                <tr key={phase}>
                  <th scope="row">{phase}</th>
                  <td className="bu-num">{formatElapsed(ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
