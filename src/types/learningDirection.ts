export type AssistanceType = 'explain' | 'step_by_step' | 'hints' | 'check_understanding';

export interface LearningDirectionV1 {
  version: 1;
  revision: number;
  objective: string | null;
  assistance: AssistanceType | null;
  context: string | null;
  explanationAdjustment: string | null;
  updatedAt: string;
  origin: 'explicit';
}

export type DirectionAction =
  | { type: 'replace_objective'; objective: string | null }
  | { type: 'patch'; patch: Partial<Pick<LearningDirectionV1, 'assistance' | 'context' | 'explanationAdjustment'>> }
  | { type: 'clear' };

export interface LearningDirectionPanelProps {
  sessionId: string;
  value: Readonly<LearningDirectionV1>;
  pendingRequestCount: number;
  disabled?: boolean;
  saveError?: string;
  onChange(input: {
    sessionId: string;
    expectedRevision: number;
    action: DirectionAction;
  }): Promise<
    | { ok: true; value: LearningDirectionV1 }
    | { ok: false; reason: 'conflict' | 'validation' | 'storage' | 'deleted'; message: string }
  >;
}
