import React, { useState } from 'react';
import {
  MessageCircleQuestion,
  CheckCircle2,
  History,
  AlertTriangle,
  Film,
  Loader2,
} from 'lucide-react';
import { TranslationDictionary } from '../i18n/types';
import { AskDadiQaItem, ClarificationItem, LanguageCode } from '../types/recipe';

interface AskDadiSectionProps {
  t: TranslationDictionary;
  clarifications: ClarificationItem[];
  qaHistory?: AskDadiQaItem[];
  allowFreeformQa?: boolean;
  recipeLanguage: LanguageCode;
  onSubmitClarification: (clarificationId: string, answer: string) => void | Promise<void>;
  onAskQuestion?: (question: string) => Promise<void>;
  onOpenTimeline?: () => void;
}

export const AskDadiSection: React.FC<AskDadiSectionProps> = ({
  t,
  clarifications,
  qaHistory = [],
  allowFreeformQa = false,
  recipeLanguage,
  onSubmitClarification,
  onAskQuestion,
  onOpenTimeline,
}) => {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [questionText, setQuestionText] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);

  if (clarifications.length === 0 && !allowFreeformQa) {
    return null;
  }

  const pendingCount = clarifications.filter((c) => c.status === 'pending').length;

  const handleSubmit = async (e: React.FormEvent, clarificationId: string) => {
    e.preventDefault();
    const val = answers[clarificationId]?.trim();
    if (!val || submittingId) return;
    setSubmittingId(clarificationId);
    try {
      await onSubmitClarification(clarificationId, val);
      setAnswers((prev) => ({ ...prev, [clarificationId]: '' }));
    } finally {
      setSubmittingId(null);
    }
  };

  const handleAskSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = questionText.trim();
    if (!trimmed || !onAskQuestion || isAsking) return;
    setQaError(null);
    setIsAsking(true);
    try {
      await onAskQuestion(trimmed);
      setQuestionText('');
    } catch (err) {
      setQaError(
        err instanceof Error ? err.message : t.recipeDetail.askDadi.askQuestionError
      );
    } finally {
      setIsAsking(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 sm:p-8 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EBD8C4] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <MessageCircleQuestion className="h-5 w-5 text-[#C97852]" aria-hidden="true" />
            <h2 className="font-editorial text-2xl font-medium text-[#3D3029]">
              {t.recipeDetail.askDadi.heading}
            </h2>
          </div>
          <p className="text-sm text-[#49372D]/80 max-w-2xl">
            {t.recipeDetail.askDadi.subheading}
          </p>
        </div>
      </div>

      {clarifications.length > 0 && pendingCount === 0 && (
        <div className="rounded-xl border border-[#719578]/40 bg-[#719578]/10 p-4 flex items-start gap-3">
          <CheckCircle2 className="h-5 w-5 text-[#719578] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-sm">
            <p className="font-semibold text-[#3D3029]">
              {t.recipeDetail.askDadi.allClarifiedTitle}
            </p>
            <p className="text-[#49372D]/85 mt-0.5">
              {t.recipeDetail.askDadi.allClarifiedBody}
            </p>
          </div>
        </div>
      )}

      {clarifications.length > 0 && (
        <div className="space-y-5">
          {clarifications.map((item) => {
            const observation = item.aiObservation[recipeLanguage] || item.aiObservation.en;
            const question = item.question[recipeLanguage] || item.question.en;
            const isConfirmed = item.status === 'human_confirmed';
            const isBusy = submittingId === item.id;

            return (
              <div
                key={item.id}
                className="rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/60 p-5 space-y-3"
              >
                <div className="space-y-1">
                  <p className="text-xs font-medium text-[#B9684C]">
                    {t.recipeDetail.askDadi.aiSaidLabel}
                  </p>
                  <p className="text-sm text-[#49372D] leading-relaxed">{observation}</p>
                </div>

                <p className="font-editorial text-lg font-medium text-[#3D3029]">{question}</p>

                {isConfirmed ? (
                  <div className="pt-2 space-y-1.5 border-t border-[#EBD8C4]">
                    <div className="flex items-center gap-2 text-sm">
                      <CheckCircle2
                        className="h-4 w-4 text-[#719578] shrink-0"
                        aria-hidden="true"
                      />
                      <span className="font-semibold text-[#719578]">
                        {t.recipeDetail.askDadi.confirmedLabel}:
                      </span>
                      <span className="font-semibold text-[#3D3029]">{item.answer}</span>
                    </div>
                    <p className="text-xs text-[#49372D]/70 flex items-center gap-1.5">
                      <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t.recipeDetail.askDadi.originalAiPreserved}</span>
                    </p>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => handleSubmit(e, item.id)}
                    className="flex flex-col sm:flex-row gap-2.5 pt-1"
                  >
                    <input
                      type="text"
                      value={answers[item.id] || ''}
                      onChange={(e) =>
                        setAnswers((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      disabled={isBusy}
                      placeholder={t.recipeDetail.askDadi.answerPlaceholder}
                      className="flex-1 rounded-xl border border-[#EBD8C4] bg-white px-4 py-2.5 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[42px]"
                    />
                    <button
                      type="submit"
                      disabled={isBusy}
                      className="rounded-xl bg-[#C97852] hover:bg-[#B9684C] disabled:opacity-60 text-white text-sm font-semibold px-5 py-2.5 transition-colors whitespace-nowrap min-h-[42px]"
                    >
                      {isBusy ? t.common.loading : t.recipeDetail.askDadi.submitButton}
                    </button>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Grounded Q&A against session video & transcript evidence */}
      {allowFreeformQa && onAskQuestion && (
        <div className="border-t border-[#EBD8C4] pt-6 space-y-4">
          <h3 className="font-editorial text-lg font-medium text-[#3D3029]">
            {t.recipeDetail.askDadi.askQuestionHeading}
          </h3>

          <form onSubmit={handleAskSubmit} className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={questionText}
              onChange={(e) => setQuestionText(e.target.value)}
              disabled={isAsking}
              placeholder={t.recipeDetail.askDadi.askQuestionPlaceholder}
              className="flex-1 rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/60 px-4 py-2.5 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[42px]"
            />
            <button
              type="submit"
              disabled={isAsking || !questionText.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#3D3029] hover:bg-[#49372D] disabled:opacity-60 text-white text-sm font-semibold px-5 py-2.5 transition-colors whitespace-nowrap min-h-[42px]"
            >
              {isAsking && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>
                {isAsking
                  ? t.recipeDetail.askDadi.askingButton
                  : t.recipeDetail.askDadi.askQuestionButton}
              </span>
            </button>
          </form>

          {qaError && (
            <p role="alert" className="text-xs text-[#B9684C] font-medium">
              {qaError}
            </p>
          )}

          {qaHistory.length > 0 && (
            <div className="space-y-3 pt-1">
              {qaHistory.map((qa) => (
                <div
                  key={qa.id}
                  className="rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 p-4 space-y-2"
                >
                  <p className="text-sm font-semibold text-[#3D3029]">{qa.question}</p>
                  <p className="text-sm text-[#49372D] leading-relaxed">{qa.answer}</p>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                    {qa.sufficientEvidence ? (
                      <span className="inline-flex items-center gap-1 font-medium text-[#719578]">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{t.recipeDetail.askDadi.groundedEvidence}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-medium text-[#B9684C]">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{t.recipeDetail.askDadi.insufficientEvidence}</span>
                      </span>
                    )}

                    {qa.citedTimestamps && qa.citedTimestamps.length > 0 && (
                      <button
                        type="button"
                        onClick={onOpenTimeline}
                        className="inline-flex items-center gap-1 font-mono text-[#B9684C] hover:underline tabular-nums"
                      >
                        <Film className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{qa.citedTimestamps.join(', ')}</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};

