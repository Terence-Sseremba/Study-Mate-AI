import type { LearningDirectionV1 } from './learningDirection.ts';
import type { TutorInteractionMode, TutorMessage, TutorPreferences } from './index.ts';

/** Unknown versions are retained verbatim and make their session read-only. */
export interface UnsupportedSessionExtension {
  version: number;
  [key: string]: unknown;
}

export interface SourceScopeV1 {
  version: 1;
  selectedMaterialIds: string[];
  materialIdFilter?: string;
}

export interface MaterialVersionRef {
  materialId: string;
  contentDigest: string;
}

export interface TutorRequestSnapshotV1 {
  version: 1;
  question: string;
  history: TutorMessage[];
  direction: LearningDirectionV1;
  mode: TutorInteractionMode;
  sourceScope: SourceScopeV1;
  materialVersions: MaterialVersionRef[];
  preferences: TutorPreferences;
  studentName: string;
}

export type TutorRequestStatus = 'pending' | 'succeeded' | 'failed' | 'interrupted' | 'cancelled';

export interface TutorRequestRecordV1 {
  requestId: string;
  turnId: string;
  sessionId: string;
  generation: string;
  attempt: number;
  status: TutorRequestStatus;
  submittedAt: string;
  completedAt?: string;
  userMessageId: string;
  responseMessageId?: string;
  snapshot: TutorRequestSnapshotV1;
  error?: { category: string; retryable: boolean };
}

export interface SessionLifecycleV1 {
  version: 1;
  generation: string;
  requests: TutorRequestRecordV1[];
}
