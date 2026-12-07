import type { DirectionAction, LearningDirectionV1 } from '../../types/learningDirection';
import React, { useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  LearningDirectionPanel,
} from './LearningDirectionPanel';

type SimulatedOutcome =
  | 'success'
  | 'delayed_success'
  | 'conflict'
  | 'storage'
  | 'validation'
  | 'deleted';

interface SessionRecord {
  id: string;
  label: string;
  direction: LearningDirectionV1;
}

interface MutationLogEntry {
  id: number;
  sessionId: string;
  expectedRevision: number;
  action: DirectionAction;
  outcome: string;
  timestamp: string;
}

function emptyDirection(revision = 0): LearningDirectionV1 {
  return {
    version: 1,
    revision,
    objective: null,
    assistance: null,
    context: null,
    explanationAdjustment: null,
    updatedAt: '2026-12-07T09:00:00.000Z',
    origin: 'explicit',
  };
}

const INITIAL_SESSIONS: Record<string, SessionRecord> = {
  'session-calculus': {
    id: 'session-calculus',
    label: 'Session A (Empty)',
    direction: emptyDirection(0),
  },
  'session-linalg': {
    id: 'session-linalg',
    label: 'Session B (Populated)',
    direction: {
      version: 1,
      revision: 3,
      objective: 'Compute eigenvalues and eigenvectors for 2x2 matrices',
      assistance: 'step_by_step',
      context: 'I understand matrix multiplication but lose track of signs in det(A - lambda I).',
      explanationAdjustment: 'Show each arithmetic simplification step clearly.',
      updatedAt: '2026-12-07T09:05:00.000Z',
      origin: 'explicit',
    },
  },
  'session-biology': {
    id: 'session-biology',
    label: 'Session C (Biology)',
    direction: {
      version: 1,
      revision: 1,
      objective: 'Compare light-dependent reactions and the Calvin cycle',
      assistance: 'check_understanding',
      context: null,
      explanationAdjustment: null,
      updatedAt: '2026-12-07T09:10:00.000Z',
      origin: 'explicit',
    },
  },
};

function applyAction(
  current: LearningDirectionV1,
  action: DirectionAction
): LearningDirectionV1 {
  const now = new Date().toISOString();
  if (action.type === 'clear') {
    return {
      ...emptyDirection(current.revision + 1),
      updatedAt: now,
    };
  }
  if (action.type === 'replace_objective') {
    return {
      ...current,
      revision: current.revision + 1,
      objective: action.objective,
      context: null,
      explanationAdjustment: null,
      updatedAt: now,
    };
  }
  return {
    ...current,
    revision: current.revision + 1,
    ...action.patch,
    updatedAt: now,
  };
}

