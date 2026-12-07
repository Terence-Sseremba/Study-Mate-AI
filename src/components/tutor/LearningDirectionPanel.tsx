import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Compass,
  Loader2,
  Lock,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';

import type { AssistanceType, LearningDirectionV1, DirectionAction, LearningDirectionPanelProps } from '../../types/learningDirection';

export const OBJECTIVE_MAX_LENGTH = 500;
export const CONTEXT_MAX_LENGTH = 1500;
export const EXPLANATION_ADJUSTMENT_MAX_LENGTH = 500;

export interface AssistanceOption {
  id: AssistanceType;
  label: string;
  description: string;
}

export const ASSISTANCE_OPTIONS: readonly AssistanceOption[] = [
  {
    id: 'explain',
    label: 'Explain',
    description: 'Clear conceptual explanations and direct answers',
  },
  {
    id: 'step_by_step',
    label: 'Step by step',
    description: 'Break topics into ordered, manageable stages',
  },
  {
    id: 'hints',
    label: 'Hints',
    description: 'Offer guiding nudges before revealing full answers',
  },
  {
    id: 'check_understanding',
    label: 'Check understanding',
    description: 'Ask short questions to test what you grasp',
  },
];

export interface DraftState {
  objective: string;
  assistance: AssistanceType | null;
  context: string;
  explanationAdjustment: string;
}

type PanelStatus =
  | { kind: 'idle' }
  | { kind: 'saving'; mode: 'save' | 'clear' }
  | { kind: 'saved'; mode: 'save' | 'clear'; revision: number }
  | { kind: 'validation'; message: string }
  | { kind: 'conflict'; message: string; failedMode: 'save' | 'clear' }
  | { kind: 'storage'; message: string; failedMode: 'save' | 'clear' }
  | { kind: 'deleted'; message: string };

export interface MutationExecutionOutcome {
  stale: boolean;
  confirmedValue: Readonly<LearningDirectionV1> | null;
  status: PanelStatus | null;
}

function mapFailureToStatus(
  reason: 'conflict' | 'validation' | 'storage' | 'deleted',
  message: string,
  mode: 'save' | 'clear'
): PanelStatus {
  if (reason === 'conflict') {
    return {
      kind: 'conflict',
      failedMode: mode,
      message:
        message ||
        (mode === 'clear'
          ? 'This learning direction was updated elsewhere before it could be cleared.'
          : 'This learning direction was updated elsewhere before your save completed.'),
    };
  }
  if (reason === 'validation') {
    return {
      kind: 'validation',
      message:
        message ||
        (mode === 'clear'
          ? 'Unable to clear learning direction.'
          : 'Please check your learning direction entries and try again.'),
    };
  }
  if (reason === 'deleted') {
    return {
      kind: 'deleted',
      message: message || 'This study session is no longer available.',
    };
  }
  return {
    kind: 'storage',
    failedMode: mode,
    message:
      message ||
      (mode === 'clear'
        ? 'Unable to clear learning direction due to a storage error.'
        : 'Unable to save learning direction due to a storage error.'),
  };
}

/**
 * Executes one or more LearningDirection mutations sequentially, advancing
 * `expectedRevision` after each confirmed response and guarding against stale
 * callbacks when the active session or request epoch changes mid-flight.
 */
