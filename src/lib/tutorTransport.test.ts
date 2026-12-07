import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { tutorTransport } from './tutorTransport.ts';
import { emptyDirection } from './learningDirection.ts';
import { DEFAULT_TUTOR_PREFERENCES } from './storage.ts';
import type { TutorRequestSnapshotV1 } from '../types/sessionLifecycle.ts';

const snapshot: TutorRequestSnapshotV1 = { version: 1, question: 'Explain this', history: [],
  mode: 'grounded_study', sourceScope: { version: 1, selectedMaterialIds: [] }, materialVersions: [],
  direction: emptyDirection('2026-12-07T10:00:00.000Z'), preferences: DEFAULT_TUTOR_PREFERENCES, studentName: 'Student' };

test('HTTP adapter carries immutable envelope and honors non-retryable server errors', async () => {
  let body: any;
  const result = await tutorTransport(snapshot, [], new AbortController().signal, (async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ error: 'Configuration unavailable', errorCategory: 'auth', canRetry: false }),
      { status: 503, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch);
  assert.deepEqual(body.snapshot, snapshot);
  assert.equal(result.error?.retryable, false);
  assert.equal(result.error?.category, 'auth');
});

test('HTTP adapter rejects general fallback in Grounded Study and non-JSON success', async () => {
  await assert.rejects(tutorTransport(snapshot, [], new AbortController().signal, (async () =>
    new Response(JSON.stringify({ route: 'general', answer: 'Outside answer' }),
      { headers: { 'content-type': 'application/json' } })) as typeof fetch), /Invalid tutor/);
  await assert.rejects(tutorTransport(snapshot, [], new AbortController().signal, (async () =>
    new Response('<html>Proxy response</html>')) as typeof fetch), /Invalid tutor/);
});
