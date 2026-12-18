import { awsConfig } from '../config/awsConfig';
import { createSampleRecipes } from '../data/sampleRecipes';
import {
  AuthMode,
  ProcessingStageKey,
  Recipe,
  VideoDraftInput,
} from '../types/recipe';
import {
  ApiRequestError,
  AuthSessionExpiredError,
  AwsNotConfiguredError,
  isAwsApiConfigured,
} from './apiClient';
import { awsRecipeService, S3UploadError } from './awsRecipeService';
import { AwsPipelineCheckpoint } from './sessionCheckpoint';

/**
 * AI Pipeline Service
 * - Cognito / Production mode: executes real multi-session AWS S3 presigned upload +
 *   Step Functions (ECS Fargate FFmpeg + Transcribe + Bedrock Nova Lite + Translate) pipeline.
 *   Never falls back to demo/mock recipes if AWS fails.
 * - Explicit Development Demo Mode: available ONLY when VITE_ENABLE_DEMO_MODE=true
 *   and explicitly selected by the user.
 */

export const PROCESSING_STAGES: ProcessingStageKey[] = [
  'video_uploaded',
  'audio_transcription',
  'visual_frame_analysis',
  'ingredient_identification',
  'cooking_action_recognition',
  'speech_action_sync',
  'recipe_generation',
];

export class PipelineTerminalFailureError extends Error {
  readonly sessionId: string;
  readonly isTerminalWorkflowFailure = true;

  constructor(sessionId: string, message: string) {
    super(message);
    this.name = 'PipelineTerminalFailureError';
    this.sessionId = sessionId;
  }
}

export async function checkServerAiHealth(): Promise<{
  aiConfigured: boolean;
  awsConfigured: boolean;
}> {
  const awsConfigured = isAwsApiConfigured();
  return {
    aiConfigured: awsConfigured,
    awsConfigured,
  };
}

function buildSimulatedRecipeFromDraft(draft: VideoDraftInput, ownerId: string): Recipe {
  const samples = createSampleRecipes(ownerId);
  const templateMap: Record<NonNullable<VideoDraftInput['useSampleScenario']>, Recipe> = {
    gajar_halwa: samples[0],
    paati_rasam: samples[1],
    dal_tadka: samples[2],
  };

  const chosenTemplate =
    (draft.useSampleScenario && templateMap[draft.useSampleScenario]) || samples[0];

  const now = new Date().toISOString();
  const customTitle = draft.title.trim();

  return {
    ...chosenTemplate,
    id: `recipe-${Date.now()}`,
    title: customTitle
      ? {
          en: customTitle,
          ta: `${customTitle} · ${chosenTemplate.title.ta}`,
          hi: `${customTitle} · ${chosenTemplate.title.hi}`,
        }
      : chosenTemplate.title,
    cookName: draft.cookName.trim() || chosenTemplate.cookName,
    category: chosenTemplate.category,
    spokenLanguage: chosenTemplate.spokenLanguage,
    defaultRecipeLanguage: draft.outputLanguage,
    videoUrl: draft.videoPreviewUrl,
    videoFileName: draft.videoFileName || chosenTemplate.videoFileName,
    durationSeconds: draft.durationSeconds || chosenTemplate.durationSeconds,
    isFavorite: false,
    isSample: true,
    analysisSource: 'simulated_demo',
    createdAt: now,
    updatedAt: now,
    ownerId,
  } as Recipe;
}

export interface PipelineCallbacks {
  onStageProgress: (stage: ProcessingStageKey) => void;
  onUploadProgress?: (percent: number) => void;
  onStatusDetail?: (detail: string) => void;
  onCheckpoint?: (checkpoint: AwsPipelineCheckpoint) => void;
  isCancelled?: () => boolean;
}

export interface PipelineRunOptions {
  checkpoint?: AwsPipelineCheckpoint | null;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  maxPollMs?: number;
}

function assertNotCancelled(callbacks: PipelineCallbacks, signal?: AbortSignal): void {
  if (signal?.aborted || callbacks.isCancelled?.()) {
    throw new Error('Cancelled');
  }
}

