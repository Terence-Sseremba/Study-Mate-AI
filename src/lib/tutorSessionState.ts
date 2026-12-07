import type { StudyMaterial, TutorInteractionMode, TutorMessage, TutorPreferences, TutorSession } from '../types/index.ts';
import type { DirectionAction, LearningDirectionV1 } from '../types/learningDirection.ts';
import type { MaterialVersionRef, SessionLifecycleV1, SourceScopeV1,
  TutorRequestRecordV1, TutorRequestSnapshotV1 } from '../types/sessionLifecycle.ts';
import { applyDirectionAction, emptyDirection, isLearningDirection, keysOnly, record, validTimestamp } from './learningDirection.ts';

export interface SessionStore {
  activeSessionId: string;
  sessions: TutorSession[];
}

export interface ManagedTutorSession extends TutorSession {
  interactionMode: TutorInteractionMode;
  learningDirection: LearningDirectionV1;
  sourceScope: SourceScopeV1;
  lifecycle: SessionLifecycleV1;
}

const mode = (v: unknown): v is TutorInteractionMode => v === 'smart_tutor' || v === 'grounded_study';
const id = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const clone = <T>(value: T): T => structuredClone(value);
export const MAX_SELECTED_SOURCES = 100;

/** Bound the default selection, never the learner's material library. */
export function initialSourceSelection(materials: StudyMaterial[]): string[] {
  return [...new Set(materials.map(material => material.id).filter(id))].sort().slice(0, MAX_SELECTED_SOURCES);
}

export function isSourceScope(v: unknown): v is SourceScopeV1 {
  return record(v) && keysOnly(v, ['version', 'selectedMaterialIds', 'materialIdFilter']) &&
    v.version === 1 && Array.isArray(v.selectedMaterialIds) && v.selectedMaterialIds.length <= MAX_SELECTED_SOURCES &&
    v.selectedMaterialIds.every(id) && new Set(v.selectedMaterialIds).size === v.selectedMaterialIds.length &&
    (v.materialIdFilter === undefined || (id(v.materialIdFilter) && v.selectedMaterialIds.includes(v.materialIdFilter)));
}

export function isTutorPreferences(v: unknown): v is TutorPreferences {
  return record(v) && keysOnly(v, ['teachingApproach', 'difficultyLevel', 'interactionStyle',
    'explanationLength', 'enableKnowledgeChecks', 'customInstructions']) &&
    ['socratic', 'step_by_step', 'direct'].includes(String(v.teachingApproach)) &&
    ['beginner', 'intermediate', 'advanced'].includes(String(v.difficultyLevel)) &&
    ['gentle', 'balanced', 'rigorous'].includes(String(v.interactionStyle)) &&
    ['concise', 'detailed'].includes(String(v.explanationLength)) &&
    typeof v.enableKnowledgeChecks === 'boolean' && typeof v.customInstructions === 'string' &&
    v.customInstructions.length <= 1000;
}

function isMessage(v: unknown): v is TutorMessage {
  return record(v) && id(v.id) && ['user', 'assistant', 'system'].includes(String(v.role)) &&
    typeof v.text === 'string' && validTimestamp(v.timestamp) && typeof v.isGroundingVerified === 'boolean';
}

export function sourceSignature(scope: SourceScopeV1, versions: MaterialVersionRef[]): string {
  return JSON.stringify([scope.materialIdFilter || null, [...scope.selectedMaterialIds].sort(),
    [...versions].sort((a, b) => a.materialId.localeCompare(b.materialId))
      .map(ref => [ref.materialId, ref.contentDigest])]);
}

