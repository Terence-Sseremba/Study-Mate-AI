import type { StudyMaterial, TutorMessage, TutorPreferences, TutorSession } from '../types/index.ts';
import type { LearningDirectionPanelProps } from '../types/learningDirection.ts';
import type { TutorRequestRecordV1, TutorRequestSnapshotV1 } from '../types/sessionLifecycle.ts';
import { addSession, beginRequest, compatibleHistory, createSession, deleteSession, finishRequest,
  hydrateSession, isManagedSession, materialVersions, pruneCompletedSessions, retrySourcesMatch,
  selectSession, updateDirection, updateSessionScope, initialSourceSelection, type SessionStore } from './tutorSessionState.ts';

type TransportResult = { message: TutorMessage; error?: { category: string; retryable: boolean } };
export interface SessionCoordinatorDependencies {
  persist(sessions: TutorSession[]): boolean;
  materials(): StudyMaterial[];
  transport(snapshot: TutorRequestSnapshotV1, materials: StudyMaterial[], signal: AbortSignal): Promise<TransportResult>;
  id(): string;
  now(): string;
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

/** Framework-independent. Constructing/subscribing never persists or dispatches. */
export class TutorSessionCoordinator {
  private current: SessionStore;
  private controllers = new Map<string, AbortController>();
  private listeners = new Set<() => void>();
  private unsaved = false;
  private dependencies: SessionCoordinatorDependencies;

  constructor(sessions: TutorSession[], dependencies: SessionCoordinatorDependencies) {
    this.dependencies = dependencies;
    const now = dependencies.now();
    const recovered = sessions.map(session => hydrateSession(session, now, dependencies.id()));
    if (new Set(recovered.map(s => s.id)).size !== recovered.length) throw new Error('Duplicate saved conversation IDs');
    const fresh = createSession(dependencies.id(), dependencies.id(), now, 'smart_tutor',
      initialSourceSelection(dependencies.materials()));
    this.current = freeze({ activeSessionId: fresh.id, sessions: [...recovered, fresh] });
  }

  getSnapshot = (): SessionStore => this.current;
  hasUnsavedResults = (): boolean => this.unsaved;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: SessionStore): void {
    this.current = freeze(next);
    this.listeners.forEach(listener => listener());
  }

  private persist(next: SessionStore): boolean {
    try { return this.dependencies.persist(structuredClone(next.sessions)); }
    catch { return false; }
  }

  private commit(next: SessionStore, completion = false): void {
    if (next === this.current) return;
    if (this.unsaved && !completion) throw new Error('Save unsaved results before changing saved conversation data');
    const pruned = pruneCompletedSessions(next);
    const saved = this.persist(pruned);
    if (!saved && !completion) throw new Error('Conversation could not be saved; no request was sent');
    this.unsaved = !saved;
    this.publish(pruned);
  }

  saveUnsavedResults(): boolean {
    if (!this.persist(this.current)) return false;
    this.unsaved = false;
    this.publish({ ...this.current });
    return true;
  }

  select(sessionId: string): void { this.publish(selectSession(this.current, sessionId)); }

  /** Reset and New share this operation; old pending conversations remain alive. */
  newSession(): string {
    const session = createSession(this.dependencies.id(), this.dependencies.id(), this.dependencies.now(),
      'smart_tutor', initialSourceSelection(this.dependencies.materials()));
    this.commit(addSession(this.current, session));
    return session.id;
  }

  delete(sessionId: string): void {
    const session = this.current.sessions.find(s => s.id === sessionId);
    if (!session) return;
    const replacement = this.current.activeSessionId === sessionId
      ? createSession(this.dependencies.id(), this.dependencies.id(), this.dependencies.now(),
        'smart_tutor', initialSourceSelection(this.dependencies.materials())) : undefined;
    this.commit(deleteSession(this.current, sessionId, replacement));
    if (isManagedSession(session)) session.lifecycle.requests.forEach(request => this.controllers.get(request.requestId)?.abort());
  }

  changeDirection: LearningDirectionPanelProps['onChange'] = async input => {
    const session = this.current.sessions.find(s => s.id === input.sessionId);
    if (!session) return { ok: false, reason: 'deleted', message: 'Conversation was deleted.' };
    if (!isManagedSession(session)) return { ok: false, reason: 'validation', message: 'Conversation is read-only.' };
    if (session.learningDirection.revision !== input.expectedRevision)
      return { ok: false, reason: 'conflict', message: 'Learning direction changed. Reload and reapply your edit.' };
    let next: SessionStore;
    try { next = updateDirection(this.current, input.sessionId, input.expectedRevision, input.action, this.dependencies.now()); }
    catch { return { ok: false, reason: 'validation', message: 'Invalid learning direction update.' }; }
    try { this.commit(next); }
    catch { return { ok: false, reason: 'storage', message: 'Learning direction could not be saved.' }; }
    const updated = this.current.sessions.find(s => s.id === input.sessionId)!;
    if (!isManagedSession(updated)) throw new Error('Invalid committed session');
    return { ok: true, value: updated.learningDirection };
  };

