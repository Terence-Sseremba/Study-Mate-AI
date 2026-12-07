import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { StudyMaterial, TutorPreferences } from '../types/index.ts';
import type { LearningDirectionPanelProps } from '../types/learningDirection.ts';
import { TutorSessionCoordinator } from '../lib/tutorSessionCoordinator.ts';
import { emptyDirection } from '../lib/learningDirection.ts';
import { isManagedSession } from '../lib/tutorSessionState.ts';
import { getStoredSessionsStrict, setStoredSessions } from '../lib/storage.ts';
import { tutorTransport } from '../lib/tutorTransport.ts';

export function useTutorSessions(materials: StudyMaterial[], preferences: TutorPreferences, studentName: string) {
  const materialsRef = useRef(materials);
  materialsRef.current = materials;
  const [error, setError] = useState<string | null>(null);
  const [bootstrap] = useState(() => {
    const dependencies = { persist: setStoredSessions, materials: () => materialsRef.current,
      transport: tutorTransport, id: () => crypto.randomUUID(), now: () => new Date().toISOString() };
    try { return { coordinator: new TutorSessionCoordinator(getStoredSessionsStrict(), dependencies), error: null as string | null }; }
    catch { return { coordinator: new TutorSessionCoordinator([], { ...dependencies, persist: () => false }),
      error: 'Saved conversations could not be read. Storage has been preserved; conversation changes are disabled.' }; }
  });
  const { coordinator } = bootstrap;
  const state = useSyncExternalStore(coordinator.subscribe, coordinator.getSnapshot);
  const active = state.sessions.find(s => s.id === state.activeSessionId)!;
  const writable = !bootstrap.error && isManagedSession(active);
  const requests = isManagedSession(active) ? active.lifecycle.requests : [];
  const pending = requests.some(r => r.status === 'pending');
  const recovered = useRef(false);
  useEffect(() => {
    if (recovered.current || bootstrap.error) return;
    recovered.current = true;
    // Idempotent persistence only; never dispatch from an effect (including StrictMode).
    if (!coordinator.saveUnsavedResults()) setError('Recovered conversations could not be saved. Please retry saving.');
  }, [bootstrap, coordinator]);

  const act = (action: () => void) => {
    try { action(); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Conversation update failed.'); }
  };
  const send = async (question: string) => {
    try { await coordinator.send(active.id, question, preferences, studentName); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Question could not be sent.'); throw e; }
  };
  const directionPanelProps: LearningDirectionPanelProps = {
    sessionId: active.id,
    value: isManagedSession(active) ? active.learningDirection : emptyDirection(active.updatedAt),
    pendingRequestCount: pending ? 1 : 0, disabled: !writable, saveError: error || undefined,
    onChange: coordinator.changeDirection,
  };
  return { state, active, coordinator, requests, pending, writable, send, act, directionPanelProps,
    error: bootstrap.error || error,
    unsaved: coordinator.hasUnsavedResults(),
    retrySave: () => act(() => { if (!coordinator.saveUnsavedResults()) throw new Error('Conversations could not be saved.'); }),
  };
}
