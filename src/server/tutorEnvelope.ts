import type { StudyMaterial } from '../types/index.ts';
import { isRequestSnapshot, isTutorPreferences, materialVersions, retrySourcesMatch } from '../lib/tutorSessionState.ts';
import { keysOnly, record } from '../lib/learningDirection.ts';

/** New snapshots fail closed; the existing request shape remains supported. */
export async function validateTutorEnvelope(raw: unknown): Promise<Record<string, any>> {
  if (!record(raw)) throw new Error('Invalid request');
  const materials = raw.materials ?? [];
  if (!Array.isArray(materials) || materials.length > 100 || materials.some(m => !record(m) ||
    typeof m.id !== 'string' || typeof m.title !== 'string' || !Array.isArray(m.chunks) ||
    m.chunks.some(c => !record(c) || typeof c.id !== 'string' || typeof c.extractedText !== 'string')))
    throw new Error('Invalid materials');
  if ('snapshot' in raw) {
    if (!keysOnly(raw, ['snapshot', 'materials']) || !isRequestSnapshot(raw.snapshot)) throw new Error('Invalid snapshot');
    const snapshot = raw.snapshot;
    if (materials.length !== snapshot.materialVersions.length ||
      !retrySourcesMatch(snapshot, await materialVersions(materials as StudyMaterial[], snapshot.sourceScope)))
      throw new Error('Source content changed');
    return { question: snapshot.question, mode: snapshot.mode, interactionMode: snapshot.mode,
      materialId: snapshot.sourceScope.materialIdFilter, selectedMaterialIds: snapshot.sourceScope.selectedMaterialIds,
      materials, preferences: snapshot.preferences, studentName: snapshot.studentName,
      history: snapshot.history, learningDirection: snapshot.direction };
  }
  const question = raw.question || raw.query || raw.userMessage;
  const mode = raw.mode || raw.interactionMode || raw.tutorMode || 'smart_tutor';
  if (typeof question !== 'string' || !question.trim() || question.length > 4000 ||
    !['smart_tutor', 'grounded_study', 'Grounded Study', 'Grounded Only'].includes(String(mode)) ||
    (raw.preferences !== undefined && !isTutorPreferences(raw.preferences)) ||
    (raw.selectedMaterialIds !== undefined && (!Array.isArray(raw.selectedMaterialIds) ||
      !raw.selectedMaterialIds.every(id => typeof id === 'string'))) ||
    (raw.materialId !== undefined && typeof raw.materialId !== 'string') ||
    raw.learningDirection !== undefined) throw new Error('Invalid legacy request');
  return raw;
}
