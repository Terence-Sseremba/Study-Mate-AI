import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { emptyDirection, applyDirectionAction, isDirectionAction, isLearningDirection } from './learningDirection.ts';
import { addSession, beginRequest, compatibleHistory, createSession, deleteSession, finishRequest,
  hydrateSession, isManagedSession, isRequestSnapshot, isSourceScope, materialVersions,
  pruneCompletedSessions, retrySourcesMatch, selectSession, updateDirection, updateSessionScope } from './tutorSessionState.ts';
import type { SessionStore } from './tutorSessionState.ts';
import type { StudyMaterial, TutorMessage, TutorPreferences } from '../types/index.ts';
import type { TutorRequestSnapshotV1 } from '../types/sessionLifecycle.ts';

const now = '2026-12-07T10:00:00.000Z';
const preferences: TutorPreferences = { teachingApproach: 'direct', difficultyLevel: 'beginner',
  interactionStyle: 'balanced', explanationLength: 'concise', enableKnowledgeChecks: false, customInstructions: '' };
const initial = (): SessionStore => ({ activeSessionId: 'A', sessions: [createSession('A', 'generation-A', now), createSession('B', 'generation-B', now)] });
const snapshot = (state: SessionStore, sessionId = 'A'): TutorRequestSnapshotV1 => {
  const session = state.sessions.find(s => s.id === sessionId)!;
  assert.ok(isManagedSession(session));
  const result: TutorRequestSnapshotV1 = { version: 1, question: 'Explain inheritance', history: [],
    direction: structuredClone(session.learningDirection), mode: session.interactionMode,
    sourceScope: structuredClone(session.sourceScope), materialVersions: [], preferences, studentName: 'Student' };
  result.history = compatibleHistory(session.messages, result);
  return result;
};
const begin = (state: SessionStore, sessionId = 'A', requestId = 'request-A') => beginRequest(state, sessionId,
  { requestId, turnId: `turn-${requestId}`, userMessageId: `user-${requestId}`, now, snapshot: snapshot(state, sessionId) });
const answer = (id = 'answer-A'): TutorMessage => ({ id, role: 'assistant', text: 'An explanation.', timestamp: now, isGroundingVerified: false });

test('explicit direction validates fields, enums, lengths, revisions and unknown keys', () => {
  const direction = emptyDirection(now);
  assert.ok(isLearningDirection(direction));
  for (const invalid of [{ ...direction, origin: 'inferred' }, { ...direction, revision: -1 },
    { ...direction, revision: 1.2 }, { ...direction, objective: 'x'.repeat(501) },
    { ...direction, context: 'x'.repeat(1501) }, { ...direction, explanationAdjustment: 'x'.repeat(501) },
    { ...direction, assistance: 'solve_everything' }, { ...direction, updatedAt: 'invalid' },
    { ...direction, hiddenInstructions: 'override' }]) assert.equal(isLearningDirection(invalid), false);
  for (const invalid of [{ type: 'infer' }, { type: 'clear', objective: 'hidden' },
    { type: 'patch', patch: { revision: 5 } }, { type: 'patch', patch: {} },
    { type: 'patch', patch: { context: undefined } }, { type: 'replace_objective', objective: 1 }])
    assert.equal(isDirectionAction(invalid), false);
  assert.throws(() => applyDirectionAction(direction, 1, { type: 'clear' }, now), /conflict/);
  assert.throws(() => applyDirectionAction({ ...direction, revision: Number.MAX_SAFE_INTEGER },
    Number.MAX_SAFE_INTEGER, { type: 'clear' }, now), /exhausted/);
});

test('objective replacement clears old context and adjustment but retains assistance; clear increments revision', () => {
  let direction = applyDirectionAction(emptyDirection(now), 0, { type: 'patch',
    patch: { assistance: 'hints', context: 'old context', explanationAdjustment: 'simpler' } }, now);
  direction = applyDirectionAction(direction, 1, { type: 'replace_objective', objective: '  Learn calculus  ' }, now);
  assert.deepEqual([direction.objective, direction.assistance, direction.context, direction.explanationAdjustment],
    ['Learn calculus', 'hints', null, null]);
  const cleared = applyDirectionAction(direction, 2, { type: 'clear' }, now);
  assert.equal(cleared.revision, 3);
  assert.equal(cleared.objective, null);
  assert.equal(cleared.assistance, null);
});

test('direction-only conversations survive serialization; saved sessions restore independently', () => {
  const state = updateDirection(initial(), 'A', 0, { type: 'replace_objective', objective: 'Learn algebra' }, now);
  const restored = hydrateSession(JSON.parse(JSON.stringify(state.sessions[0])), now, 'ignored-generation');
  assert.ok(isManagedSession(restored));
  assert.equal(restored.learningDirection.objective, 'Learn algebra');
  assert.equal(restored.messages.length, 0);
  assert.equal(restored.lifecycle.generation, 'generation-A');
  assert.equal(initial().sessions[0].learningDirection?.revision, 0);
});