export function isRequestSnapshot(v: unknown): v is TutorRequestSnapshotV1 {
  if (!record(v) || !keysOnly(v, ['version', 'question', 'history', 'direction', 'mode', 'sourceScope',
    'materialVersions', 'preferences', 'studentName']) || v.version !== 1 ||
    typeof v.question !== 'string' || !v.question.trim() || v.question.length > 4000 ||
    !mode(v.mode) || !isLearningDirection(v.direction) || !isSourceScope(v.sourceScope) ||
    !isTutorPreferences(v.preferences) || typeof v.studentName !== 'string' || v.studentName.length > 200 ||
    !Array.isArray(v.materialVersions) || v.materialVersions.length > 100 ||
    !v.materialVersions.every(ref => record(ref) && keysOnly(ref, ['materialId', 'contentDigest']) &&
      id(ref.materialId) && typeof ref.contentDigest === 'string' && /^[a-f0-9]{64}$/.test(ref.contentDigest)) ||
    !Array.isArray(v.history) || v.history.length > 30) return false;
  const versions = v.materialVersions as MaterialVersionRef[];
  const versionIds = versions.map(ref => ref.materialId);
  if (new Set(versionIds).size !== versionIds.length ||
    versionIds.length !== v.sourceScope.selectedMaterialIds.length ||
    !v.sourceScope.selectedMaterialIds.every(materialId => versionIds.includes(materialId))) return false;
  const signature = sourceSignature(v.sourceScope, versions);
  return v.history.every(message => isMessage(message) && message.role !== 'system' &&
    !message.errorState && message.text.length <= 4000 &&
    message.requestScope?.mode === v.mode &&
    message.requestScope?.directionRevision === (v.direction as LearningDirectionV1).revision &&
    message.requestScope?.sourceSignature === signature) &&
    v.history.reduce((n, message) => n + message.text.length, v.question.length) <= 24000;
}

function isRequest(v: unknown, sessionId: string, generation: string): v is TutorRequestRecordV1 {
  return record(v) && keysOnly(v, ['requestId', 'turnId', 'sessionId', 'generation', 'attempt', 'status',
    'submittedAt', 'completedAt', 'userMessageId', 'responseMessageId', 'snapshot', 'error']) &&
    id(v.requestId) && id(v.turnId) && v.sessionId === sessionId && v.generation === generation &&
    Number.isSafeInteger(v.attempt) && Number(v.attempt) >= 1 &&
    ['pending', 'succeeded', 'failed', 'interrupted', 'cancelled'].includes(String(v.status)) &&
    validTimestamp(v.submittedAt) && (v.completedAt === undefined || validTimestamp(v.completedAt)) &&
    id(v.userMessageId) && (v.responseMessageId === undefined || id(v.responseMessageId)) &&
    isRequestSnapshot(v.snapshot) && (v.error === undefined || (record(v.error) &&
      keysOnly(v.error, ['category', 'retryable']) && id(v.error.category) && typeof v.error.retryable === 'boolean'));
}

export function isManagedSession(session: TutorSession): session is ManagedTutorSession {
  const lifecycle = session.lifecycle;
  return mode(session.interactionMode) && isLearningDirection(session.learningDirection) &&
    isSourceScope(session.sourceScope) && record(lifecycle) &&
    keysOnly(lifecycle, ['version', 'generation', 'requests']) && lifecycle.version === 1 && id(lifecycle.generation) &&
    Array.isArray(lifecycle.requests) && lifecycle.requests.every(r => isRequest(r, session.id, String(lifecycle.generation))) &&
    new Set(lifecycle.requests.map(r => r.requestId)).size === lifecycle.requests.length &&
    lifecycle.requests.filter(r => r.status === 'pending').length <= 1 &&
    lifecycle.requests.every((request, index, requests) => {
      const prior = requests.slice(0, index).filter(r => r.turnId === request.turnId).at(-1);
      return session.messages.some(m => m.id === request.userMessageId && m.role === 'user' && m.text === request.snapshot.question) &&
        (!request.responseMessageId || session.messages.some(m => m.id === request.responseMessageId && m.role === 'assistant') ||
          requests.slice(index + 1).some(r => r.turnId === request.turnId)) &&
        request.attempt === (prior ? prior.attempt + 1 : 1) &&
        (!prior || (prior.userMessageId === request.userMessageId && prior.status !== 'pending' &&
          JSON.stringify(prior.snapshot) === JSON.stringify(request.snapshot)));
    });
}