async function waitWithCancellation(
  ms: number,
  callbacks: PipelineCallbacks,
  signal?: AbortSignal
): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted || callbacks.isCancelled?.()) {
      reject(new Error('Cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function pollStatusUntilComplete(
  sessionId: string,
  callbacks: PipelineCallbacks,
  options: {
    signal?: AbortSignal;
    pollIntervalMs?: number;
    maxPollMs?: number;
    checkpoint?: AwsPipelineCheckpoint;
  } = {}
): Promise<Recipe> {
  const {
    signal,
    pollIntervalMs = 3000,
    maxPollMs = 15 * 60 * 1000,
    checkpoint,
  } = options;
  const startedAt = Date.now();
  let transientFailures = 0;

  while (true) {
    assertNotCancelled(callbacks, signal);

    if (Date.now() - startedAt > maxPollMs) {
      throw new Error(
        `Processing timed out waiting for AWS pipeline completion (Session ${sessionId}). Check session status later.`
      );
    }

    await waitWithCancellation(pollIntervalMs, callbacks, signal);
    assertNotCancelled(callbacks, signal);

    try {
      const statusResp = await awsRecipeService.getStatus(sessionId, signal);
      transientFailures = 0;

      if (statusResp.stage) {
        callbacks.onStageProgress(statusResp.stage);
        if (checkpoint) {
          callbacks.onCheckpoint?.({
            ...checkpoint,
            lastStage: statusResp.stage,
            updatedAt: new Date().toISOString(),
          });
        }
      }

      callbacks.onStatusDetail?.(
        `${statusResp.stage.replace(/_/g, ' ')} (${statusResp.progressPercent ?? 0}%)`
      );

      if (statusResp.status === 'failed') {
        throw new PipelineTerminalFailureError(
          sessionId,
          statusResp.errorMessage ||
            'AWS processing pipeline failed. Check CloudWatch logs for details.'
        );
      }

      if (statusResp.status === 'completed') {
        return await awsRecipeService.getRecipe(sessionId, signal);
      }
    } catch (err) {
      if (
        err instanceof PipelineTerminalFailureError ||
        err instanceof AuthSessionExpiredError ||
        (err instanceof Error && err.message === 'Cancelled')
      ) {
        throw err;
      }

      // Fail immediately on non-transient HTTP 4xx errors (e.g. 403/404)
      if (
        err instanceof ApiRequestError &&
        err.status !== undefined &&
        err.status >= 400 &&
        err.status < 500
      ) {
        throw err;
      }

      transientFailures += 1;
      if (transientFailures > 3) {
        throw err;
      }
      callbacks.onStatusDetail?.(
        `Temporary connection hiccup; retrying status check (${transientFailures}/3)...`
      );
    }
  }
}

/**
 * Resume monitoring an already-created AWS session without recreating it or re-uploading.
 * Used when a user refreshes during processing or opens an in-progress session from Dashboard.
 */
export async function pollExistingSession(
  sessionId: string,
  callbacks: PipelineCallbacks,
  options: PipelineRunOptions = {}
): Promise<Recipe> {
  if (!isAwsApiConfigured()) {
    throw new AwsNotConfiguredError();
  }

  const { signal } = options;
  assertNotCancelled(callbacks, signal);

  callbacks.onStatusDetail?.('Checking existing AWS session status...');
  const { session, recipe } = await awsRecipeService.getSession(sessionId, signal);
  assertNotCancelled(callbacks, signal);

  if (session.stage) {
    callbacks.onStageProgress(session.stage);
  }
  if (session.status === 'processing' || session.status === 'completed') {
    callbacks.onUploadProgress?.(100);
  }

  if (session.status === 'completed') {
    if (recipe) {
      return recipe;
    }
    return await awsRecipeService.getRecipe(sessionId, signal);
  }

  if (session.status === 'failed') {
    throw new PipelineTerminalFailureError(
      sessionId,
      session.errorMessage || 'AWS processing pipeline failed.'
    );
  }

  if (session.status === 'awaiting_upload' || session.status === 'uploading') {
    throw new Error(
      'Video upload did not finish before the page closed. Please return to the Record screen and upload the video again.'
    );
  }

  return pollStatusUntilComplete(sessionId, callbacks, {
    signal,
    pollIntervalMs: options.pollIntervalMs,
    maxPollMs: options.maxPollMs,
  });
}

export async function runRecipePipeline(
  draft: VideoDraftInput,
  ownerId: string,
  authMode: AuthMode,
  callbacks: PipelineCallbacks,
  options: PipelineRunOptions = {}
): Promise<Recipe> {
  const { onStageProgress, onUploadProgress, onStatusDetail, onCheckpoint } = callbacks;
  const { checkpoint: initialCheckpoint, signal, pollIntervalMs, maxPollMs } = options;

  const advanceDemoStage = async (stage: ProcessingStageKey, delayMs: number) => {
    onStageProgress(stage);
    await waitWithCancellation(delayMs, callbacks, signal);
  };

  // Explicit Demo Mode ONLY when enabled in env AND user chose demo mode or demo account
  if (draft.mode === 'demo') {
    if (!awsConfig.enableDemoMode && authMode !== 'demo') {
      throw new AwsNotConfiguredError();
    }
    await advanceDemoStage('video_uploaded', 400);
    await advanceDemoStage('audio_transcription', 400);
    await advanceDemoStage('visual_frame_analysis', 400);
    await advanceDemoStage('ingredient_identification', 350);
    await advanceDemoStage('cooking_action_recognition', 350);
    await advanceDemoStage('speech_action_sync', 350);
    await advanceDemoStage('recipe_generation', 350);
    return buildSimulatedRecipeFromDraft(draft, ownerId);
  }

  // Real AWS Multi-Session Pipeline (NEVER falls back silently to demo data)
  if (!isAwsApiConfigured()) {
    throw new AwsNotConfiguredError();
  }
  if (!draft.videoFile) {
    throw new Error('A video file is required to run the AWS cooking analysis pipeline.');
  }

  let currentCheckpoint: AwsPipelineCheckpoint | null =
    initialCheckpoint && initialCheckpoint.ownerId === ownerId ? { ...initialCheckpoint } : null;

  // 1. Create unique session in DynamoDB only if we don't already have a sessionId for this upload
  if (!currentCheckpoint?.sessionId) {
    onStageProgress('video_uploaded');
    onUploadProgress?.(0);
    onStatusDetail?.('Creating recording session...');
    const session = await awsRecipeService.createSession(draft, draft.videoFile, signal);
    currentCheckpoint = {
      sessionId: session.sessionId,
      ownerId,
      title: draft.title.trim(),
      cookName: draft.cookName.trim(),
      outputLanguage: draft.outputLanguage,
      uploadCompleted: false,
      workflowStarted: false,
      lastStage: 'video_uploaded',
      updatedAt: new Date().toISOString(),
    };
    onCheckpoint?.(currentCheckpoint);
  }

  assertNotCancelled(callbacks, signal);

  // 2 & 3. Request short-lived presigned S3 PUT URL and upload directly to S3 if not yet uploaded.
  // Automatically refreshes the presigned URL once if S3 reports 403 expiration, keeping the same sessionId.
  if (!currentCheckpoint.uploadCompleted) {
    onStageProgress('video_uploaded');
    let attempts = 0;
    while (attempts < 2) {
      attempts += 1;
      onStatusDetail?.(
        attempts === 1 ? 'Preparing secure S3 upload...' : 'Refreshing expired S3 upload URL...'
      );
      const presign = await awsRecipeService.getUploadUrl(
        currentCheckpoint.sessionId,
        draft.videoFile,
        signal
      );

      assertNotCancelled(callbacks, signal);
      onStatusDetail?.('Uploading video to S3...');

      try {
        await awsRecipeService.uploadFileToS3(
          presign.uploadUrl,
          draft.videoFile,
          presign.contentType,
          (pct) => {
            onUploadProgress?.(pct);
            onStatusDetail?.(`Uploading to S3 (${pct}%)`);
          },
          { signal }
        );
        break;
      } catch (err) {
        if (err instanceof S3UploadError && err.isExpiredUrl && attempts < 2) {
          continue;
        }
        throw err;
      }
    }

    currentCheckpoint = {
      ...currentCheckpoint,
      uploadCompleted: true,
      updatedAt: new Date().toISOString(),
    };
    onCheckpoint?.(currentCheckpoint);
  } else {
    onUploadProgress?.(100);
  }

  assertNotCancelled(callbacks, signal);

  // 4. Confirm upload and start Step Functions workflow (idempotent on backend)
  if (!currentCheckpoint.workflowStarted) {
    onStatusDetail?.('Starting AWS video analysis workflow...');
    await awsRecipeService.completeUpload(
      currentCheckpoint.sessionId,
      draft.durationSeconds,
      signal
    );
    currentCheckpoint = {
      ...currentCheckpoint,
      workflowStarted: true,
      updatedAt: new Date().toISOString(),
    };
    onCheckpoint?.(currentCheckpoint);
  }

  // 5. Poll Step Functions / DynamoDB status until completed or failed
  return pollStatusUntilComplete(currentCheckpoint.sessionId, callbacks, {
    signal,
    pollIntervalMs,
    maxPollMs,
    checkpoint: currentCheckpoint,
  });
}