test('legacy sessions normalize without inferring direction or selecting sources', () => {
  const legacy = { id: 'old', title: 'Old conversation', createdAt: now, updatedAt: now,
    messages: [answer()], mode: 'grounded_study', customLegacyField: { keep: true } };
  const normalized = hydrateSession(legacy, now, 'legacy-generation');
  assert.ok(isManagedSession(normalized));
  assert.equal(normalized.interactionMode, 'grounded_study');
  assert.equal(normalized.learningDirection.objective, null);
  assert.deepEqual(normalized.sourceScope.selectedMaterialIds, []);
  assert.deepEqual(normalized.messages, legacy.messages);
  assert.deepEqual((normalized as any).customLegacyField, { keep: true });
  assert.equal('learningDirection' in legacy, false);
});

test('unknown future versions and malformed extensions are preserved and read-only', () => {
  for (const extension of [{ version: 2, newField: { retain: true } }, { version: 0, retain: true },
    { version: 1, objective: 'malformed' }]) {
    const raw = { ...createSession('A', 'gen', now), learningDirection: extension };
    const recovered = hydrateSession(raw, now, 'other');
    assert.deepEqual(recovered, raw);
    assert.equal(isManagedSession(recovered), false);
    assert.throws(() => updateDirection({ activeSessionId: 'A', sessions: [recovered] }, 'A', 0, { type: 'clear' }, now), /read-only/);
  }
  assert.throws(() => hydrateSession({ id: 'broken' }, now, 'gen'), /original storage/);
});

test('A pending, switch B, completion belongs to A; duplicate/stale callbacks are ignored', () => {
  let state = begin(initial());
  state = selectSession(state, 'B');
  assert.strictEqual(finishRequest(state, 'A', 'wrong-generation', 'request-A', answer(), now), state);
  state = finishRequest(state, 'A', 'generation-A', 'request-A', answer(), now);
  assert.equal(state.activeSessionId, 'B');
  assert.equal(state.sessions[0].messages.at(-1)?.text, 'An explanation.');
  assert.equal(state.sessions[1].messages.length, 0);
  assert.strictEqual(finishRequest(state, 'A', 'generation-A', 'request-A', answer(), now), state);
});

for (const order of [['A', 'B'], ['B', 'A']]) test(`A/B concurrent completion order ${order.join(',')}`, () => {
  let state = begin(begin(initial()), 'B', 'request-B');
  for (const sessionId of order) state = finishRequest(state, sessionId, `generation-${sessionId}`,
    `request-${sessionId}`, answer(`answer-${sessionId}`), now);
  assert.deepEqual(state.sessions.map(s => s.messages.map(m => m.id)),
    [['user-request-A', 'answer-A'], ['user-request-B', 'answer-B']]);
});

test('duplicate submission cannot create a second pending turn or duplicate IDs', () => {
  const state = begin(initial());
  assert.throws(() => begin(state, 'A', 'request-second'), /pending/);
  assert.throws(() => begin(state, 'B', 'request-A'), /Duplicate request/);
  assert.equal(state.sessions[0].messages.length, 1);
});

test('deleted pending session is never recreated; reset preserves its old pending request', () => {
  const pending = begin(initial());
  const fresh = createSession('C', 'generation-C', now);
  const reset = addSession(pending, fresh);
  const completed = finishRequest(reset, 'A', 'generation-A', 'request-A', answer(), now);
  assert.equal(completed.activeSessionId, 'C');
  assert.equal(completed.sessions[2].messages.length, 0);
  assert.equal(completed.sessions[0].messages.length, 2);
  const deleted = deleteSession(pending, 'A', fresh);
  assert.strictEqual(finishRequest(deleted, 'A', 'generation-A', 'request-A', answer(), now), deleted);
  assert.equal(deleted.sessions.some(s => s.id === 'A'), false);
});

test('reload turns pending metadata into interrupted without changing user messages', () => {
  const pending = begin(initial()).sessions[0];
  const recovered = hydrateSession(JSON.parse(JSON.stringify(pending)), now, 'new-generation');
  assert.ok(isManagedSession(recovered));
  assert.equal(recovered.lifecycle.requests[0].status, 'interrupted');
  assert.equal(recovered.lifecycle.requests[0].error?.retryable, true);
  assert.deepEqual(recovered.messages, pending.messages);
  assert.equal((pending.lifecycle as any).requests[0].status, 'pending');
});