  changeScope(sessionId: string, scope: Parameters<typeof updateSessionScope>[2],
    mode: Parameters<typeof updateSessionScope>[3]): void {
    this.commit(updateSessionScope(this.current, sessionId, scope, mode, this.dependencies.now()));
  }

  async send(sessionId: string, question: string, preferences: TutorPreferences, studentName: string): Promise<void> {
    const session = this.current.sessions.find(s => s.id === sessionId);
    if (!session || !isManagedSession(session)) throw new Error('Conversation is unavailable or read-only');
    // Clone before asynchronous hashing; neither preferences nor source contents may drift.
    const materials = structuredClone(this.dependencies.materials());
    const configuration = structuredClone({ question: question.trim(), mode: session.interactionMode,
      direction: session.learningDirection, sourceScope: session.sourceScope, preferences, studentName });
    const versions = await materialVersions(materials, configuration.sourceScope);
    const snapshot: TutorRequestSnapshotV1 = { version: 1, ...configuration, materialVersions: versions,
      history: compatibleHistory(session.messages, { ...configuration, materialVersions: versions }) };
    const requestId = this.dependencies.id();
    const next = beginRequest(this.current, sessionId, { requestId, turnId: this.dependencies.id(),
      userMessageId: this.dependencies.id(), now: this.dependencies.now(), snapshot });
    this.commit(next); // durable pending record is written before network dispatch
    await this.dispatch(sessionId, requestId, materials);
  }

  async retry(sessionId: string, requestId: string): Promise<void> {
    const session = this.current.sessions.find(s => s.id === sessionId);
    if (!session || !isManagedSession(session)) throw new Error('Conversation is unavailable or read-only');
    const previous = session.lifecycle.requests.find(r => r.requestId === requestId);
    if (!previous) throw new Error('Request no longer exists');
    const materials = structuredClone(this.dependencies.materials());
    const versions = await materialVersions(materials, previous.snapshot.sourceScope);
    if (!retrySourcesMatch(previous.snapshot, versions)) throw new Error('Sources changed; submit a new question with current sources');
    const nextRequestId = this.dependencies.id();
    const next = beginRequest(this.current, sessionId, { requestId: nextRequestId, turnId: previous.turnId,
      userMessageId: previous.userMessageId, now: this.dependencies.now(), snapshot: previous.snapshot, retryOf: requestId });
    this.commit(next);
    await this.dispatch(sessionId, nextRequestId, materials);
  }

  private async dispatch(sessionId: string, requestId: string, materials: StudyMaterial[]): Promise<void> {
    const session = this.current.sessions.find(s => s.id === sessionId);
    if (!session || !isManagedSession(session)) return;
    const request = session.lifecycle.requests.find(r => r.requestId === requestId)!;
    const controller = new AbortController();
    this.controllers.set(requestId, controller);
    let result: TransportResult;
    try {
      // Expose only the snapshotted selected sources to the transport.
      const selected = new Set(request.snapshot.sourceScope.selectedMaterialIds);
      result = await this.dependencies.transport(structuredClone(request.snapshot), materials.filter(m => selected.has(m.id)), controller.signal);
    } catch {
      result = { message: { id: this.dependencies.id(), role: 'assistant',
        text: 'The tutor request could not be completed. You can retry this conversation.',
        timestamp: this.dependencies.now(), isGroundingVerified: false, route: 'error' },
        error: { category: 'transport', retryable: true } };
    } finally { this.controllers.delete(requestId); }
    this.complete(sessionId, request, result);
  }

  private complete(sessionId: string, request: TutorRequestRecordV1, result: TransportResult): void {
    let next: SessionStore;
    try {
      next = finishRequest(this.current, sessionId, request.generation, request.requestId,
        result.message, this.dependencies.now(), result.error);
    } catch {
      next = finishRequest(this.current, sessionId, request.generation, request.requestId, {
        id: this.dependencies.id(), role: 'assistant', text: 'The tutor returned an invalid response. Please retry.',
        timestamp: this.dependencies.now(), isGroundingVerified: false, route: 'error',
      }, this.dependencies.now(), { category: 'malformed', retryable: true });
    }
    this.commit(next, true); // preserve unsaved completion in memory if storage is full
  }
}