export async function executeDirectionMutations(params: {
  sessionId: string;
  baseline: Readonly<LearningDirectionV1>;
  actions: readonly DirectionAction[];
  mode: 'save' | 'clear';
  onChange: LearningDirectionPanelProps['onChange'];
  isStale: () => boolean;
}): Promise<MutationExecutionOutcome> {
  const { sessionId, baseline, actions, mode, onChange, isStale } = params;
  let workingBaseline = baseline;

  try {
    for (const action of actions) {
      if (isStale()) return { stale: true, confirmedValue: null, status: null };
      const result = await onChange({
        sessionId,
        expectedRevision: workingBaseline.revision,
        action,
      });

      if (isStale()) {
        return { stale: true, confirmedValue: null, status: null };
      }

      if (!result.ok) {
        return {
          stale: false,
          confirmedValue: workingBaseline !== baseline ? workingBaseline : null,
          status: mapFailureToStatus(result.reason,
            workingBaseline !== baseline
              ? `Some changes were saved at revision ${workingBaseline.revision}. Remaining edits are unsaved. ${result.message}`
              : result.message, mode),
        };
      }

      workingBaseline = result.value;
    }

    return {
      stale: false,
      confirmedValue: workingBaseline,
      status: { kind: 'saved', mode, revision: workingBaseline.revision },
    };
  } catch (error) {
    if (isStale()) {
      return { stale: true, confirmedValue: null, status: null };
    }
    return {
      stale: false,
      confirmedValue: workingBaseline !== baseline ? workingBaseline : null,
      status: {
        kind: 'storage',
        failedMode: mode,
        message: (workingBaseline !== baseline
          ? `Some changes were saved at revision ${workingBaseline.revision}. Remaining edits are unsaved. ` : '') +
          (error instanceof Error && error.message
            ? error.message
            : mode === 'clear'
            ? 'An unexpected error prevented clearing your learning direction.'
            : 'An unexpected error prevented saving your learning direction.'),
      },
    };
  }
}

interface ConfirmedOverride {
  sessionId: string;
  value: Readonly<LearningDirectionV1>;
  basePropRef: Readonly<LearningDirectionV1>;
}

export function toDraft(direction: Readonly<LearningDirectionV1>): DraftState {
  return {
    objective: direction.objective ?? '',
    assistance: direction.assistance,
    context: direction.context ?? '',
    explanationAdjustment: direction.explanationAdjustment ?? '',
  };
}

function draftsEqual(a: DraftState, b: DraftState): boolean {
  return (
    a.objective === b.objective &&
    a.assistance === b.assistance &&
    a.context === b.context &&
    a.explanationAdjustment === b.explanationAdjustment
  );
}

export function normalizeOptionalText(raw: string): string | null {
  return raw.trim().length === 0 ? null : raw.trim();
}

export function hasDirectionContent(direction: Readonly<LearningDirectionV1>): boolean {
  return (
    normalizeOptionalText(direction.objective ?? '') !== null ||
    direction.assistance !== null ||
    normalizeOptionalText(direction.context ?? '') !== null ||
    normalizeOptionalText(direction.explanationAdjustment ?? '') !== null
  );
}

function hasDraftContent(draft: DraftState): boolean {
  return (
    normalizeOptionalText(draft.objective) !== null ||
    draft.assistance !== null ||
    normalizeOptionalText(draft.context) !== null ||
    normalizeOptionalText(draft.explanationAdjustment) !== null
  );
}

export function buildPendingActions(
  draft: DraftState,
  baseline: Readonly<LearningDirectionV1>
): DirectionAction[] {
  const actions: DirectionAction[] = [];

  const nextObjective = normalizeOptionalText(draft.objective);
  const baseObjective = normalizeOptionalText(baseline.objective ?? '');
  const replacesObjective = nextObjective !== baseObjective;
  if (replacesObjective) {
    actions.push({ type: 'replace_objective', objective: nextObjective });
  }

  const patch: Partial<Pick<LearningDirectionV1, 'assistance' | 'context' | 'explanationAdjustment'>> = {};
  if (draft.assistance !== baseline.assistance) {
    patch.assistance = draft.assistance;
  }

  const nextContext = normalizeOptionalText(draft.context);
  // Core clears these fields when an objective is replaced. Compare the
  // requested draft against that confirmed reset, not the previous objective.
  const baseContext = replacesObjective ? null : normalizeOptionalText(baseline.context ?? '');
  if (nextContext !== baseContext) {
    patch.context = nextContext;
  }

  const nextAdjustment = normalizeOptionalText(draft.explanationAdjustment);
  const baseAdjustment = replacesObjective ? null : normalizeOptionalText(baseline.explanationAdjustment ?? '');
  if (nextAdjustment !== baseAdjustment) {
    patch.explanationAdjustment = nextAdjustment;
  }

  if (Object.keys(patch).length > 0) {
    actions.push({ type: 'patch', patch });
  }

  return actions;
}