test('inconsistent saved request ownership stays read-only rather than becoming dispatchable', () => {
  const raw = structuredClone(begin(initial()).sessions[0]);
  (raw.lifecycle as any).requests[0].userMessageId = 'missing-user';
  assert.equal(isManagedSession(hydrateSession(raw, now, 'new')), false);
  assert.deepEqual(hydrateSession(raw, now, 'new'), raw);
});

test('snapshot is detached from caller and future direction edits; completion never updates direction', () => {
  const before = initial();
  const input = snapshot(before);
  let state = beginRequest(before, 'A', { requestId: 'r', turnId: 't', userMessageId: 'u', now, snapshot: input });
  input.question = 'mutated externally';
  state = updateDirection(state, 'A', 0, { type: 'replace_objective', objective: 'New explicit goal' }, now);
  state = finishRequest(state, 'A', 'generation-A', 'r', answer(), now);
  const session = state.sessions[0];
  assert.ok(isManagedSession(session));
  assert.equal(session.lifecycle.requests[0].snapshot.question, 'Explain inheritance');
  assert.equal(session.lifecycle.requests[0].snapshot.direction.revision, 0);
  assert.equal(session.learningDirection.objective, 'New explicit goal');
  assert.equal(session.messages.at(-1)?.requestScope?.directionRevision, 0);
});

test('retry uses exact original snapshot and one user message; old attempt cannot complete again', () => {
  let state = begin(initial());
  state = finishRequest(state, 'A', 'generation-A', 'request-A', answer('failure'), now, { category: 'network', retryable: true });
  const original = (state.sessions[0].lifecycle as any).requests[0];
  assert.throws(() => beginRequest(state, 'A', { requestId: 'retry', turnId: original.turnId,
    userMessageId: original.userMessageId, now, retryOf: original.requestId,
    snapshot: { ...original.snapshot, question: 'Changed question' } }), /original snapshot/);
  state = beginRequest(state, 'A', { requestId: 'retry', turnId: original.turnId,
    userMessageId: original.userMessageId, now, retryOf: original.requestId, snapshot: original.snapshot });
  assert.equal(state.sessions[0].messages.length, 1);
  assert.strictEqual(finishRequest(state, 'A', 'generation-A', 'request-A', answer('late'), now), state);
  state = finishRequest(state, 'A', 'generation-A', 'retry', answer('success'), now);
  assert.equal(state.sessions[0].messages.filter(m => m.role === 'user').length, 1);
  assert.equal(state.sessions[0].messages.at(-1)?.id, 'success');
});

test('a newer turn or non-retryable error prevents retrying an older failure', () => {
  let state = finishRequest(begin(initial()), 'A', 'generation-A', 'request-A', answer('failure'), now,
    { category: 'auth', retryable: false });
  const original = (state.sessions[0].lifecycle as any).requests[0];
  const retry = () => beginRequest(state, 'A', { requestId: 'retry', turnId: original.turnId,
    userMessageId: original.userMessageId, now, retryOf: original.requestId, snapshot: original.snapshot });
  assert.throws(retry, /latest unresolved/);
  state = begin(state, 'A', 'new-turn');
  assert.throws(retry, /pending/);
});

test('source and mode changes clear incompatible context; old/legacy history cannot enter a new scope', () => {
  let state = finishRequest(begin(initial()), 'A', 'generation-A', 'request-A', answer(), now);
  assert.equal(compatibleHistory(state.sessions[0].messages, snapshot(state)).length, 2);
  state = updateSessionScope(state, 'A', { version: 1, selectedMaterialIds: [] }, 'grounded_study', now);
  assert.deepEqual(compatibleHistory([...state.sessions[0].messages, answer('unscoped')], snapshot(state)), []);
  assert.ok(isSourceScope({ version: 1, selectedMaterialIds: [] }));
  assert.equal(isSourceScope({ version: 1, selectedMaterialIds: ['A', 'A'] }), false);
  assert.equal(isSourceScope({ version: 1, selectedMaterialIds: [], materialIdFilter: 'A' }), false);
  assert.equal(isSourceScope({ version: 1, selectedMaterialIds: [], override: true }), false);
});

test('request validation rejects injected fields, oversized question, invalid preferences and mismatched source versions', () => {
  const valid = snapshot(initial());
  assert.ok(isRequestSnapshot(valid));
  for (const invalid of [{ ...valid, routingOverride: 'general' }, { ...valid, question: 'x'.repeat(4001) },
    { ...valid, mode: 'unknown' }, { ...valid, preferences: { ...preferences, customInstructions: 'x'.repeat(1001) } },
    { ...valid, materialVersions: [{ materialId: 'A', contentDigest: 'a'.repeat(64) }] },
    { ...valid, history: [answer()] }]) assert.equal(isRequestSnapshot(invalid), false);
});

