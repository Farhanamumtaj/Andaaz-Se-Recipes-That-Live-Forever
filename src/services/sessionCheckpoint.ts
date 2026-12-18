import { LanguageCode, ProcessingStageKey } from '../types/recipe';

/**
 * Lightweight client pointer for resuming an active AWS processing session
 * across page refreshes or retries without creating duplicate sessions.
 * Never stores credentials, tokens, or simulated/fallback recipes.
 */

export interface AwsPipelineCheckpoint {
  sessionId: string;
  ownerId: string;
  title: string;
  cookName: string;
  outputLanguage: LanguageCode;
  uploadCompleted: boolean;
  workflowStarted: boolean;
  lastStage?: ProcessingStageKey;
  updatedAt: string;
}

const CHECKPOINT_STORAGE_KEY = 'andaaz_se_active_aws_session_v1';

function getStorage(): Storage | null {
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // ignore unavailable web storage
  }
  return null;
}

export const sessionCheckpoint = {
  load(ownerId: string): AwsPipelineCheckpoint | null {
    const storage = getStorage();
    if (!storage || !ownerId) return null;
    try {
      const raw = storage.getItem(CHECKPOINT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<AwsPipelineCheckpoint>;
      if (!parsed.sessionId || parsed.ownerId !== ownerId) {
        return null;
      }
      return {
        sessionId: parsed.sessionId,
        ownerId: parsed.ownerId,
        title: parsed.title || '',
        cookName: parsed.cookName || '',
        outputLanguage: parsed.outputLanguage || 'en',
        uploadCompleted: Boolean(parsed.uploadCompleted),
        workflowStarted: Boolean(parsed.workflowStarted),
        lastStage: parsed.lastStage,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    } catch {
      return null;
    }
  },

  save(checkpoint: AwsPipelineCheckpoint): void {
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.setItem(CHECKPOINT_STORAGE_KEY, JSON.stringify(checkpoint));
    } catch {
      // ignore storage quota errors
    }
  },

  clear(): void {
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.removeItem(CHECKPOINT_STORAGE_KEY);
    } catch {
      // ignore
    }
  },
};
