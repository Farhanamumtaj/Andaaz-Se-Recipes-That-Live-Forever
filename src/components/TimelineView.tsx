import React, { useState, useRef } from 'react';
import {
  ArrowLeft,
  Pencil,
  Check,
  X,
  Film,
  HelpCircle,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { LANGUAGE_OPTIONS } from '../i18n';
import { TranslationDictionary } from '../i18n/types';
import {
  CookingEvent,
  LanguageCode,
  Recipe,
} from '../types/recipe';
import { SafeImage } from './SafeImage';

interface TimelineViewProps {
  t: TranslationDictionary;
  recipe: Recipe;
  interfaceLanguage: LanguageCode;
  onBackToRecipe: () => void;
  onUpdateRecipe: (updated: Recipe, toastText?: string) => void;
}

export const TimelineView: React.FC<TimelineViewProps> = ({
  t,
  recipe,
  interfaceLanguage,
  onBackToRecipe,
  onUpdateRecipe,
}) => {
  const [translationLang, setTranslationLang] = useState<LanguageCode>(
    recipe.defaultRecipeLanguage || interfaceLanguage
  );
  const [activeTab, setActiveTab] = useState<'events' | 'transcript'>('events');
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [draftSpeech, setDraftSpeech] = useState('');
  const [draftTranslation, setDraftTranslation] = useState('');
  const [draftVisualObs, setDraftVisualObs] = useState('');
  const [confirmAmounts, setConfirmAmounts] = useState<Record<string, string>>({});
  const [videoError, setVideoError] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  React.useEffect(() => {
    setVideoError(false);
  }, [recipe.videoUrl]);

  const seekToTimestamp = (ts: string) => {
    if (!videoRef.current || videoError) return;
    const parts = ts
      .trim()
      .split(':')
      .map((n) => parseInt(n, 10));
    let seconds = 0;
    if (parts.length === 2 && !parts.some(Number.isNaN)) {
      seconds = parts[0] * 60 + parts[1];
    } else if (parts.length === 3 && !parts.some(Number.isNaN)) {
      seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    videoRef.current.currentTime = Math.max(0, seconds);
    videoRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const startEditEvent = (ev: CookingEvent) => {
    setEditingEventId(ev.id);
    setDraftSpeech(ev.originalSpeech);
    setDraftTranslation(ev.translations[translationLang] || ev.translations.en || '');
    setDraftVisualObs(ev.visualObservation[translationLang] || ev.visualObservation.en || '');
  };

  const saveEditEvent = (evId: string) => {
    const nextEvents = recipe.events.map((ev) => {
      if (ev.id !== evId) return ev;
      return {
        ...ev,
        originalSpeech: draftSpeech,
        translations: {
          ...ev.translations,
          [translationLang]: draftTranslation,
        },
        visualObservation: {
          ...ev.visualObservation,
          [translationLang]: draftVisualObs,
        },
      };
    });

    onUpdateRecipe(
      {
        ...recipe,
        events: nextEvents,
        updatedAt: new Date().toISOString(),
      },
      t.timeline.savedToast
    );
    setEditingEventId(null);
  };

  const handleConfirmEventQuantity = (evId: string) => {
    const amount = confirmAmounts[evId]?.trim();
    if (!amount) return;

    const nextEvents = recipe.events.map((ev) => {
      if (ev.id !== evId) return ev;
      return {
        ...ev,
        quantityStatus: 'human_confirmed' as const,
        humanConfirmedQuantity: amount,
      };
    });

    onUpdateRecipe(
      {
        ...recipe,
        events: nextEvents,
        updatedAt: new Date().toISOString(),
      },
      t.timeline.savedToast
    );
    setConfirmAmounts((prev) => ({ ...prev, [evId]: '' }));
  };

  return (
    <div className="max-w-5xl mx-auto space-y-8">
      {/* Header & Back */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EBD8C4] pb-5">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onBackToRecipe}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#B9684C] hover:text-[#3D3029] mb-2"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>{t.timeline.backToRecipe}</span>
          </button>
          <h1 className="font-editorial text-3xl font-medium text-[#3D3029]">
            {t.timeline.title}
          </h1>
          <p className="text-sm text-[#49372D]/80">{t.timeline.subtitle}</p>
        </div>

        {/* Independent Translation Language Selector */}
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-[#49372D]/75">
            {t.timeline.translationLabel}:
          </span>
          <div className="inline-flex rounded-lg border border-[#EBD8C4] bg-white p-1">
            {LANGUAGE_OPTIONS.map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => setTranslationLang(opt.code)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  translationLang === opt.code
                    ? 'bg-[#3D3029] text-white'
                    : 'text-[#49372D] hover:bg-[#FAF5ED]'
                }`}
              >
                {opt.nativeLabel}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Video Evidence Preview */}
      <section className="rounded-2xl border border-[#EBD8C4] bg-white p-5 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
        <div className="md:col-span-5 rounded-xl overflow-hidden border border-[#EBD8C4] bg-[#FAF5ED]">
          {recipe.videoUrl && !videoError ? (
            <video
              ref={videoRef}
              src={recipe.videoUrl}
              controls
              onError={() => setVideoError(true)}
              className="w-full aspect-video object-cover"
            />
          ) : (
            <div className="relative aspect-video">
              <SafeImage
                src={recipe.imageUrl}
                alt={recipe.title[interfaceLanguage] || recipe.title.en || ''}
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#3D3029]/85 via-[#3D3029]/35 to-transparent flex items-end p-4">
                <div className="text-white text-xs flex items-center gap-2">
                  <Film className="h-4 w-4 shrink-0" />
                  <span>
                    {videoError
                      ? t.timeline.videoLoadFailed
                      : recipe.videoFileName || t.timeline.sampleVideoPlaceholder}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="md:col-span-7 space-y-2">
          <p className="text-xs font-medium text-[#719578]">
            {recipe.analysisSource === 'simulated_demo'
              ? t.dashboard.simulatedTag
              : t.dashboard.aiAnalyzedTag}
          </p>
          <h2 className="font-editorial text-2xl font-medium text-[#3D3029]">
            {recipe.title[translationLang] || recipe.title.en || recipe.title.ta || recipe.title.hi}
          </h2>
          <p className="text-sm text-[#49372D]/85">
            {t.recipeDetail.byCook}: {recipe.cookName} ·{' '}
            {t.record.spokenLanguageLabel}: {t.languages[recipe.spokenLanguage] || t.languages.unknown}
          </p>
        </div>
      </section>

      {/* Tabs: Cooking Events vs Synchronized Transcript */}
      <div
        className="inline-flex rounded-xl border border-[#EBD8C4] bg-white p-1"
        role="tablist"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'events'}
          onClick={() => setActiveTab('events')}
          className={`px-4 py-2 text-sm font-semibold rounded-lg transition-colors ${
            activeTab === 'events'
              ? 'bg-[#3D3029] text-white'
              : 'text-[#49372D] hover:bg-[#FAF5ED]'
          }`}
        >
          {t.timeline.eventsTab}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'transcript'}
          onClick={() => setActiveTab('transcript')}
          className={`px-4 py-2 text-sm font-semibold rounded-lg transition-colors ${
            activeTab === 'transcript'
              ? 'bg-[#3D3029] text-white'
              : 'text-[#49372D] hover:bg-[#FAF5ED]'
          }`}
        >
          {t.timeline.transcriptTab}
        </button>
      </div>

      {/* Synchronized Transcript Tab */}
      {activeTab === 'transcript' && (
        <section className="rounded-2xl border border-[#EBD8C4] bg-white divide-y divide-[#EBD8C4]">
          {recipe.events.map((ev) => {
            const isEditing = editingEventId === ev.id;
            return (
              <div key={ev.id} className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <button
                    type="button"
                    onClick={() => seekToTimestamp(ev.timestamp)}
                    title={recipe.videoUrl ? t.timeline.clickToSeek : undefined}
                    className={`font-mono text-xs font-medium text-[#B9684C] tabular-nums ${
                      recipe.videoUrl ? 'hover:underline cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    {ev.timestamp}
                  </button>
                  {!isEditing ? (
                    <button
                      type="button"
                      onClick={() => startEditEvent(ev)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#49372D] hover:text-[#B9684C]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>{t.timeline.editTranscript}</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => saveEditEvent(ev.id)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#719578] hover:text-[#3D3029]"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>{t.timeline.saveTranscript}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingEventId(null)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#49372D]/70 hover:text-[#3D3029]"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>{t.timeline.cancelEdit}</span>
                      </button>
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-[#49372D]/75 mb-1">
                        {t.timeline.originalSpeech}
                      </label>
                      <textarea
                        rows={2}
                        value={draftSpeech}
                        onChange={(e) => setDraftSpeech(e.target.value)}
                        className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 p-2.5 text-sm text-[#3D3029]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#49372D]/75 mb-1">
                        {t.timeline.translationLabel} ({t.languages[translationLang]})
                      </label>
                      <textarea
                        rows={2}
                        value={draftTranslation}
                        onChange={(e) => setDraftTranslation(e.target.value)}
                        className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 p-2.5 text-sm text-[#3D3029]"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs text-[#49372D]/70 mb-1">
                        {t.timeline.originalSpeech}
                      </p>
                      <p className="text-base font-medium text-[#3D3029]">{ev.originalSpeech}</p>
                    </div>
                    <div>
                      <p className="text-xs text-[#49372D]/70 mb-1">
                        {t.timeline.translationLabel} ({t.languages[translationLang]})
                      </p>
                      <p className="text-base text-[#49372D]">
                        {ev.translations[translationLang] || ev.translations.en}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* Cooking Event Timeline Tab */}
      {activeTab === 'events' && (
        <section className="space-y-4">
          {recipe.events.map((ev) => {
            const isEditing = editingEventId === ev.id;
            const statusText = t.recipeDetail.quantityStatuses[ev.quantityStatus];

            return (
              <article
                key={ev.id}
                className="rounded-2xl border border-[#EBD8C4] bg-white p-5 sm:p-6 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBD8C4]/70 pb-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#49372D]/80">
                    <button
                      type="button"
                      onClick={() => seekToTimestamp(ev.timestamp)}
                      title={recipe.videoUrl ? t.timeline.clickToSeek : undefined}
                      className={`font-mono font-semibold text-[#B9684C] tabular-nums ${
                        recipe.videoUrl ? 'hover:underline cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      {ev.timestamp}
                    </button>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[#3D3029]">
                      {ev.ingredient[translationLang] || ev.ingredient.en}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{ev.cookingAction[translationLang] || ev.cookingAction.en}</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => (isEditing ? saveEditEvent(ev.id) : startEditEvent(ev))}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#B9684C] hover:text-[#3D3029]"
                  >
                    {isEditing ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        <span>{t.timeline.saveEventButton}</span>
                      </>
                    ) : (
                      <>
                        <Pencil className="h-3.5 w-3.5" />
                        <span>{t.timeline.editEventButton}</span>
                      </>
                    )}
                  </button>
                </div>

                {isEditing ? (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-[#49372D]/75 mb-1">
                        {t.timeline.originalSpeech}
                      </label>
                      <textarea
                        rows={2}
                        value={draftSpeech}
                        onChange={(e) => setDraftSpeech(e.target.value)}
                        className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 p-2.5 text-sm text-[#3D3029]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#49372D]/75 mb-1">
                        {t.timeline.translationLabel} ({t.languages[translationLang]})
                      </label>
                      <textarea
                        rows={2}
                        value={draftTranslation}
                        onChange={(e) => setDraftTranslation(e.target.value)}
                        className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 p-2.5 text-sm text-[#3D3029]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#49372D]/75 mb-1">
                        {t.timeline.visualObservation}
                      </label>
                      <textarea
                        rows={2}
                        value={draftVisualObs}
                        onChange={(e) => setDraftVisualObs(e.target.value)}
                        className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 p-2.5 text-sm text-[#3D3029]"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    <div className="space-y-2">
                      <div>
                        <p className="text-xs text-[#49372D]/70">{t.timeline.originalSpeech}</p>
                        <p className="text-base font-semibold text-[#3D3029]">
                          “{ev.originalSpeech}”
                        </p>
                      </div>
                      <div className="text-sm text-[#49372D] space-y-1">
                        <p>
                          <span className="text-xs text-[#49372D]/70">English: </span>
                          {ev.translations.en}
                        </p>
                        <p>
                          <span className="text-xs text-[#49372D]/70">தமிழ்: </span>
                          {ev.translations.ta}
                        </p>
                        <p>
                          <span className="text-xs text-[#49372D]/70">हिन्दी: </span>
                          {ev.translations.hi}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2 text-sm">
                      <div>
                        <p className="text-xs text-[#49372D]/70">
                          {t.timeline.visualObservation}
                        </p>
                        <p className="text-[#3D3029]">
                          {ev.visualObservation[translationLang] || ev.visualObservation.en}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-[#49372D]/70">{t.timeline.evidenceLabel}</p>
                        <p className="text-[#49372D]/90">
                          {ev.evidence[translationLang] || ev.evidence.en}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Conflict Alert when speech contradicts visual evidence */}
                {ev.hasConflict && (
                  <div className="rounded-xl border border-[#B9684C]/35 bg-[#B9684C]/10 px-4 py-2.5 flex items-start gap-2 text-xs text-[#3D3029]">
                    <AlertTriangle className="h-4 w-4 text-[#B9684C] shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      {ev.conflictNote
                        ? ev.conflictNote[translationLang] || ev.conflictNote.en
                        : t.timeline.conflictBadge}
                    </span>
                  </div>
                )}

                {/* Quantity Status + Quick Confirm */}
                <div className="pt-3 border-t border-[#EBD8C4]/70 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    {ev.quantityStatus === 'unknown' ? (
                      <HelpCircle className="h-4 w-4 text-[#B9684C]" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 text-[#719578]" aria-hidden="true" />
                    )}
                    <span className="text-[#49372D]/75">{t.timeline.quantityStatusLabel}:</span>
                    <span
                      className={`font-semibold ${
                        ev.quantityStatus === 'unknown' ? 'text-[#B9684C]' : 'text-[#3D3029]'
                      }`}
                    >
                      {statusText}
                      {ev.humanConfirmedQuantity ? ` (${ev.humanConfirmedQuantity})` : ''}
                    </span>
                  </div>

                  {ev.quantityStatus === 'unknown' && (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={confirmAmounts[ev.id] || ''}
                        onChange={(e) =>
                          setConfirmAmounts((prev) => ({ ...prev, [ev.id]: e.target.value }))
                        }
                        placeholder={t.timeline.confirmQuantityPlaceholder}
                        className="rounded-lg border border-[#EBD8C4] bg-[#FAF5ED]/60 px-3 py-1.5 text-xs text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none min-h-[34px]"
                      />
                      <button
                        type="button"
                        onClick={() => handleConfirmEventQuantity(ev.id)}
                        className="rounded-lg bg-[#719578] hover:bg-[#5f8166] text-white text-xs font-semibold px-3 py-1.5 min-h-[34px]"
                      >
                        {t.timeline.confirmQuantityButton}
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
};