/** Invalid/future extensions remain intact, but cannot be edited or dispatched. */
export function hydrateSession(raw: unknown, now: string, generation: string): TutorSession {
  if (!record(raw) || !id(raw.id) || typeof raw.title !== 'string' || !validTimestamp(raw.createdAt) ||
    !validTimestamp(raw.updatedAt) || !Array.isArray(raw.messages) || !raw.messages.every(isMessage))
    throw new Error('Invalid saved conversation; original storage must be preserved');
  if (!id(generation) || !validTimestamp(now)) throw new Error('Invalid session initialization');
  const session = clone(raw) as unknown as TutorSession;
  // Do not reinterpret or rewrite any unknown version, including version 0.
  if (['learningDirection', 'sourceScope', 'lifecycle'].some(key =>
    raw[key] !== undefined && (!record(raw[key]) || raw[key].version !== 1))) return session;
  session.interactionMode ??= mode(session.mode) ? session.mode : 'smart_tutor';
  session.learningDirection ??= emptyDirection(now);
  session.sourceScope ??= { version: 1, selectedMaterialIds: [] };
  session.lifecycle ??= { version: 1, generation, requests: [] };
  if (!isManagedSession(session)) return clone(raw) as unknown as TutorSession;
  session.lifecycle.requests = session.lifecycle.requests.map(request => request.status === 'pending'
    ? { ...request, status: 'interrupted', completedAt: now, error: { category: 'interrupted', retryable: true } }
    : request);
  return session;
}

export function createSession(sessionId: string, generation: string, now: string,
  interactionMode: TutorInteractionMode = 'smart_tutor', selectedMaterialIds: string[] = []): ManagedTutorSession {
  if (!id(sessionId) || !id(generation) || !mode(interactionMode) || !validTimestamp(now)) throw new Error('Invalid new session');
  const sourceScope: SourceScopeV1 = { version: 1, selectedMaterialIds: [...selectedMaterialIds].sort() };
  if (!isSourceScope(sourceScope)) throw new Error('Invalid source selection');
  return { id: sessionId, title: 'Study Conversation', createdAt: now, updatedAt: now, messages: [],
    interactionMode, sourceScope, learningDirection: emptyDirection(now),
    lifecycle: { version: 1, generation, requests: [] } };
}

function writable(store: SessionStore, sessionId: string): ManagedTutorSession {
  const session = store.sessions.find(s => s.id === sessionId);
  if (!session) throw new Error('Conversation was deleted');
  if (!isManagedSession(session)) throw new Error('Conversation extension is unsupported or invalid; read-only');
  return session;
}

function replace(store: SessionStore, session: TutorSession): SessionStore {
  return { ...store, sessions: store.sessions.map(s => s.id === session.id ? session : s) };
}

export function selectSession(store: SessionStore, sessionId: string): SessionStore {
  if (!store.sessions.some(s => s.id === sessionId)) throw new Error('Conversation was deleted');
  return { ...store, activeSessionId: sessionId };
}

export function addSession(store: SessionStore, session: ManagedTutorSession): SessionStore {
  if (!isManagedSession(session) || store.sessions.some(s => s.id === session.id)) throw new Error('Invalid or duplicate conversation');
  return { activeSessionId: session.id, sessions: [...store.sessions, clone(session)] };
}

export function deleteSession(store: SessionStore, sessionId: string, replacement?: ManagedTutorSession): SessionStore {
  const remaining = store.sessions.filter(s => s.id !== sessionId);
  if (store.activeSessionId !== sessionId) return { ...store, sessions: remaining };
  if (replacement) {
    if (replacement.id === sessionId || remaining.some(s => s.id === replacement.id) || !isManagedSession(replacement))
      throw new Error('Invalid replacement conversation');
    return { activeSessionId: replacement.id, sessions: [...remaining, clone(replacement)] };
  }
  if (!remaining.length) throw new Error('Deleting the last conversation requires a fresh replacement');
  return { activeSessionId: remaining[0].id, sessions: remaining };
}

export function updateDirection(store: SessionStore, sessionId: string, expectedRevision: number,
  action: DirectionAction, now: string): SessionStore {
  const session = writable(store, sessionId);
  return replace(store, { ...session, updatedAt: now,
    learningDirection: applyDirectionAction(session.learningDirection, expectedRevision, action, now) });
}

