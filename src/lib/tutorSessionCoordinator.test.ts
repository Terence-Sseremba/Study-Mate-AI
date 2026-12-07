import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { TutorSessionCoordinator, type SessionCoordinatorDependencies } from './tutorSessionCoordinator.ts';
import { createSession, isManagedSession } from './tutorSessionState.ts';
import type { StudyMaterial, TutorMessage, TutorPreferences, TutorSession } from '../types/index.ts';
import type { TutorRequestSnapshotV1 } from '../types/sessionLifecycle.ts';

const now = '2026-12-07T10:00:00.000Z';
const preferences: TutorPreferences = { teachingApproach: 'direct', difficultyLevel: 'beginner',
  interactionStyle: 'balanced', explanationLength: 'concise', enableKnowledgeChecks: false, customInstructions: '' };
const message = (id: string): TutorMessage => ({ id, role: 'assistant', text: `Answer ${id}`, timestamp: now, isGroundingVerified: false });
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function setup(sessions: TutorSession[] = [], initialMaterials: StudyMaterial[] = []) {
  let serial = 0;
  const disk: { sessions: TutorSession[]; writable: boolean } = { sessions: structuredClone(sessions), writable: true };
  const sources: { materials: StudyMaterial[] } = { materials: structuredClone(initialMaterials) };
  const calls: Array<{ snapshot: TutorRequestSnapshotV1; materials: StudyMaterial[]; signal: AbortSignal;
    resolve: (value: { message: TutorMessage; error?: { category: string; retryable: boolean } }) => void;
    reject: (reason?: unknown) => void }> = [];
  const events: string[] = [];
  const dependencies: SessionCoordinatorDependencies = {
    now: () => now, id: () => `id-${++serial}`, materials: () => sources.materials,
    persist: next => {
      events.push('persist');
      if (!disk.writable) return false;
      disk.sessions = structuredClone(next);
      return true;
    },
    transport: (snapshot, materials, signal) => {
      events.push('dispatch');
      assert.ok(disk.sessions.some(s => isManagedSession(s) && s.lifecycle.requests.some(r => r.status === 'pending')));
      return new Promise((resolve, reject) => calls.push({ snapshot, materials, signal, resolve, reject }));
    },
  };
  const coordinator = new TutorSessionCoordinator(sessions, dependencies);
  return { coordinator, disk, sources, calls, events, dependencies };
}

test('construction/subscription have no dispatch or storage side effects, including StrictMode-style duplicate initialization', () => {
  const h = setup();
  const unsubscribe = h.coordinator.subscribe(() => undefined);
  unsubscribe();
  new TutorSessionCoordinator([], h.dependencies);
  assert.deepEqual(h.events, []);
  assert.equal(h.calls.length, 0);
});

for (const order of [[0, 1], [1, 0]]) test(`coordinator routes concurrent A/B responses in order ${order.join(',')}`, async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  const sendA = h.coordinator.send(a, 'Question A', preferences, 'Student');
  await tick();
  const b = h.coordinator.newSession();
  const sendB = h.coordinator.send(b, 'Question B', preferences, 'Student');
  await tick();
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.events.slice(0, 2), ['persist', 'dispatch']);
  for (const index of order) {
    h.calls[index].resolve({ message: message(`result-${index}`) });
    await tick();
  }
  await Promise.all([sendA, sendB]);
  const state = h.coordinator.getSnapshot();
  assert.equal(state.activeSessionId, b);
  assert.deepEqual(state.sessions.find(s => s.id === a)?.messages.map(m => m.text), ['Question A', 'Answer result-0']);
  assert.deepEqual(state.sessions.find(s => s.id === b)?.messages.map(m => m.text), ['Question B', 'Answer result-1']);
  assert.deepEqual(h.disk.sessions, state.sessions);
});

test('rapid duplicate submission dispatches only once and pending state is deeply immutable', async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  const first = h.coordinator.send(a, 'Same question', preferences, 'Student');
  const second = assert.rejects(h.coordinator.send(a, 'Same question', preferences, 'Student'), /pending/);
  await tick();
  await second;
  assert.equal(h.calls.length, 1);
  const session = h.coordinator.getSnapshot().sessions[0];
  assert.ok(isManagedSession(session));
  assert.ok(Object.isFrozen(session.lifecycle.requests[0].snapshot.direction));
  h.calls[0].resolve({ message: message('one') });
  await first;
});

test('persistence rejection before dispatch leaves no user message or network call', async () => {
  const h = setup();
  h.disk.writable = false;
  const before = h.coordinator.getSnapshot();
  await assert.rejects(h.coordinator.send(before.activeSessionId, 'Question', preferences, 'Student'), /could not be saved/);
  assert.strictEqual(h.coordinator.getSnapshot(), before);
  assert.equal(h.calls.length, 0);
});

