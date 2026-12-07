import type { TutorMessage, StudyMaterial } from '../types/index.ts';
import type { TutorRequestSnapshotV1 } from '../types/sessionLifecycle.ts';

/** No session state is read here: every request uses its captured snapshot. */
export async function tutorTransport(snapshot: TutorRequestSnapshotV1, materials: StudyMaterial[],
  signal: AbortSignal, transport: typeof fetch = fetch) {
  const response = await transport('/api/tutor/chat', { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ snapshot, materials }) });
  const json = (response.headers.get('content-type') || '').includes('application/json');
  const data = json ? await response.json() : null;
  const base: TutorMessage = { id: crypto.randomUUID(), role: 'assistant', text: '',
    timestamp: new Date().toISOString(), isGroundingVerified: false, interactionMode: snapshot.mode };
  if (!response.ok) return { message: { ...base, route: 'error' as const,
    text: typeof data?.error === 'string' ? data.error : 'The tutor service could not complete this request.' },
    error: { category: typeof data?.errorCategory === 'string' ? data.errorCategory : `http_${response.status}`,
      retryable: typeof data?.canRetry === 'boolean' ? data.canRetry : ![400, 401, 403, 404, 405].includes(response.status) } };
  if (!json || !data || !['grounded', 'general', 'insufficient'].includes(data.route) ||
    typeof (data.answer ?? data.text) !== 'string' || !(data.answer ?? data.text).trim() ||
    (snapshot.mode === 'grounded_study' && data.route === 'general')) throw new Error('Invalid tutor response');
  return { message: { ...base, text: data.answer ?? data.text, route: data.route,
    citations: Array.isArray(data.citations) ? data.citations : [],
    isGroundingVerified: data.isGroundingVerified === true, sourceLabel: data.sourceLabel,
    modelUsed: data.model, isSimulated: Boolean(data.isSimulated) } as TutorMessage };
}
