import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ASSISTANCE_OPTIONS,
  CONTEXT_MAX_LENGTH,
  EXPLANATION_ADJUSTMENT_MAX_LENGTH,
  LearningDirectionPanel,
  OBJECTIVE_MAX_LENGTH,
  buildPendingActions,
  executeDirectionMutations,
  hasDirectionContent,
  normalizeOptionalText,
  toDraft,
  type DirectionAction,
  type LearningDirectionV1,
} from './LearningDirectionPanel.tsx';

function makeDirection(overrides: Partial<LearningDirectionV1> = {}): LearningDirectionV1 {
  return {
    version: 1,
    revision: 1,
    objective: null,
    assistance: null,
    context: null,
    explanationAdjustment: null,
    updatedAt: '2026-12-07T09:00:00.000Z',
    origin: 'explicit',
    ...overrides,
  };
}

const noopOnChange = async () => ({
  ok: true as const,
  value: makeDirection({ revision: 2 }),
});

test('empty direction renders guidance, labels, all 4 assistance options, and zero counters', () => {
  const empty = makeDirection({ revision: 0 });
  const html = renderToStaticMarkup(
    React.createElement(LearningDirectionPanel, {
      sessionId: 'session-empty',
      value: empty,
      pendingRequestCount: 0,
      onChange: noopOnChange,
    })
  );

  assert.match(html, /Learning Direction/);
  assert.match(html, /Not set/);
  assert.match(html, /data-testid="empty-direction-notice"/);
  assert.match(html, /0\/500/);
  assert.match(html, /0\/1500/);
  assert.match(html, /Explain/);
  assert.match(html, /Step by step/);
  assert.match(html, /Hints/);
  assert.match(html, /Check understanding/);
  assert.equal(ASSISTANCE_OPTIONS.length, 4);
  assert.doesNotMatch(html, /maxlength=/i);
});

test('populated direction renders active badge, pressed assistance option, and preserves prop immutability', () => {
  const populated = Object.freeze(
    makeDirection({
      revision: 4,
      objective: 'Master integration by parts',
      assistance: 'step_by_step',
      context: 'I struggle choosing u vs dv.',
      explanationAdjustment: 'Keep algebraic steps explicit.',
    })
  );

  const html = renderToStaticMarkup(
    React.createElement(LearningDirectionPanel, {
      sessionId: 'session-calc',
      value: populated,
      pendingRequestCount: 0,
      onChange: noopOnChange,
    })
  );

  assert.match(html, /Active · Rev 4/);
  assert.match(html, /Master integration by parts/);
  assert.match(html, /I struggle choosing u vs dv\./);
  assert.match(html, /Keep algebraic steps explicit\./);
  assert.match(html, /aria-pressed="true"[^>]*>.*Step by step/s);
});

test('pending generation notice renders when pendingRequestCount > 0', () => {
  const htmlOne = renderToStaticMarkup(
    React.createElement(LearningDirectionPanel, {
      sessionId: 'session-1',
      value: makeDirection(),
      pendingRequestCount: 1,
      onChange: noopOnChange,
    })
  );
  assert.match(htmlOne, /data-testid="pending-generation-notice"/);
  assert.match(htmlOne, /1 pending request\)/);
  assert.match(htmlOne, /Changes saved during generation will apply to the next response\./);

  const htmlTwo = renderToStaticMarkup(
    React.createElement(LearningDirectionPanel, {
      sessionId: 'session-1',
      value: makeDirection(),
      pendingRequestCount: 2,
      onChange: noopOnChange,
    })
  );
  assert.match(htmlTwo, /2 pending requests\)/);
});

test('disabled and external saveError states render accessible notices and disable controls', () => {
  const html = renderToStaticMarkup(
    React.createElement(LearningDirectionPanel, {
      sessionId: 'session-disabled',
      value: makeDirection({ objective: 'Review thermodynamics' }),
      pendingRequestCount: 0,
      disabled: true,
      saveError: 'IndexedDB quota exceeded',
      onChange: noopOnChange,
    })
  );

  assert.match(html, /data-testid="disabled-notice"/);
  assert.match(html, /data-testid="storage-error-status"/);
  assert.match(html, /IndexedDB quota exceeded/);
  assert.match(html, /role="alert"/);
  assert.match(html, /<textarea[^>]*disabled=""/);
});