test('completion persistence failure retains answer in memory and retry-save never regenerates it', async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  const sending = h.coordinator.send(a, 'Question', preferences, 'Student');
  await tick();
  h.disk.writable = false;
  h.calls[0].resolve({ message: message('unsaved') });
  await sending;
  assert.ok(h.coordinator.hasUnsavedResults());
  assert.equal(h.coordinator.getSnapshot().sessions[0].messages.at(-1)?.id, 'unsaved');
  assert.equal(h.disk.sessions[0].messages.length, 1);
  await assert.rejects(h.coordinator.send(a, 'Next', preferences, 'Student'), /Save unsaved results/);
  h.disk.writable = true;
  assert.ok(h.coordinator.saveUnsavedResults());
  assert.equal(h.coordinator.hasUnsavedResults(), false);
  assert.equal(h.disk.sessions[0].messages.at(-1)?.id, 'unsaved');
  assert.equal(h.calls.length, 1);
});

test('direction before any message is durable; stale/deleted/invalid saves fail precisely', async () => {
  const h = setup();
  const sessionId = h.coordinator.getSnapshot().activeSessionId;
  const result = await h.coordinator.changeDirection({ sessionId, expectedRevision: 0,
    action: { type: 'replace_objective', objective: 'Learn algebra' } });
  assert.ok(result.ok);
  assert.equal(h.disk.sessions[0].messages.length, 0);
  assert.equal(h.disk.sessions[0].learningDirection?.objective, 'Learn algebra');
  assert.deepEqual(await h.coordinator.changeDirection({ sessionId, expectedRevision: 0, action: { type: 'clear' } }),
    { ok: false, reason: 'conflict', message: 'Learning direction changed. Reload and reapply your edit.' });
  const invalid = await h.coordinator.changeDirection({ sessionId, expectedRevision: 1,
    action: { type: 'replace_objective', objective: 'x'.repeat(501) } });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.reason, 'validation');
  h.coordinator.delete(sessionId);
  const deleted = await h.coordinator.changeDirection({ sessionId, expectedRevision: 1, action: { type: 'clear' } });
  assert.equal(deleted.ok, false);
  if (!deleted.ok) assert.equal(deleted.reason, 'deleted');
});

test('failed direction persistence does not report success or change memory', async () => {
  const h = setup();
  const sessionId = h.coordinator.getSnapshot().activeSessionId;
  h.disk.writable = false;
  const result = await h.coordinator.changeDirection({ sessionId, expectedRevision: 0, action: { type: 'clear' } });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'storage');
  assert.equal(h.coordinator.getSnapshot().sessions[0].learningDirection?.revision, 0);
});

test('delete aborts best-effort and cannot be undone by a late response; reset keeps origin alive', async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  const sending = h.coordinator.send(a, 'Question', preferences, 'Student');
  await tick();
  h.coordinator.newSession();
  assert.equal(h.calls[0].signal.aborted, false);
  h.coordinator.delete(a);
  assert.equal(h.calls[0].signal.aborted, true);
  h.calls[0].resolve({ message: message('late') });
  await sending;
  assert.equal(h.coordinator.getSnapshot().sessions.some(s => s.id === a), false);
  assert.equal(h.disk.sessions.some(s => s.id === a), false);
});

test('reload converts pending to interrupted with zero transport calls; manual retry uses original preferences', async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  const sending = h.coordinator.send(a, 'Original question', preferences, 'Student');
  await tick();
  const original = h.disk.sessions.find(s => s.id === a)!;
  assert.ok(isManagedSession(original));
  const requestId = original.lifecycle.requests[0].requestId;
  const restored = setup(h.disk.sessions);
  const recovered = restored.coordinator.getSnapshot().sessions.find(s => s.id === a)!;
  assert.ok(isManagedSession(recovered));
  assert.equal(recovered.lifecycle.requests[0].status, 'interrupted');
  assert.equal(restored.calls.length, 0);
  const retry = restored.coordinator.retry(a, requestId);
  await tick();
  assert.equal(restored.calls[0].snapshot.question, 'Original question');
  assert.deepEqual(restored.calls[0].snapshot.preferences, preferences);
  restored.calls[0].resolve({ message: message('recovered') });
  await retry;
  assert.equal(restored.coordinator.getSnapshot().sessions.find(s => s.id === a)?.messages.filter(m => m.role === 'user').length, 1);
  h.calls[0].resolve({ message: message('original-browser') });
  await sending;
});

