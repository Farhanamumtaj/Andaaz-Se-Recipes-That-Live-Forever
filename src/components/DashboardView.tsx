import React from 'react';
import {
  Video,
  Upload,
  Heart,
  Clock,
  Users,
  ArrowRight,
  Film,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { TranslationDictionary } from '../i18n/types';
import { AwsSessionRecord, LanguageCode, Recipe, User } from '../types/recipe';
import { SafeImage } from './SafeImage';

interface DashboardViewProps {
  t: TranslationDictionary;
  user: User;
  recipes: Recipe[];
  sessions?: AwsSessionRecord[];
  interfaceLanguage: LanguageCode;
  onStartRecord: (tab: 'camera' | 'upload') => void;
  onOpenRecipe: (recipeId: string) => void;
  onResumeSession?: (sessionId: string, title?: string) => void;
  onOpenCookbook: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  t,
  user,
  recipes,
  sessions = [],
  interfaceLanguage,
  onStartRecord,
  onOpenRecipe,
  onResumeSession,
  onOpenCookbook,
}) => {
  const firstName = user.fullName.split(' ')[0] || user.fullName;
  const recentRecipes = recipes.slice(0, 3);
  const recentVideos = recipes.filter((r) => r.videoFileName || r.videoUrl).slice(0, 3);
  const savedRecipes = recipes.filter((r) => r.isFavorite).slice(0, 3);
  const incompleteSessions = sessions
    .filter((s) => s.status !== 'completed')
    .sort((a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime())
    .slice(0, 4);

  const getLocalized = (loc?: { en?: string; ta?: string; hi?: string } | null) =>
    loc?.[interfaceLanguage] || loc?.en || loc?.ta || loc?.hi || '';

  const formatDuration = (seconds?: number): string | null => {
    if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return null;
    const m = Math.floor(seconds / 60)
      .toString()
      .padStart(2, '0');
    const s = Math.floor(seconds % 60)
      .toString()
      .padStart(2, '0');
    return `${m}:${s}`;
  };

  return (
    <div className="max-w-5xl mx-auto space-y-10">
      {/* Greeting & Editorial Hero */}
      <section className="rounded-2xl bg-white border border-[#EBD8C4] p-6 sm:p-10 shadow-sm">
        <p className="text-sm font-medium text-[#719578] mb-2">
          {t.dashboard.greeting}, {firstName}
        </p>
        <h1 className="font-editorial text-3xl sm:text-4xl lg:text-[42px] font-medium text-[#3D3029] leading-tight text-balance max-w-2xl">
          {t.dashboard.heroHeadline}
        </h1>
        <p className="mt-3 text-base text-[#49372D]/85 leading-relaxed max-w-xl">
          {t.dashboard.heroSubtext}
        </p>

        <div className="mt-7 flex flex-wrap items-center gap-3.5">
          <button
            type="button"
            onClick={() => onStartRecord('camera')}
            className="inline-flex items-center gap-2.5 rounded-xl bg-[#C97852] hover:bg-[#B9684C] text-white font-semibold text-sm px-5 py-3 transition-colors whitespace-nowrap min-h-[46px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3D3029]"
          >
            <Video className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.dashboard.primaryCta}</span>
          </button>

          <button
            type="button"
            onClick={() => onStartRecord('upload')}
            className="inline-flex items-center gap-2.5 rounded-xl border border-[#3D3029]/25 bg-[#FAF5ED] hover:bg-[#EBD8C4]/60 text-[#3D3029] font-semibold text-sm px-5 py-3 transition-colors whitespace-nowrap min-h-[46px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C97852]"
          >
            <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.dashboard.secondaryCta}</span>
          </button>
        </div>
      </section>

      {/* Active / Incomplete AWS Sessions (shown only when non-completed cloud sessions exist) */}
      {user.authMode === 'cognito' && incompleteSessions.length > 0 && onResumeSession && (
        <section className="space-y-4">
          <div className="border-b border-[#EBD8C4] pb-3">
            <h2 className="font-editorial text-xl font-medium text-[#3D3029]">
              {t.dashboard.activeSessionsTitle}
            </h2>
          </div>

          <div className="divide-y divide-[#EBD8C4] rounded-2xl border border-[#EBD8C4] bg-white">
            {incompleteSessions.map((sess) => {
              const isFailed = sess.status === 'failed';
              const isProcessing = sess.status === 'processing';
              const statusLabel = isFailed
                ? t.dashboard.failedSessionStatus
                : isProcessing
                  ? t.dashboard.processingSessionStatus
                  : t.dashboard.awaitingUploadStatus;

              return (
                <div
                  key={sess.sessionId}
                  className="p-4 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="h-10 w-10 rounded-xl bg-[#FAF5ED] border border-[#EBD8C4] flex items-center justify-center shrink-0">
                      {isFailed ? (
                        <AlertCircle className="h-5 w-5 text-[#B9684C]" aria-hidden="true" />
                      ) : (
                        <Loader2
                          className={`h-5 w-5 text-[#C97852] ${isProcessing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#3D3029] truncate">
                        {sess.title}
                      </p>
                      <p className="text-xs text-[#49372D]/75 truncate mt-0.5">
                        {sess.cookName} · {statusLabel}
                        {sess.stage ? ` (${t.processing.stages[sess.stage] || sess.stage})` : ''}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onResumeSession(sess.sessionId, sess.title)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#EBD8C4] bg-[#FAF5ED] hover:bg-[#3D3029] hover:text-white text-[#3D3029] text-xs font-semibold px-3.5 py-2 transition-colors min-h-[36px]"
                  >
                    <span>{t.dashboard.resumeSessionAction}</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Recipes */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4 border-b border-[#EBD8C4] pb-3">
          <h2 className="font-editorial text-2xl font-medium text-[#3D3029]">
            {t.dashboard.recentRecipesTitle}
          </h2>
          {recipes.length > 0 && (
            <button
              type="button"
              onClick={onOpenCookbook}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#B9684C] hover:text-[#3D3029] whitespace-nowrap"
            >
              <span>{t.dashboard.viewAll}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {recentRecipes.length === 0 ? (
          <div className="rounded-2xl border border-[#EBD8C4] bg-white p-8 text-center">
            <h3 className="font-editorial text-lg font-medium text-[#3D3029]">
              {t.dashboard.emptyRecipesTitle}
            </h3>
            <p className="mt-1.5 text-sm text-[#49372D]/80 max-w-md mx-auto">
              {t.dashboard.emptyRecipesBody}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {recentRecipes.map((recipe) => (
              <article
                key={recipe.id}
                className="group rounded-2xl border border-[#EBD8C4] bg-white overflow-hidden flex flex-col transition-shadow hover:shadow-md"
              >
                <div className="aspect-[4/3] overflow-hidden bg-[#EBD8C4]/30">
                  <SafeImage
                    src={recipe.imageUrl}
                    alt={getLocalized(recipe.title)}
                    fallbackTitle={getLocalized(recipe.title)}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                  />
                </div>
                <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                  <div>
                    <p className="text-xs text-[#719578] font-medium mb-1">
                      {recipe.analysisSource === 'simulated_demo'
                        ? t.dashboard.simulatedTag
                        : t.dashboard.aiAnalyzedTag}
                    </p>
                    <h3 className="font-editorial text-xl font-medium text-[#3D3029] leading-snug">
                      {getLocalized(recipe.title)}
                    </h3>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#49372D]/75 tabular-nums">
                      <span>
                        {t.dashboard.byCookPrefix} {recipe.cookName}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        {recipe.prepTimeMinutes + recipe.cookTimeMinutes} {t.dashboard.minutesUnit}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Users className="h-3.5 w-3.5" aria-hidden="true" />
                        {recipe.servings}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onOpenRecipe(recipe.id)}
                    className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED] hover:bg-[#3D3029] hover:text-white hover:border-[#3D3029] text-[#3D3029] font-semibold text-sm py-2.5 px-4 transition-colors min-h-[42px]"
                  >
                    {t.dashboard.openRecipe}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Two-Column Secondary Archive: Recently Recorded Videos & Saved Recipes */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Recently Recorded Videos */}
        <section className="space-y-4">
          <div className="border-b border-[#EBD8C4] pb-3">
            <h2 className="font-editorial text-xl font-medium text-[#3D3029]">
              {t.dashboard.recentVideosTitle}
            </h2>
          </div>

          {recentVideos.length === 0 ? (
            <div className="rounded-2xl border border-[#EBD8C4] bg-white p-6">
              <p className="font-medium text-sm text-[#3D3029]">{t.dashboard.emptyVideosTitle}</p>
              <p className="mt-1 text-xs text-[#49372D]/75">{t.dashboard.emptyVideosBody}</p>
            </div>
          ) : (
            <div className="divide-y divide-[#EBD8C4] rounded-2xl border border-[#EBD8C4] bg-white">
              {recentVideos.map((recipe) => {
                const formattedDur = formatDuration(recipe.durationSeconds);
                return (
                  <button
                    key={recipe.id}
                    type="button"
                    onClick={() => onOpenRecipe(recipe.id)}
                    className="w-full p-4 flex items-center justify-between gap-4 text-left hover:bg-[#FAF5ED]/70 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="h-11 w-11 rounded-xl bg-[#EBD8C4]/60 flex items-center justify-center shrink-0">
                        <Film className="h-5 w-5 text-[#B9684C]" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#3D3029] truncate">
                          {getLocalized(recipe.title)}
                        </p>
                        <p className="text-xs text-[#49372D]/75 truncate mt-0.5">
                          {recipe.cookName} · {t.languages[recipe.spokenLanguage] || t.languages.unknown}
                          {formattedDur && (
                            <>
                              {' · '}
                              <span className="font-mono tabular-nums">{formattedDur}</span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>
                    <ArrowRight className="h-4 w-4 text-[#B9684C] shrink-0" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Saved Recipes */}
        <section className="space-y-4">
          <div className="border-b border-[#EBD8C4] pb-3">
            <h2 className="font-editorial text-xl font-medium text-[#3D3029]">
              {t.dashboard.savedRecipesTitle}
            </h2>
          </div>

          {savedRecipes.length === 0 ? (
            <div className="rounded-2xl border border-[#EBD8C4] bg-white p-6">
              <p className="font-medium text-sm text-[#3D3029]">{t.dashboard.emptySavedTitle}</p>
              <p className="mt-1 text-xs text-[#49372D]/75">{t.dashboard.emptySavedBody}</p>
            </div>
          ) : (
            <div className="divide-y divide-[#EBD8C4] rounded-2xl border border-[#EBD8C4] bg-white">
              {savedRecipes.map((recipe) => (
                <button
                  key={recipe.id}
                  type="button"
                  onClick={() => onOpenRecipe(recipe.id)}
                  className="w-full p-4 flex items-center justify-between gap-4 text-left hover:bg-[#FAF5ED]/70 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="h-11 w-11 rounded-xl overflow-hidden bg-[#EBD8C4]/40 shrink-0">
                      <SafeImage
                        src={recipe.imageUrl}
                        alt={getLocalized(recipe.title)}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#3D3029] truncate">
                        {getLocalized(recipe.title)}
                      </p>
                      <p className="text-xs text-[#49372D]/75 truncate mt-0.5">
                        {recipe.cookName} · {recipe.steps.length} steps
                      </p>
                    </div>
                  </div>
                  <Heart
                    className="h-4 w-4 text-[#C97852] fill-[#C97852] shrink-0"
                    aria-hidden="true"
                  />
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