test('accessibility labels, descriptions, mobile classes, and limits match contract', () => {
  assert.equal(OBJECTIVE_MAX_LENGTH, 500);
  assert.equal(CONTEXT_MAX_LENGTH, 1500);
  assert.equal(EXPLANATION_ADJUSTMENT_MAX_LENGTH, 500);

  const html = renderToStaticMarkup(
    React.createElement(LearningDirectionPanel, {
      sessionId: 'session-a11y',
      value: makeDirection(),
      pendingRequestCount: 0,
      onChange: noopOnChange,
    })
  );

  const labelTargets = [...html.matchAll(/<label[^>]*for="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(labelTargets.length, 3);
  for (const id of labelTargets) {
    assert.ok(html.includes(`id="${id}"`), `Expected matching control id="${id}" for label`);
  }
  assert.match(html, /role="group"/);
  assert.match(html, /aria-labelledby="/);
  assert.match(html, /grid-cols-1 min-\[400px\]:grid-cols-2/);
  assert.match(html, /flex-col-reverse min-\[400px\]:flex-row/);
});

test('buildPendingActions produces replace_objective and patch cleanly without mutating props', () => {
  const base = Object.freeze(makeDirection({ revision: 2 }));
  const unchanged = buildPendingActions(toDraft(base), base);
  assert.deepEqual(unchanged, []);
  assert.equal(hasDirectionContent(base), false);

  const bothChanged = buildPendingActions(
    {
      objective: '  Understand Bayes theorem  ',
      assistance: 'hints',
      context: 'Preparing for probability quiz',
      explanationAdjustment: '  ',
    },
    base
  );

  assert.deepEqual(bothChanged, [
    { type: 'replace_objective', objective: 'Understand Bayes theorem' },
    {
      type: 'patch',
      patch: {
        assistance: 'hints',
        context: 'Preparing for probability quiz',
      },
    },
  ]);

  assert.equal(normalizeOptionalText('   '), null);
  assert.equal(normalizeOptionalText(' focus '), 'focus');
});

test('executeDirectionMutations saves objective then assistance with incremented expectedRevision', async () => {
  const base = makeDirection({ revision: 0 });
  const calls: Array<{ sessionId: string; expectedRevision: number; action: DirectionAction }> = [];
  let serverState = base;

  const outcome = await executeDirectionMutations({
    sessionId: 'session-1',
    baseline: base,
    actions: [
      { type: 'replace_objective', objective: 'Learn derivatives' },
      { type: 'patch', patch: { assistance: 'step_by_step' } },
    ],
    mode: 'save',
    isStale: () => false,
    onChange: async (input) => {
      calls.push(input);
      if (input.action.type === 'replace_objective') {
        serverState = { ...serverState, revision: 1, objective: input.action.objective };
      } else if (input.action.type === 'patch') {
        serverState = { ...serverState, revision: 2, ...input.action.patch };
      }
      return { ok: true, value: serverState };
    },
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].sessionId, 'session-1');
  assert.equal(calls[0].expectedRevision, 0);
  assert.equal(calls[1].expectedRevision, 1);
  assert.equal(outcome.stale, false);
  assert.deepEqual(outcome.status, { kind: 'saved', mode: 'save', revision: 2 });
  assert.equal(outcome.confirmedValue?.objective, 'Learn derivatives');
  assert.equal(outcome.confirmedValue?.assistance, 'step_by_step');
});

test('executeDirectionMutations ignores late callback when session changes mid-flight', async () => {
  const base = makeDirection({ revision: 1 });
  let stale = false;
  let resolveRequest!: () => void;

  const promise = executeDirectionMutations({
    sessionId: 'session-old',
    baseline: base,
    actions: [{ type: 'replace_objective', objective: 'Old session goal' }],
    mode: 'save',
    isStale: () => stale,
    onChange: async () => {
      await new Promise<void>((resolve) => {
        resolveRequest = resolve;
      });
      return {
        ok: true,
        value: makeDirection({ revision: 2, objective: 'Old session goal' }),
      };
    },
  });

  // Simulate user switching to another session before the old callback returns
  stale = true;
  resolveRequest();

  const outcome = await promise;
  assert.equal(outcome.stale, true);
  assert.equal(outcome.confirmedValue, null);
  assert.equal(outcome.status, null);
});

test('executeDirectionMutations handles conflict, partial-save conflict, storage failure, and deleted session', async () => {
  const base = makeDirection({ revision: 3, objective: 'Initial' });

  // 1. Conflict on step 2 retains step 1 confirmation so retry uses rev 4
  const step1Confirmed = makeDirection({ revision: 4, objective: 'Updated objective' });
  let step = 0;
  const conflictOutcome = await executeDirectionMutations({
    sessionId: 'session-conflict',
    baseline: base,
    actions: [
      { type: 'replace_objective', objective: 'Updated objective' },
      { type: 'patch', patch: { assistance: 'hints' } },
    ],
    mode: 'save',
    isStale: () => false,
    onChange: async () => {
      step += 1;
      if (step === 1) return { ok: true, value: step1Confirmed };
      return { ok: false, reason: 'conflict', message: 'Server at rev 5' };
    },
  });

  assert.equal(conflictOutcome.stale, false);
  assert.equal(conflictOutcome.confirmedValue?.revision, 4);
  assert.deepEqual(conflictOutcome.status, {
    kind: 'conflict',
    failedMode: 'save',
    message: 'Server at rev 5',
  });

  // 2. Storage failure (explicit ok: false)
  const storageOutcome = await executeDirectionMutations({
    sessionId: 'session-storage',
    baseline: base,
    actions: [{ type: 'replace_objective', objective: 'Unsaved' }],
    mode: 'save',
    isStale: () => false,
    onChange: async () => ({ ok: false, reason: 'storage', message: 'Disk full' }),
  });

  assert.equal(storageOutcome.confirmedValue, null);
  assert.deepEqual(storageOutcome.status, {
    kind: 'storage',
    failedMode: 'save',
    message: 'Disk full',
  });

  // 3. Thrown promise rejection treated as storage error without hanging
  const thrownOutcome = await executeDirectionMutations({
    sessionId: 'session-throw',
    baseline: base,
    actions: [{ type: 'clear' }],
    mode: 'clear',
    isStale: () => false,
    onChange: async () => {
      throw new Error('Network offline');
    },
  });

  assert.deepEqual(thrownOutcome.status, {
    kind: 'storage',
    failedMode: 'clear',
    message: 'Network offline',
  });

  // 4. Deleted session
  const deletedOutcome = await executeDirectionMutations({
    sessionId: 'session-deleted',
    baseline: base,
    actions: [{ type: 'clear' }],
    mode: 'clear',
    isStale: () => false,
    onChange: async () => ({ ok: false, reason: 'deleted', message: 'Session removed' }),
  });

  assert.deepEqual(deletedOutcome.status, {
    kind: 'deleted',
    message: 'Session removed',
  });
});

test('executeDirectionMutations clear only confirms after callback ok:true', async () => {
  const populated = makeDirection({ revision: 5, objective: 'Active goal', assistance: 'explain' });
  const cleared = makeDirection({ revision: 6 });

  const okClear = await executeDirectionMutations({
    sessionId: 'session-clear',
    baseline: populated,
    actions: [{ type: 'clear' }],
    mode: 'clear',
    isStale: () => false,
    onChange: async (input) => {
      assert.deepEqual(input, {
        sessionId: 'session-clear',
        expectedRevision: 5,
        action: { type: 'clear' },
      });
      return { ok: true, value: cleared };
    },
  });

  assert.deepEqual(okClear.status, { kind: 'saved', mode: 'clear', revision: 6 });
  assert.equal(okClear.confirmedValue?.objective, null);
  assert.equal(okClear.confirmedValue?.assistance, null);
});

test('panel remains isolated from fetch, localStorage, Gemini, and global session state', () => {
  const componentPath = fileURLToPath(new URL('./LearningDirectionPanel.tsx', import.meta.url));
  const source = readFileSync(componentPath, 'utf8');

  assert.doesNotMatch(source, /\blocalStorage\b/);
  assert.doesNotMatch(source, /\bsessionStorage\b/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /@google\/genai/);
  assert.doesNotMatch(source, /apiPlugin|storage\.ts/);
});