test('retry rejects changed/deleted sources and never sends unselected source text', async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  h.sources.materials = [{ id: 'selected', title: 'Selected', chunks: [] },
    { id: 'other', title: 'UNSELECTED_PRIVATE_CONTENT', chunks: [] }] as unknown as StudyMaterial[];
  h.coordinator.changeScope(a, { version: 1, selectedMaterialIds: ['selected'] }, 'grounded_study');
  const sending = h.coordinator.send(a, 'Question', preferences, 'Student');
  const deadline = Date.now() + 2000;
  while (h.calls.length === 0 && Date.now() < deadline) await tick();
  assert.equal(h.calls.length, 1, 'source hashing should finish before inspecting transport');
  assert.deepEqual(h.calls[0].materials.map(m => m.id), ['selected']);
  h.calls[0].resolve({ message: message('failure'), error: { category: 'network', retryable: true } });
  await sending;
  const session = h.coordinator.getSnapshot().sessions.find(s => s.id === a)!;
  assert.ok(isManagedSession(session));
  const requestId = session.lifecycle.requests[0].requestId;
  h.sources.materials[0].title = 'Changed';
  await assert.rejects(h.coordinator.retry(a, requestId), /Sources changed/);
  h.sources.materials = [];
  await assert.rejects(h.coordinator.retry(a, requestId), /no longer available/);
  assert.equal(h.calls.length, 1);
});

test('network rejection records retryable error in origin and releases pending slot', async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  const sending = h.coordinator.send(a, 'Question', preferences, 'Student');
  await tick();
  const b = h.coordinator.newSession();
  h.calls[0].reject(new Error('private transport details must not enter messages'));
  await sending;
  const origin = h.coordinator.getSnapshot().sessions.find(s => s.id === a)!;
  assert.ok(isManagedSession(origin));
  assert.equal(origin.lifecycle.requests[0].status, 'failed');
  assert.equal(origin.lifecycle.requests[0].error?.retryable, true);
  assert.doesNotMatch(origin.messages.at(-1)!.text, /private transport details/);
  assert.equal(h.coordinator.getSnapshot().activeSessionId, b);
});

test('malformed transport response becomes retryable failure rather than leaving pending forever', async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  const sending = h.coordinator.send(a, 'Question', preferences, 'Student');
  await tick();
  h.calls[0].resolve({ message: { ...message('broken'), role: 'user' } });
  await sending;
  const session = h.coordinator.getSnapshot().sessions.find(s => s.id === a)!;
  assert.ok(isManagedSession(session));
  assert.equal(session.lifecycle.requests[0].status, 'failed');
  assert.equal(session.lifecycle.requests[0].error?.category, 'malformed');
});

for (const count of [0, 100, 137]) test(`startup, new session and reload preserve a library of ${count} materials`, () => {
  const library = Array.from({ length: count }, (_, i) => ({ id: `material-${String(i).padStart(3, '0')}` })) as StudyMaterial[];
  const h = setup([], [...library].reverse());
  const first = h.coordinator.getSnapshot().sessions[0];
  assert.ok(isManagedSession(first));
  assert.deepEqual(first.sourceScope.selectedMaterialIds, library.slice(0, 100).map(m => m.id));
  assert.equal(h.sources.materials.length, count, 'selection cap must not truncate the material library');
  assert.ok(h.coordinator.saveUnsavedResults());
  const restored = setup(h.disk.sessions, library);
  assert.equal(restored.calls.length, 0);
  assert.deepEqual(restored.coordinator.getSnapshot().sessions.find(s => s.id === first.id)?.sourceScope, first.sourceScope);
  const nextId = restored.coordinator.newSession();
  const next = restored.coordinator.getSnapshot().sessions.find(s => s.id === nextId)!;
  assert.ok(isManagedSession(next));
  assert.equal(next.sourceScope.selectedMaterialIds.length, Math.min(count, 100));
  if (count > 100) {
    // A material outside the initial window remains selectable after making space.
    const selection = [...next.sourceScope.selectedMaterialIds.slice(0, 99), library[136].id];
    restored.coordinator.changeScope(next.id, { version: 1, selectedMaterialIds: selection }, 'grounded_study');
    assert.ok((restored.coordinator.getSnapshot().sessions.find(s => s.id === nextId)?.sourceScope?.selectedMaterialIds as string[]).includes(library[136].id));
  }
});

test('storage retention evicts a successfully retried conversation while preserving unresolved work', async () => {
  const h = setup();
  const a = h.coordinator.getSnapshot().activeSessionId;
  const sending = h.coordinator.send(a, 'Question', preferences, 'Student');
  await tick();
  h.calls[0].resolve({ message: message('failure'), error: { category: 'network', retryable: true } });
  await sending;
  const failed = h.coordinator.getSnapshot().sessions.find(s => s.id === a)!;
  assert.ok(isManagedSession(failed));
  let clock = 0;
  h.dependencies.now = () => new Date(Date.parse(now) + (++clock * 1000)).toISOString();
  for (let i = 0; i < 30; i++) h.coordinator.newSession();
  assert.equal(h.disk.sessions.length, 25);
  assert.ok(h.disk.sessions.some(s => s.id === a), 'unresolved failure must survive pressure');
  const retrying = h.coordinator.retry(a, failed.lifecycle.requests[0].requestId);
  await tick();
  h.calls[1].resolve({ message: message('success') });
  await retrying;
  for (let i = 0; i < 30; i++) h.coordinator.newSession();
  assert.equal(h.disk.sessions.length, 25);
  assert.equal(h.disk.sessions.some(s => s.id === a), false, 'completed retry is eligible for eviction');
});