export function updateSessionScope(store: SessionStore, sessionId: string, scope: SourceScopeV1,
  interactionMode: TutorInteractionMode, now: string): SessionStore {
  const session = writable(store, sessionId);
  if (!isSourceScope(scope) || !mode(interactionMode) || !validTimestamp(now)) throw new Error('Invalid session scope');
  const normalizedScope = { ...scope, selectedMaterialIds: [...scope.selectedMaterialIds].sort() };
  if (JSON.stringify(normalizedScope) === JSON.stringify(session.sourceScope) && interactionMode === session.interactionMode) return store;
  const learningDirection = applyDirectionAction(session.learningDirection, session.learningDirection.revision,
    { type: 'patch', patch: { context: null, explanationAdjustment: null } }, now);
  return replace(store, { ...session, sourceScope: normalizedScope, interactionMode, learningDirection, updatedAt: now });
}

export function compatibleHistory(messages: TutorMessage[], snapshot: Pick<TutorRequestSnapshotV1,
  'mode' | 'direction' | 'sourceScope' | 'materialVersions' | 'question'>): TutorMessage[] {
  const signature = sourceSignature(snapshot.sourceScope, snapshot.materialVersions);
  const candidates = messages.filter(m => !m.errorState && (m.role === 'user' || m.role === 'assistant') &&
    m.requestScope?.mode === snapshot.mode && m.requestScope?.directionRevision === snapshot.direction.revision &&
    m.requestScope?.sourceSignature === signature).slice(-30);
  let remaining = 24000 - snapshot.question.length;
  const history: TutorMessage[] = [];
  for (let i = candidates.length - 1; i >= 0; i--) {
    const message = { ...candidates[i], text: candidates[i].text.slice(0, 4000) };
    if (message.text.length > remaining) break;
    history.unshift(message);
    remaining -= message.text.length;
  }
  return clone(history);
}