export const LearningDirectionPanel: React.FC<LearningDirectionPanelProps> = ({
  sessionId,
  value,
  pendingRequestCount,
  disabled = false,
  saveError,
  onChange,
}) => {
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const objectiveId = `${baseId}-objective`;
  const objectiveHintId = `${baseId}-objective-hint`;
  const objectiveErrorId = `${baseId}-objective-error`;
  const assistanceGroupLabelId = `${baseId}-assistance-label`;
  const assistanceHintId = `${baseId}-assistance-hint`;
  const contextId = `${baseId}-context`;
  const contextHintId = `${baseId}-context-hint`;
  const contextErrorId = `${baseId}-context-error`;
  const adjustmentId = `${baseId}-adjustment`;
  const adjustmentHintId = `${baseId}-adjustment-hint`;
  const adjustmentErrorId = `${baseId}-adjustment-error`;

  const [draft, setDraft] = useState<DraftState>(() => toDraft(value));
  const [status, setStatus] = useState<PanelStatus>({ kind: 'idle' });
  const [confirmedOverride, setConfirmedOverride] = useState<ConfirmedOverride | null>(null);

  const activeSessionIdRef = useRef<string>(sessionId);
  activeSessionIdRef.current = sessionId;
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const previousValueRef = useRef(value);
  const previousSessionIdRef = useRef<string>(sessionId);
  const requestEpochRef = useRef<number>(0);
  const assistanceButtonsRef = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => () => { requestEpochRef.current += 1; }, []);

  // Resolve the latest confirmed direction for this session without mutating props.
  const baseline = useMemo<Readonly<LearningDirectionV1>>(() => {
    if (
      confirmedOverride &&
      confirmedOverride.sessionId === sessionId &&
      confirmedOverride.basePropRef === value &&
      confirmedOverride.value.revision >= value.revision
    ) {
      return confirmedOverride.value;
    }
    return value;
  }, [confirmedOverride, sessionId, value]);

  const pendingActions = useMemo(() => buildPendingActions(draft, baseline), [draft, baseline]);
  const isDirty = pendingActions.length > 0;

  // Synchronize draft on session change, or when controlled value updates cleanly without unsaved edits.
  useEffect(() => {
    const sessionChanged = previousSessionIdRef.current !== sessionId;
    previousSessionIdRef.current = sessionId;
    activeSessionIdRef.current = sessionId;

    if (sessionChanged) {
      previousValueRef.current = value;
      requestEpochRef.current += 1;
      setConfirmedOverride(null);
      setDraft(toDraft(value));
      setStatus({ kind: 'idle' });
      return;
    }

    if (previousValueRef.current !== value) {
      const wasClean = draftsEqual(draft, toDraft(previousValueRef.current));
      previousValueRef.current = value;
      setConfirmedOverride(null);
      if (wasClean && status.kind !== 'saving') setDraft(toDraft(value));
      return;
    }

    if (confirmedOverride && confirmedOverride.basePropRef !== value) {
      setConfirmedOverride(null);
      if (!isDirty && status.kind !== 'saving') {
        const nextDraft = toDraft(value);
        setDraft((prev) => (draftsEqual(prev, nextDraft) ? prev : nextDraft));
      }
      return;
    }

    if (!isDirty && status.kind !== 'saving') {
      const nextDraft = toDraft(baseline);
      setDraft((prev) => (draftsEqual(prev, nextDraft) ? prev : nextDraft));
    }
  }, [sessionId, value, baseline, isDirty, status.kind, confirmedOverride, draft]);

  const objectiveLength = draft.objective.length;
  const contextLength = draft.context.length;
  const adjustmentLength = draft.explanationAdjustment.length;

  const objectiveOverLimit = objectiveLength > OBJECTIVE_MAX_LENGTH;
  const contextOverLimit = contextLength > CONTEXT_MAX_LENGTH;
  const adjustmentOverLimit = adjustmentLength > EXPLANATION_ADJUSTMENT_MAX_LENGTH;
  const hasClientValidationError = objectiveOverLimit || contextOverLimit || adjustmentOverLimit;

  const isSaving = status.kind === 'saving';
  const controlsDisabled = disabled || isSaving;

  const persistedHasContent = hasDirectionContent(baseline);
  const draftHasContent = hasDraftContent(draft);
  const isEmptyDirection = !persistedHasContent && !draftHasContent;

  const canSave =
    !controlsDisabled &&
    !hasClientValidationError &&
    (isDirty ||
      ((status.kind === 'conflict' || status.kind === 'storage') && status.failedMode === 'save'));

  const canClear = !controlsDisabled && (persistedHasContent || draftHasContent);

  const clearTransientFeedbackOnEdit = () => {
    setStatus((prev) => (prev.kind === 'idle' || prev.kind === 'saving' ? prev : { kind: 'idle' }));
  };

  const handleObjectiveChange = (nextValue: string) => {
    clearTransientFeedbackOnEdit();
    setDraft((prev) => ({ ...prev, objective: nextValue,
      ...(normalizeOptionalText(prev.objective) !== normalizeOptionalText(nextValue)
        ? { context: '', explanationAdjustment: '' } : {}) }));
  };

  const handleAssistanceToggle = (optionId: AssistanceType) => {
    if (controlsDisabled) return;
    clearTransientFeedbackOnEdit();
    setDraft((prev) => ({
      ...prev,
      assistance: prev.assistance === optionId ? null : optionId,
    }));
  };

  const handleAssistanceKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % ASSISTANCE_OPTIONS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + ASSISTANCE_OPTIONS.length) % ASSISTANCE_OPTIONS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = ASSISTANCE_OPTIONS.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      assistanceButtonsRef.current[nextIndex]?.focus();
    }
  };

  const handleContextChange = (nextValue: string) => {
    clearTransientFeedbackOnEdit();
    setDraft((prev) => ({ ...prev, context: nextValue }));
  };

  const handleAdjustmentChange = (nextValue: string) => {
    clearTransientFeedbackOnEdit();
    setDraft((prev) => ({ ...prev, explanationAdjustment: nextValue }));
  };

  const handleLoadLatest = () => {
    if (controlsDisabled) return;
    setDraft(toDraft(baseline));
    setStatus({ kind: 'idle' });
  };

  const runMutationSequence = async (
    actions: readonly DirectionAction[],
    mode: 'save' | 'clear'
  ) => {
    const requestSessionId = sessionId;
    const requestEpoch = ++requestEpochRef.current;

    setStatus({ kind: 'saving', mode });

    const outcome = await executeDirectionMutations({
      sessionId: requestSessionId,
      baseline,
      actions,
      mode,
      onChange,
      isStale: () =>
        activeSessionIdRef.current !== requestSessionId ||
        requestEpochRef.current !== requestEpoch,
    });

    if (outcome.stale || !outcome.status) {
      return;
    }

    if (outcome.status.kind === 'saved' && outcome.confirmedValue &&
      latestValueRef.current.revision > outcome.confirmedValue.revision) {
      setStatus({ kind: 'conflict', failedMode: mode,
        message: 'Learning direction changed while this save completed. Your draft is retained; review the latest revision before retrying.' });
      return;
    }

    if (outcome.confirmedValue) {
      setConfirmedOverride({
        sessionId: requestSessionId,
        value: outcome.confirmedValue,
        basePropRef: value,
      });
      if (outcome.status.kind === 'saved') {
        setDraft(toDraft(outcome.confirmedValue));
      }
    }

    setStatus(outcome.status);
  };

  const handleSave = async (event?: React.FormEvent) => {
    if (event) event.preventDefault();
    if (disabled || isSaving) return;

    if (hasClientValidationError) {
      setStatus({
        kind: 'validation',
        message: 'One or more fields exceed the maximum character limit. Shorten the highlighted fields to save.',
      });
      return;
    }

    const actionsToRun = buildPendingActions(draft, baseline);
    if (actionsToRun.length === 0) return;

    await runMutationSequence(actionsToRun, 'save');
  };

  const handleClear = async () => {
    if (!canClear) return;

    // If nothing is persisted yet, clearing only resets the unsaved local draft.
    if (!persistedHasContent) {
      setDraft({
        objective: '',
        assistance: null,
        context: '',
        explanationAdjustment: '',
      });
      setStatus({ kind: 'idle' });
      return;
    }

    await runMutationSequence([{ type: 'clear' }], 'clear');
  };

  const effectiveStorageMessage =
    status.kind === 'storage' ? status.message : saveError && saveError.trim() ? saveError : null;

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={isSaving}
      data-testid="learning-direction-panel"
      data-session-id={sessionId}
      className={`w-full min-w-0 bg-surface-container-lowest border border-outline-variant/40 rounded-2xl shadow-xs flex flex-col overflow-hidden ${
        disabled ? 'opacity-80' : ''
      }`}
    >
      {/* Header */}
      <div className="px-4 py-3.5 sm:px-5 border-b border-outline-variant/30 bg-surface-container-low flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-xl bg-primary/10 text-primary shrink-0" aria-hidden="true">
            <Compass className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id={headingId}
                className="text-sm font-semibold text-on-surface font-headline-sm leading-tight"
              >
                Learning Direction
              </h2>
              {isDirty ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-medium bg-tertiary-container text-on-tertiary-container">
                  Unsaved changes
                </span>
              ) : isEmptyDirection ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-medium bg-surface-container text-on-surface-variant">
                  Not set
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-medium bg-secondary-container text-on-secondary-container">
                  Active · Rev {baseline.revision}
                </span>
              )}
            </div>
            <p className="text-[11px] text-on-surface-variant mt-0.5">
              Set what you want to learn and how the tutor should help you.
            </p>
          </div>
        </div>
      </div>

      {/* Form Body */}
      <form onSubmit={handleSave} noValidate className="flex flex-col flex-1 min-w-0">
        <div className="p-4 sm:p-5 space-y-4 bg-background flex-1 min-w-0">
          {/* Disabled State Notice */}
          {disabled && (
            <div
              role="status"
              aria-live="polite"
              data-testid="disabled-notice"
              className="p-3 rounded-xl bg-surface-container border border-outline-variant/40 text-on-surface-variant text-xs flex items-start gap-2.5"
            >
              <Lock className="w-4 h-4 shrink-0 mt-0.5 text-on-surface-variant" aria-hidden="true" />
              <p className="leading-relaxed">
                Learning direction controls are currently disabled. Existing settings remain visible below.
              </p>
            </div>
          )}

          {/* Pending Generation Notice */}
          {pendingRequestCount > 0 && (
            <div
              role="status"
              aria-live="polite"
              data-testid="pending-generation-notice"
              className="p-3 rounded-xl bg-tertiary-container/60 border border-tertiary/30 text-on-tertiary-container text-xs flex items-start gap-2.5"
            >
              <Sparkles className="w-4 h-4 shrink-0 mt-0.5 text-tertiary" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-semibold">
                  Tutor response in progress ({pendingRequestCount} pending{' '}
                  {pendingRequestCount === 1 ? 'request' : 'requests'})
                </p>
                <p className="leading-relaxed">
                  Changes saved during generation will apply to the next response.
                </p>
              </div>
            </div>
          )}

          {/* Empty Direction Guidance */}
          {isEmptyDirection && status.kind === 'idle' && !effectiveStorageMessage && (
            <div
              data-testid="empty-direction-notice"
              className="p-3 rounded-xl bg-surface-container-lowest border border-dashed border-outline-variant text-xs text-on-surface-variant leading-relaxed"
            >
              No learning direction is set for this session yet. Add an objective or choose an assistance style below, then click Save.
            </div>
          )}

          {/* Status Banners */}
          {isSaving && (
            <div
              role="status"
              aria-live="polite"
              data-testid="saving-status"
              className="p-3 rounded-xl bg-surface-container border border-outline-variant/40 text-on-surface text-xs flex items-center gap-2.5"
            >
              <Loader2 className="w-4 h-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
              <span className="font-medium">
                {status.mode === 'clear'
                  ? 'Clearing learning direction...'
                  : 'Saving learning direction...'}
              </span>
            </div>
          )}

          {status.kind === 'saved' && (
            <div
              role="status"
              aria-live="polite"
              data-testid="saved-status"
              className="p-3 rounded-xl bg-secondary-container/60 border border-secondary/30 text-on-secondary-container text-xs flex items-center gap-2.5"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 text-secondary" aria-hidden="true" />
              <span className="font-medium">
                {status.mode === 'clear'
                  ? `Learning direction cleared (revision ${status.revision}).`
                  : `Learning direction saved (revision ${status.revision}).`}
              </span>
            </div>
          )}

          {status.kind === 'conflict' && (
            <div
              role="alert"
              data-testid="conflict-status"
              className="p-3.5 rounded-xl bg-tertiary-container/70 border border-tertiary/40 text-on-tertiary-container text-xs space-y-2"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-tertiary" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <p className="font-semibold">Revision conflict — unsaved draft retained</p>
                  <p className="leading-relaxed break-words">{status.message}</p>
                  <p className="leading-relaxed">
                    Your edits are preserved below. Click{' '}
                    <span className="font-semibold">
                      {status.failedMode === 'clear' ? 'Retry Clear' : 'Retry Save'}
                    </span>{' '}
                    to retry against revision {baseline.revision}, or load the latest saved version.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-6">
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => (status.failedMode === 'clear' ? handleClear() : handleSave())}
                  className="px-3 py-1.5 rounded-lg bg-primary text-on-primary hover:bg-primary-container disabled:opacity-40 text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {status.failedMode === 'clear' ? 'Retry Clear' : 'Retry Save'}
                </button>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={handleLoadLatest}
                  className="px-3 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-surface-container disabled:opacity-40 text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Load latest (discard draft)</span>
                </button>
              </div>
            </div>
          )}

          {effectiveStorageMessage && (
            <div
              role="alert"
              data-testid="storage-error-status"
              className="p-3.5 rounded-xl bg-error-container/70 border border-error/30 text-on-error-container text-xs space-y-2"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-error" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <p className="font-semibold">Could not persist learning direction</p>
                  <p className="leading-relaxed break-words">{effectiveStorageMessage}</p>
                  <p className="leading-relaxed">
                    Your draft has not been lost. Try saving again once storage is available.
                  </p>
                </div>
              </div>
              {status.kind === 'storage' && (
                <div className="pl-6">
                  <button
                    type="button"
                    disabled={controlsDisabled}
                    onClick={() => (status.failedMode === 'clear' ? handleClear() : handleSave())}
                    className="px-3 py-1.5 rounded-lg bg-error text-on-error hover:opacity-90 disabled:opacity-40 text-[11px] font-semibold transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error"
                  >
                    {status.failedMode === 'clear' ? 'Retry Clear' : 'Retry Save'}
                  </button>
                </div>
              )}
            </div>
          )}

          {status.kind === 'deleted' && (
            <div
              role="alert"
              data-testid="deleted-status"
              className="p-3.5 rounded-xl bg-error-container/70 border border-error/30 text-on-error-container text-xs flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-error" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-semibold">Session unavailable</p>
                <p className="leading-relaxed break-words">{status.message}</p>
              </div>
            </div>
          )}

          {status.kind === 'validation' && (
            <div
              role="alert"
              data-testid="validation-error-status"
              className="p-3 rounded-xl bg-error-container/70 border border-error/30 text-on-error-container text-xs flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-error" aria-hidden="true" />
              <p className="leading-relaxed break-words">{status.message}</p>
            </div>
          )}

          {/* 1. Learning Objective */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={objectiveId} className="text-xs font-semibold text-on-surface">
                Learning objective
              </label>
              <span
                className={`text-[10px] font-mono shrink-0 ${
                  objectiveOverLimit ? 'text-error font-semibold' : 'text-on-surface-variant'
                }`}
              >
                {objectiveLength}/{OBJECTIVE_MAX_LENGTH}
              </span>
            </div>
            <textarea
              id={objectiveId}
              rows={2}
              value={draft.objective}
              disabled={controlsDisabled}
              onChange={(e) => handleObjectiveChange(e.target.value)}
              aria-invalid={objectiveOverLimit ? true : undefined}
              aria-describedby={
                objectiveOverLimit ? `${objectiveHintId} ${objectiveErrorId}` : objectiveHintId
              }
              placeholder="e.g., Understand eigenvalues and how to compute them for 2x2 matrices"
              className={`w-full min-w-0 bg-surface-container-lowest border rounded-xl px-3 py-2.5 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 transition-colors leading-relaxed resize-y disabled:bg-surface-container disabled:text-on-surface-variant disabled:cursor-not-allowed ${
                objectiveOverLimit
                  ? 'border-error focus:border-error focus:ring-error/30'
                  : 'border-outline-variant focus:border-primary focus:ring-primary/25'
              }`}
            />
            <p id={objectiveHintId} className="text-[11px] text-on-surface-variant leading-relaxed">
              State the concept, skill, or problem you want to focus on in this session.
              Changing it clears the context and explanation adjustment. Add those again if they still apply.
            </p>
            {objectiveOverLimit && (
              <p
                id={objectiveErrorId}
                role="alert"
                className="text-[11px] text-error font-medium leading-relaxed"
              >
                Learning objective exceeds {OBJECTIVE_MAX_LENGTH} characters ({objectiveLength}/
                {OBJECTIVE_MAX_LENGTH}). Shorten your objective to save; extra characters are not truncated.
              </p>
            )}
          </div>

          {/* 2. Preferred Assistance Style */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span id={assistanceGroupLabelId} className="text-xs font-semibold text-on-surface">
                Preferred assistance style
              </span>
              <span className="text-[10px] font-mono text-on-surface-variant">
                {draft.assistance
                  ? ASSISTANCE_OPTIONS.find((o) => o.id === draft.assistance)?.label
                  : 'Optional · None selected'}
              </span>
            </div>

            <div
              role="group"
              aria-labelledby={assistanceGroupLabelId}
              aria-describedby={assistanceHintId}
              className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-2"
            >
              {ASSISTANCE_OPTIONS.map((option, index) => {
                const selected = draft.assistance === option.id;
                return (
                  <button
                    key={option.id}
                    ref={(el) => {
                      assistanceButtonsRef.current[index] = el;
                    }}
                    type="button"
                    aria-pressed={selected}
                    disabled={controlsDisabled}
                    onClick={() => handleAssistanceToggle(option.id)}
                    onKeyDown={(e) => handleAssistanceKeyDown(e, index)}
                    className={`w-full min-w-0 text-left p-2.5 rounded-xl border transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${
                      selected
                        ? 'bg-primary text-on-primary border-primary shadow-xs'
                        : 'bg-surface-container-lowest text-on-surface border-outline-variant hover:border-primary/50 hover:bg-surface-container-low'
                    }`}
                  >
                    <div className="text-xs font-semibold leading-snug">{option.label}</div>
                    <div
                      className={`text-[11px] mt-0.5 leading-snug ${
                        selected ? 'text-on-primary/85' : 'text-on-surface-variant'
                      }`}
                    >
                      {option.description}
                    </div>
                  </button>
                );
              })}
            </div>
            <p id={assistanceHintId} className="text-[11px] text-on-surface-variant leading-relaxed">
              Select one style to guide tutor responses, or press an active option again to clear it.
            </p>
          </div>

          {/* 3. Optional Learner Context */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={contextId} className="text-xs font-semibold text-on-surface">
                Learner context <span className="font-normal text-on-surface-variant">(optional)</span>
              </label>
              <span
                className={`text-[10px] font-mono shrink-0 ${
                  contextOverLimit ? 'text-error font-semibold' : 'text-on-surface-variant'
                }`}
              >
                {contextLength}/{CONTEXT_MAX_LENGTH}
              </span>
            </div>
            <textarea
              id={contextId}
              rows={3}
              value={draft.context}
              disabled={controlsDisabled}
              onChange={(e) => handleContextChange(e.target.value)}
              aria-invalid={contextOverLimit ? true : undefined}
              aria-describedby={contextOverLimit ? `${contextHintId} ${contextErrorId}` : contextHintId}
              placeholder="e.g., I understand matrix multiplication, but I get stuck setting up det(A - lambda I) = 0."
              className={`w-full min-w-0 bg-surface-container-lowest border rounded-xl px-3 py-2.5 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 transition-colors leading-relaxed resize-y disabled:bg-surface-container disabled:text-on-surface-variant disabled:cursor-not-allowed ${
                contextOverLimit
                  ? 'border-error focus:border-error focus:ring-error/30'
                  : 'border-outline-variant focus:border-primary focus:ring-primary/25'
              }`}
            />
            <p id={contextHintId} className="text-[11px] text-on-surface-variant leading-relaxed">
              Share what you already know, where you are stuck, or exam context.
            </p>
            {contextOverLimit && (
              <p
                id={contextErrorId}
                role="alert"
                className="text-[11px] text-error font-medium leading-relaxed"
              >
                Learner context exceeds {CONTEXT_MAX_LENGTH} characters ({contextLength}/
                {CONTEXT_MAX_LENGTH}). Shorten your context to save; extra characters are not truncated.
              </p>
            )}
          </div>

          {/* 4. Optional Explanation Adjustment */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={adjustmentId} className="text-xs font-semibold text-on-surface">
                Explanation adjustment{' '}
                <span className="font-normal text-on-surface-variant">(optional)</span>
              </label>
              <span
                className={`text-[10px] font-mono shrink-0 ${
                  adjustmentOverLimit ? 'text-error font-semibold' : 'text-on-surface-variant'
                }`}
              >
                {adjustmentLength}/{EXPLANATION_ADJUSTMENT_MAX_LENGTH}
              </span>
            </div>
            <textarea
              id={adjustmentId}
              rows={2}
              value={draft.explanationAdjustment}
              disabled={controlsDisabled}
              onChange={(e) => handleAdjustmentChange(e.target.value)}
              aria-invalid={adjustmentOverLimit ? true : undefined}
              aria-describedby={
                adjustmentOverLimit ? `${adjustmentHintId} ${adjustmentErrorId}` : adjustmentHintId
              }
              placeholder="e.g., Use intuitive analogies first, then show the formal notation."
              className={`w-full min-w-0 bg-surface-container-lowest border rounded-xl px-3 py-2.5 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 transition-colors leading-relaxed resize-y disabled:bg-surface-container disabled:text-on-surface-variant disabled:cursor-not-allowed ${
                adjustmentOverLimit
                  ? 'border-error focus:border-error focus:ring-error/30'
                  : 'border-outline-variant focus:border-primary focus:ring-primary/25'
              }`}
            />
            <p id={adjustmentHintId} className="text-[11px] text-on-surface-variant leading-relaxed">
              Request pacing, depth, or formatting adjustments for upcoming tutor replies.
            </p>
            {adjustmentOverLimit && (
              <p
                id={adjustmentErrorId}
                role="alert"
                className="text-[11px] text-error font-medium leading-relaxed"
              >
                Explanation adjustment exceeds {EXPLANATION_ADJUSTMENT_MAX_LENGTH} characters (
                {adjustmentLength}/{EXPLANATION_ADJUSTMENT_MAX_LENGTH}). Shorten your adjustment to save; extra characters are not truncated.
              </p>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3.5 sm:px-5 border-t border-outline-variant/30 bg-surface-container-low space-y-2">
          <div className="flex flex-col-reverse min-[400px]:flex-row min-[400px]:items-center min-[400px]:justify-between gap-2">
            <button
              type="button"
              disabled={!canClear}
              onClick={handleClear}
              className="w-full min-[400px]:w-auto px-3.5 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest hover:bg-surface-container text-on-surface disabled:opacity-40 disabled:cursor-not-allowed text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Clear</span>
            </button>

            <button
              type="submit"
              disabled={!canSave}
              className="w-full min-[400px]:w-auto px-4 py-2.5 rounded-xl bg-primary hover:bg-primary-container text-on-primary disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold shadow-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1"
            >
              {isSaving && status.mode === 'save' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Saving...</span>
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {status.kind === 'conflict' && status.failedMode === 'save'
                      ? 'Retry Save'
                      : 'Save Direction'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </section>
  );
};

export default LearningDirectionPanel;
