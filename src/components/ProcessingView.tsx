import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, AlertCircle, Info, ArrowRight } from 'lucide-react';
import { TranslationDictionary } from '../i18n/types';
import {
  PROCESSING_STAGES,
  PipelineTerminalFailureError,
  pollExistingSession,
  runRecipePipeline,
} from '../services/aiPipelineService';
import { AuthSessionExpiredError } from '../services/apiClient';
import { authService } from '../services/authService';
import { AwsPipelineCheckpoint, sessionCheckpoint } from '../services/sessionCheckpoint';
import { AuthMode, ProcessingStageKey, Recipe, VideoDraftInput } from '../types/recipe';

interface ProcessingViewProps {
  t: TranslationDictionary;
  draft?: VideoDraftInput | null;
  resumeSessionId?: string | null;
  resumeTitle?: string;
  ownerId: string;
  authMode: AuthMode;
  onComplete: (recipe: Recipe) => void;
  onOpenRecipe: (recipeId: string) => void;
  onOpenTimeline: (recipeId: string) => void;
  onBackToRecord: () => void;
}

export const ProcessingView: React.FC<ProcessingViewProps> = ({
  t,
  draft,
  resumeSessionId,
  resumeTitle,
  ownerId,
  authMode,
  onComplete,
  onOpenRecipe,
  onOpenTimeline,
  onBackToRecord,
}) => {
  const [activeStageIndex, setActiveStageIndex] = useState<number>(0);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [statusDetail, setStatusDetail] = useState<string>('');
  const [completedRecipe, setCompletedRecipe] = useState<Recipe | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isTerminalFailure, setIsTerminalFailure] = useState(false);
  const [currentDraft, setCurrentDraft] = useState<VideoDraftInput | null>(draft || null);
  const [retryCount, setRetryCount] = useState<number>(0);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(resumeSessionId || null);

  const checkpointRef = useRef<AwsPipelineCheckpoint | null>(null);
  const demoAllowed = authService.isDemoModeAvailable() || authMode === 'demo';

  useEffect(() => {
    setCurrentDraft(draft || null);
    checkpointRef.current = null;
    setActiveSessionId(resumeSessionId || null);
    setIsTerminalFailure(false);
  }, [draft, resumeSessionId]);

  useEffect(() => {
    if (!currentDraft && !resumeSessionId) return;

    const controller = new AbortController();
    let cancelled = false;

    setErrorMessage(null);
    setCompletedRecipe(null);
    setActiveStageIndex(0);
    setUploadPercent(resumeSessionId ? 100 : null);
    setStatusDetail('');
    setIsTerminalFailure(false);

    const callbacks = {
      onStageProgress: (stageKey: ProcessingStageKey) => {
        if (cancelled) return;
        const idx = PROCESSING_STAGES.indexOf(stageKey);
        if (idx !== -1) setActiveStageIndex(idx);
      },
      onUploadProgress: (percent: number) => {
        if (cancelled) return;
        setUploadPercent(percent);
      },
      onStatusDetail: (detail: string) => {
        if (cancelled) return;
        setStatusDetail(detail);
      },
      onCheckpoint: (checkpoint: AwsPipelineCheckpoint) => {
        checkpointRef.current = checkpoint;
        setActiveSessionId(checkpoint.sessionId);
        sessionCheckpoint.save(checkpoint);
      },
      isCancelled: () => cancelled || controller.signal.aborted,
    };

    const runPromise = resumeSessionId
      ? pollExistingSession(resumeSessionId, callbacks, { signal: controller.signal })
      : runRecipePipeline(currentDraft!, ownerId, authMode, callbacks, {
          checkpoint: checkpointRef.current,
          signal: controller.signal,
        });

    runPromise
      .then((recipe) => {
        if (cancelled) return;
        sessionCheckpoint.clear();
        checkpointRef.current = null;
        setActiveStageIndex(PROCESSING_STAGES.length);
        setUploadPercent(100);
        setStatusDetail('');
        setCompletedRecipe(recipe);
        onComplete(recipe);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof Error && err.message === 'Cancelled') {
          return;
        }
        if (err instanceof PipelineTerminalFailureError) {
          setIsTerminalFailure(true);
          sessionCheckpoint.clear();
        } else if (err instanceof AuthSessionExpiredError) {
          sessionCheckpoint.clear();
        }
        setErrorMessage(err instanceof Error ? err.message : 'Processing failed');
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentDraft, resumeSessionId, ownerId, authMode, retryCount]);

  const isSimulated = currentDraft?.mode === 'demo';
  const canRetry = Boolean(resumeSessionId) || Boolean(currentDraft);

  const handleRetry = () => {
    // If Step Functions execution itself failed after starting, start a fresh session on explicit retry
    if (isTerminalFailure && currentDraft?.videoFile) {
      checkpointRef.current = null;
      sessionCheckpoint.clear();
      setActiveSessionId(null);
    }
    setRetryCount((c) => c + 1);
  };

  const handleBack = () => {
    sessionCheckpoint.clear();
    checkpointRef.current = null;
    onBackToRecord();
  };

  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <div className="border-b border-[#EBD8C4] pb-5">
        <h1 className="font-editorial text-3xl font-medium text-[#3D3029]">
          {t.processing.title}
        </h1>
        <p className="mt-2 text-base text-[#49372D]/85">{t.processing.subtitle}</p>
        {(resumeTitle || currentDraft?.title || activeSessionId) && (
          <p className="mt-2 text-xs text-[#49372D]/70 font-mono">
            {(resumeTitle || currentDraft?.title) && (
              <span className="font-sans font-semibold text-[#3D3029] mr-2">
                {resumeTitle || currentDraft?.title}
              </span>
            )}
            {activeSessionId && (
              <span>
                {t.processing.sessionIdLabel}: {activeSessionId}
              </span>
            )}
          </p>
        )}
      </div>

      {/* Explicit Transparency Notice */}
      <div
        className={`rounded-2xl border p-4 flex items-start gap-3 ${
          isSimulated
            ? 'border-[#C97852]/50 bg-[#EBD8C4]/40'
            : 'border-[#719578]/50 bg-[#719578]/10'
        }`}
      >
        <Info
          className={`h-5 w-5 shrink-0 mt-0.5 ${
            isSimulated ? 'text-[#B9684C]' : 'text-[#719578]'
          }`}
          aria-hidden="true"
        />
        <div className="text-sm text-[#3D3029]">
          <p className="font-semibold">
            {isSimulated ? t.processing.demoWarningTitle : t.processing.aiLiveTitle}
          </p>
          <p className="mt-0.5 text-[#49372D]/85">
            {isSimulated
              ? t.processing.demoWarningBody
              : resumeSessionId
                ? t.processing.resumedNotice
                : t.processing.aiLiveBody}
          </p>
        </div>
      </div>

      {/* 7-Stage Pipeline Progress List */}
      <section className="rounded-2xl border border-[#EBD8C4] bg-white divide-y divide-[#EBD8C4]">
        {PROCESSING_STAGES.map((stageKey, idx) => {
          const isCompleted = completedRecipe !== null || idx < activeStageIndex;
          const isActive = !completedRecipe && !errorMessage && idx === activeStageIndex;
          const isError = Boolean(errorMessage) && idx === activeStageIndex;

          const activeLabel =
            stageKey === 'video_uploaded' &&
            isActive &&
            uploadPercent !== null &&
            uploadPercent < 100
              ? `${t.processing.uploadingProgress} (${uploadPercent}%)`
              : t.processing.statusActive;

          const statusLabel = isError
            ? t.processing.statusError
            : isCompleted
              ? t.processing.statusCompleted
              : isActive
                ? activeLabel
                : t.processing.statusPending;

          return (
            <div
              key={stageKey}
              className="px-5 py-4 flex items-center justify-between gap-4"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <span className="font-mono text-xs text-[#49372D]/60 tabular-nums w-5 shrink-0">
                  0{idx + 1}
                </span>

                {isCompleted ? (
                  <CheckCircle2
                    className="h-5 w-5 text-[#719578] shrink-0"
                    aria-hidden="true"
                  />
                ) : isError ? (
                  <AlertCircle
                    className="h-5 w-5 text-[#B9684C] shrink-0"
                    aria-hidden="true"
                  />
                ) : isActive ? (
                  <Loader2
                    className="h-5 w-5 text-[#C97852] animate-spin shrink-0"
                    aria-hidden="true"
                  />
                ) : (
                  <span
                    className="h-5 w-5 rounded-full border border-[#EBD8C4] shrink-0"
                    aria-hidden="true"
                  />
                )}

                <div className="min-w-0">
                  <span
                    className={`block text-sm font-medium truncate ${
                      isCompleted || isActive ? 'text-[#3D3029]' : 'text-[#49372D]/60'
                    }`}
                  >
                    {t.processing.stages[stageKey]}
                  </span>
                  {isActive && statusDetail && (
                    <span className="block text-xs text-[#49372D]/65 truncate mt-0.5">
                      {statusDetail}
                    </span>
                  )}
                </div>
              </div>

              <span
                className={`text-xs font-medium whitespace-nowrap shrink-0 tabular-nums ${
                  isCompleted
                    ? 'text-[#719578]'
                    : isError
                      ? 'text-[#B9684C]'
                      : isActive
                        ? 'text-[#C97852]'
                        : 'text-[#49372D]/50'
                }`}
              >
                {statusLabel}
              </span>
            </div>
          );
        })}
      </section>

      {/* Error Recovery */}
      {errorMessage && (
        <div
          role="alert"
          className="rounded-2xl border border-[#B9684C]/50 bg-[#B9684C]/10 p-5 space-y-4"
        >
          <p className="text-sm font-medium text-[#3D3029]">{errorMessage}</p>
          <div className="flex flex-wrap gap-3">
            {canRetry && (
              <button
                type="button"
                onClick={handleRetry}
                className="rounded-xl bg-[#C97852] hover:bg-[#B9684C] text-white text-sm font-semibold px-4 py-2.5 min-h-[42px]"
              >
                {t.processing.retryAwsButton}
              </button>
            )}
            {demoAllowed && currentDraft && (
              <button
                type="button"
                onClick={() => setCurrentDraft({ ...currentDraft, mode: 'demo' })}
                className="rounded-xl border border-[#C97852] bg-white hover:bg-[#FAF5ED] text-[#3D3029] text-sm font-semibold px-4 py-2.5 min-h-[42px]"
              >
                {t.processing.retryDemoButton}
              </button>
            )}
            <button
              type="button"
              onClick={handleBack}
              className="rounded-xl border border-[#EBD8C4] bg-white hover:bg-[#FAF5ED] text-[#3D3029] text-sm font-semibold px-4 py-2.5 min-h-[42px]"
            >
              {t.processing.backToRecordButton}
            </button>
          </div>
        </div>
      )}

      {/* Completion Actions */}
      {completedRecipe && (
        <div className="flex flex-wrap items-center justify-end gap-3.5 pt-2">
          <button
            type="button"
            onClick={() => onOpenTimeline(completedRecipe.id)}
            className="rounded-xl border border-[#3D3029]/25 bg-white hover:bg-[#FAF5ED] text-[#3D3029] text-sm font-semibold px-5 py-3 transition-colors min-h-[44px]"
          >
            {t.processing.viewTimelineButton}
          </button>
          <button
            type="button"
            onClick={() => onOpenRecipe(completedRecipe.id)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#C97852] hover:bg-[#B9684C] text-white text-sm font-semibold px-6 py-3 transition-colors min-h-[44px]"
          >
            <span>{t.processing.viewRecipeButton}</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
};