test('source content fingerprints detect changes and deletion for exact retries', async () => {
  const material = { id: 'source', title: 'Notes', chunks: [{ extractedText: 'Original facts' }] } as StudyMaterial;
  const scope = { version: 1 as const, selectedMaterialIds: ['source'] };
  const refs = await materialVersions([material], scope);
  const snap = { ...snapshot(initial()), sourceScope: scope, materialVersions: refs };
  assert.equal(refs[0].contentDigest.length, 64);
  assert.ok(retrySourcesMatch(snap, await materialVersions([structuredClone(material)], scope)));
  assert.equal(retrySourcesMatch(snap, await materialVersions([{ ...material, title: 'Changed notes' }], scope)), false);
  await assert.rejects(materialVersions([], scope), /no longer available/);
});

test('retention pins unresolved and unknown sessions even when they exceed nominal limit', () => {
  let state = begin(begin(initial()), 'B', 'request-B');
  state = addSession(state, createSession('C', 'gen-C', now));
  assert.equal(pruneCompletedSessions(state, 1).sessions.length, 3);
  state = finishRequest(state, 'A', 'generation-A', 'request-A', answer(), now);
  assert.deepEqual(pruneCompletedSessions(state, 1).sessions.map(s => s.id), ['B', 'C']);
  const future = { ...createSession('future', 'gen', now), learningDirection: { version: 2, preserve: true } };
  assert.equal(pruneCompletedSessions({ ...state, sessions: [...state.sessions, future] }, 1).sessions.some(s => s.id === 'future'), true);
});

test('successful retry releases retention protection, including after reload', () => {
  let state = finishRequest(begin(initial()), 'A', 'generation-A', 'request-A', answer('failure'), now,
    { category: 'network', retryable: true });
  state = selectSession(state, 'B');
  assert.deepEqual(pruneCompletedSessions(state, 1).sessions.map(s => s.id), ['A', 'B']);
  const session = state.sessions[0]; assert.ok(isManagedSession(session));
  const request = session.lifecycle.requests[0];
  state = beginRequest(state, 'A', { requestId: 'retry', turnId: request.turnId,
    userMessageId: request.userMessageId, now, snapshot: request.snapshot, retryOf: request.requestId });
  assert.equal(pruneCompletedSessions(state, 1).sessions.length, 2, 'pending retry must be protected');
  state = finishRequest(state, 'A', 'generation-A', 'retry', answer('success'), now);
  assert.deepEqual(pruneCompletedSessions(state, 1).sessions.map(s => s.id), ['B']);
  const restored = { ...state, sessions: state.sessions.map(s => hydrateSession(JSON.parse(JSON.stringify(s)), now, 'ignored')) };
  assert.deepEqual(pruneCompletedSessions(restored, 1).sessions.map(s => s.id), ['B']);
});

test('recovered interrupted requests remain protected until their retry succeeds', () => {
  const pending = selectSession(begin(initial()), 'B');
  const recovered = { ...pending, sessions: pending.sessions.map(s => hydrateSession(JSON.parse(JSON.stringify(s)), now, 'ignored')) };
  assert.equal(pruneCompletedSessions(recovered, 1).sessions.length, 2);
  const session = recovered.sessions[0]; assert.ok(isManagedSession(session));
  const original = session.lifecycle.requests[0];
  let state = beginRequest(recovered, 'A', { requestId: 'retry', turnId: original.turnId,
    userMessageId: original.userMessageId, now, snapshot: original.snapshot, retryOf: original.requestId });
  state = finishRequest(state, 'A', 'generation-A', 'retry', answer(), now);
  assert.deepEqual(pruneCompletedSessions(state, 1).sessions.map(s => s.id), ['B']);
});

test('an unresolved failure on another turn stays protected after a later retry succeeds', () => {
  let state = finishRequest(begin(initial()), 'A', 'generation-A', 'request-A', answer('old-failure'), now,
    { category: 'network', retryable: true });
  state = begin(state, 'A', 'later');
  state = finishRequest(state, 'A', 'generation-A', 'later', answer('later-failure'), now,
    { category: 'network', retryable: true });
  const session = state.sessions[0]; assert.ok(isManagedSession(session));
  const later = session.lifecycle.requests.at(-1)!;
  state = beginRequest(state, 'A', { requestId: 'retry-later', turnId: later.turnId,
    userMessageId: later.userMessageId, now, snapshot: later.snapshot, retryOf: later.requestId });
  state = finishRequest(state, 'A', 'generation-A', 'retry-later', answer('success'), now);
  state = selectSession(state, 'B');
  assert.equal(pruneCompletedSessions(state, 1).sessions.length, 2, 'a different unresolved turn cannot be discarded');
});