function LearningDirectionFixtureHarness() {
  const [sessions, setSessions] = useState<Record<string, SessionRecord>>(INITIAL_SESSIONS);
  const sessionsRef = useRef<Record<string, SessionRecord>>(INITIAL_SESSIONS);
  const [activeSessionId, setActiveSessionId] = useState<string>('session-calculus');
  const [pendingRequestCount, setPendingRequestCount] = useState<number>(0);
  const [disabled, setDisabled] = useState<boolean>(false);
  const [outcome, setOutcome] = useState<SimulatedOutcome>('success');
  const [externalSaveError, setExternalSaveError] = useState<string>('');
  const [mobileWidthPreview, setMobileWidthPreview] = useState<boolean>(false);
  const [logs, setLogs] = useState<MutationLogEntry[]>([]);
  const logIdRef = useRef(1);
  const deferredResolveRef = useRef<(() => void) | null>(null);
  const [hasPendingDeferred, setHasPendingDeferred] = useState(false);

  const activeSession = sessions[activeSessionId];
  const currentValue = useMemo(() => activeSession.direction, [activeSession]);

  const appendLog = (
    entry: Omit<MutationLogEntry, 'id' | 'timestamp'>
  ) => {
    setLogs((prev) => [
      {
        ...entry,
        id: logIdRef.current++,
        timestamp: new Date().toLocaleTimeString(),
      },
      ...prev.slice(0, 14),
    ]);
  };

  const handleChange = async (input: {
    sessionId: string;
    expectedRevision: number;
    action: DirectionAction;
  }): Promise<
    | { ok: true; value: LearningDirectionV1 }
    | { ok: false; reason: 'conflict' | 'validation' | 'storage' | 'deleted'; message: string }
  > => {
    if (outcome === 'delayed_success') {
      setHasPendingDeferred(true);
      await new Promise<void>((resolve) => {
        deferredResolveRef.current = resolve;
      });
      setHasPendingDeferred(false);
    }

    if (outcome === 'conflict') {
      const current = sessionsRef.current[input.sessionId].direction;
      const serverValue: LearningDirectionV1 = {
        ...current,
        revision: input.expectedRevision + 1,
        objective: 'Updated remotely in another tab',
        updatedAt: new Date().toISOString(),
      };
      const updatedRecord: SessionRecord = {
        ...sessionsRef.current[input.sessionId],
        direction: serverValue,
      };
      sessionsRef.current = {
        ...sessionsRef.current,
        [input.sessionId]: updatedRecord,
      };
      setSessions(sessionsRef.current);
      const msg = `Expected revision ${input.expectedRevision}, but server is now at revision ${serverValue.revision}.`;
      appendLog({ ...input, outcome: `conflict -> rev ${serverValue.revision}` });
      return { ok: false, reason: 'conflict', message: msg };
    }

    if (outcome === 'storage') {
      const msg = 'Mock storage failure: disk write temporarily unavailable.';
      appendLog({ ...input, outcome: 'storage error' });
      return { ok: false, reason: 'storage', message: msg };
    }

    if (outcome === 'validation') {
      const msg = 'Mock server validation: objective cannot contain banned placeholder text.';
      appendLog({ ...input, outcome: 'validation error' });
      return { ok: false, reason: 'validation', message: msg };
    }

    if (outcome === 'deleted') {
      const msg = 'Mock error: session was deleted.';
      appendLog({ ...input, outcome: 'deleted' });
      return { ok: false, reason: 'deleted', message: msg };
    }

    const current = sessionsRef.current[input.sessionId].direction;
    const nextValue = applyAction(current, input.action);
    sessionsRef.current = {
      ...sessionsRef.current,
      [input.sessionId]: {
        ...sessionsRef.current[input.sessionId],
        direction: nextValue,
      },
    };
    setSessions(sessionsRef.current);

    appendLog({ ...input, outcome: `ok -> rev ${nextValue.revision}` });
    return { ok: true, value: nextValue };
  };

  return (
    <div className="min-h-screen bg-background text-on-surface p-3 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <header className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-base font-semibold">
                LearningDirectionPanel — Isolated Component Fixture
              </h1>
              <p className="text-xs text-on-surface-variant">
                Component-local mock harness (not integrated into App.tsx or WorkspaceView.tsx).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMobileWidthPreview((v) => !v)}
              className="px-3 py-1.5 rounded-lg border border-outline-variant bg-surface-container-low text-xs font-medium cursor-pointer"
            >
              {mobileWidthPreview ? 'Switch to Responsive Width' : 'Preview 320px Mobile Width'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="space-y-1">
              <label htmlFor="fixture-session" className="font-semibold block">
                Active Session
              </label>
              <select
                id="fixture-session"
                value={activeSessionId}
                onChange={(e) => setActiveSessionId(e.target.value)}
                className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5"
              >
                {Object.values(sessions).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label} (rev {s.direction.revision})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="fixture-outcome" className="font-semibold block">
                Next Save/Clear Outcome
              </label>
              <select
                id="fixture-outcome"
                value={outcome}
                onChange={(e) => setOutcome(e.target.value as SimulatedOutcome)}
                className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5"
              >
                <option value="success">Success (immediate)</option>
                <option value="delayed_success">Delayed Success (manual resolve)</option>
                <option value="conflict">Revision Conflict</option>
                <option value="storage">Storage Failure</option>
                <option value="validation">Server Validation Error</option>
                <option value="deleted">Session Deleted</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="fixture-pending" className="font-semibold block">
                Pending Requests
              </label>
              <select
                id="fixture-pending"
                value={pendingRequestCount}
                onChange={(e) => setPendingRequestCount(Number(e.target.value))}
                className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5"
              >
                <option value={0}>0 (idle)</option>
                <option value={1}>1 (generating)</option>
                <option value={2}>2 (queued)</option>
              </select>
            </div>

            <div className="flex flex-col justify-end gap-1.5">
              <label className="inline-flex items-center gap-2 font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={disabled}
                  onChange={(e) => setDisabled(e.target.checked)}
                />
                <span>Disable Panel</span>
              </label>
              <button
                type="button"
                disabled={!hasPendingDeferred}
                onClick={() => deferredResolveRef.current?.()}
                className="px-2.5 py-1 rounded-lg bg-tertiary-container text-on-tertiary-container disabled:opacity-40 text-[11px] font-semibold cursor-pointer"
              >
                Resolve Delayed Callback
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label htmlFor="fixture-save-error" className="font-semibold">
              External saveError prop:
            </label>
            <input
              id="fixture-save-error"
              type="text"
              value={externalSaveError}
              onChange={(e) => setExternalSaveError(e.target.value)}
              placeholder="Optional external saveError message"
              className="flex-1 min-w-[200px] rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1"
            />
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
          <div className={mobileWidthPreview ? 'lg:col-span-2 flex justify-center' : 'lg:col-span-2'}>
            <div className={mobileWidthPreview ? 'w-[320px] max-w-full' : 'w-full'}>
              <LearningDirectionPanel
                sessionId={activeSessionId}
                value={currentValue}
                pendingRequestCount={pendingRequestCount}
                disabled={disabled}
                saveError={externalSaveError || undefined}
                onChange={handleChange}
              />
            </div>
          </div>

          <aside className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-4 space-y-3 text-xs">
            <h2 className="font-semibold text-sm">Mock Persisted State ({activeSessionId})</h2>
            <pre
              data-testid="fixture-persisted-state"
              className="p-2.5 rounded-xl bg-surface-container text-[11px] overflow-x-auto whitespace-pre-wrap break-words"
            >
              {JSON.stringify(currentValue, null, 2)}
            </pre>

            <div className="flex items-center justify-between">
              <h3 className="font-semibold">onChange Call Log</h3>
              <button
                type="button"
                onClick={() => setLogs([])}
                className="text-[11px] text-on-surface-variant hover:text-on-surface cursor-pointer"
              >
                Clear log
              </button>
            </div>
            <div data-testid="fixture-mutation-log" className="space-y-2 max-h-72 overflow-y-auto">
              {logs.length === 0 ? (
                <p className="text-on-surface-variant">No mutations dispatched yet.</p>
              ) : (
                logs.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-2 rounded-lg bg-surface-container-low border border-outline-variant/40 space-y-1"
                  >
                    <div className="flex items-center justify-between font-mono text-[10px]">
                      <span>
                        {entry.sessionId} · expRev={entry.expectedRevision}
                      </span>
                      <span>{entry.timestamp}</span>
                    </div>
                    <div className="font-mono text-[10px] break-words">
                      {JSON.stringify(entry.action)}
                    </div>
                    <div className="text-[11px] font-medium text-secondary">{entry.outcome}</div>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <LearningDirectionFixtureHarness />
    </React.StrictMode>
  );
}