export async function materialVersions(materials: StudyMaterial[], scope: SourceScopeV1): Promise<MaterialVersionRef[]> {
  if (!isSourceScope(scope)) throw new Error('Invalid source scope');
  return Promise.all([...scope.selectedMaterialIds].sort().map(async materialId => {
    const material = materials.find(m => m.id === materialId);
    if (!material) throw new Error('A selected source is no longer available');
    const bytes = new TextEncoder().encode(JSON.stringify(material));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return { materialId, contentDigest: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') };
  }));
}

export function retrySourcesMatch(snapshot: TutorRequestSnapshotV1, versions: MaterialVersionRef[]): boolean {
  return sourceSignature(snapshot.sourceScope, versions) === sourceSignature(snapshot.sourceScope, snapshot.materialVersions);
}

/** IDs/times are injected by the coordinator; transitions have no clocks or side effects. */
export function beginRequest(store: SessionStore, sessionId: string, input: {
  requestId: string; turnId: string; userMessageId: string; now: string; snapshot: TutorRequestSnapshotV1;
  retryOf?: string;
}): SessionStore {
  const session = writable(store, sessionId);
  if (!id(input.requestId) || !id(input.turnId) || !id(input.userMessageId) || !validTimestamp(input.now) ||
    !isRequestSnapshot(input.snapshot)) throw new Error('Invalid request snapshot');
  if (store.sessions.some(s => isManagedSession(s) && s.lifecycle.requests.some(r => r.requestId === input.requestId)))
    throw new Error('Duplicate request ID');
  if (session.lifecycle.requests.some(r => r.status === 'pending')) throw new Error('Conversation already has a pending request');
  let previous: TutorRequestRecordV1 | undefined;
  if (input.retryOf) {
    previous = session.lifecycle.requests.at(-1);
    if (!previous || previous.requestId !== input.retryOf || !['failed', 'interrupted'].includes(previous.status) ||
      previous.error?.retryable !== true || previous.turnId !== input.turnId ||
      previous.userMessageId !== input.userMessageId || JSON.stringify(previous.snapshot) !== JSON.stringify(input.snapshot))
      throw new Error('Retry must use the latest unresolved turn and its original snapshot');
  } else {
    if (session.lifecycle.requests.some(r => r.turnId === input.turnId) || session.messages.some(m => m.id === input.userMessageId))
      throw new Error('Duplicate turn or message ID');
    if (JSON.stringify(input.snapshot.direction) !== JSON.stringify(session.learningDirection) || input.snapshot.mode !== session.interactionMode ||
      sourceSignature(input.snapshot.sourceScope, []) !== sourceSignature(session.sourceScope, []))
      throw new Error('Session configuration changed before dispatch');
    if (JSON.stringify(input.snapshot.history) !== JSON.stringify(compatibleHistory(session.messages, input.snapshot)))
      throw new Error('Request history is stale or incompatible');
  }
  const snapshot = clone(input.snapshot);
  const request: TutorRequestRecordV1 = { requestId: input.requestId, turnId: input.turnId, sessionId,
    generation: session.lifecycle.generation, attempt: previous ? previous.attempt + 1 : 1,
    status: 'pending', submittedAt: input.now, userMessageId: input.userMessageId, snapshot };
  const user: TutorMessage = { id: input.userMessageId, role: 'user', text: snapshot.question,
    timestamp: input.now, isGroundingVerified: false, interactionMode: snapshot.mode,
    requestScope: { mode: snapshot.mode, directionRevision: snapshot.direction.revision,
      sourceSignature: sourceSignature(snapshot.sourceScope, snapshot.materialVersions) } };
  return replace(store, { ...session, updatedAt: input.now,
    title: session.messages.some(m => m.role === 'user') ? session.title : snapshot.question.slice(0, 60),
    messages: previous ? session.messages.filter(m => m.id !== previous.responseMessageId) : [...session.messages, user],
    lifecycle: { ...session.lifecycle, requests: [...session.lifecycle.requests, request] } });
}

export function finishRequest(store: SessionStore, sessionId: string, generation: string, requestId: string,
  message: TutorMessage, now: string, error?: { category: string; retryable: boolean }): SessionStore {
  const session = store.sessions.find(s => s.id === sessionId);
  // Missing/deleted/unknown sessions and superseded callbacks can never recreate a conversation.
  if (!session || !isManagedSession(session) || session.lifecycle.generation !== generation) return store;
  const request = session.lifecycle.requests.find(r => r.requestId === requestId);
  if (!request || request.status !== 'pending' ||
    session.lifecycle.requests.filter(r => r.turnId === request.turnId).at(-1)?.requestId !== requestId) return store;
  if (!isMessage(message) || message.role !== 'assistant' || !validTimestamp(now) ||
    session.messages.some(m => m.id === message.id) || (error && (!id(error.category) || typeof error.retryable !== 'boolean')))
    throw new Error('Invalid response');
  const response: TutorMessage = { ...clone(message), interactionMode: request.snapshot.mode,
    errorState: Boolean(error), canRetry: error?.retryable,
    requestScope: { mode: request.snapshot.mode, directionRevision: request.snapshot.direction.revision,
      sourceSignature: sourceSignature(request.snapshot.sourceScope, request.snapshot.materialVersions) } };
  return replace(store, { ...session, updatedAt: now, messages: [...session.messages, response],
    lifecycle: { ...session.lifecycle, requests: session.lifecycle.requests.map(r => r.requestId === requestId
      ? { ...r, status: error ? 'failed' : 'succeeded', completedAt: now, responseMessageId: response.id, error } : r) } });
}

export function pruneCompletedSessions(store: SessionStore, limit = 25): SessionStore {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid retention limit');
  const pinned = store.sessions.filter(s => {
    if (s.id === store.activeSessionId || !isManagedSession(s)) return true;
    // A completed retry supersedes earlier failures for the same logical turn.
    // Failures on other turns remain unresolved and keep their protection.
    const latestByTurn = new Map<string, TutorRequestRecordV1>();
    for (const request of s.lifecycle.requests) latestByTurn.set(request.turnId, request);
    return [...latestByTurn.values()].some(r => r.status === 'pending' || r.status === 'interrupted' ||
      (r.status === 'failed' && r.error?.retryable));
  });
  const pinnedIds = new Set(pinned.map(s => s.id));
  const eligible = store.sessions.filter(s => !pinnedIds.has(s.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, Math.max(0, limit - pinned.length));
  const keep = new Set([...pinned, ...eligible].map(s => s.id));
  return { ...store, sessions: store.sessions.filter(s => keep.has(s.id)) };
}
