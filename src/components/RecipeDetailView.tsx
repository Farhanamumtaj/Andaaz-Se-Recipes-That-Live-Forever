import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  Clock,
  Users,
  Heart,
  Pencil,
  Film,
  Eye,
  HelpCircle,
  CheckCircle2,
  Info,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import { LANGUAGE_OPTIONS } from '../i18n';
import { TranslationDictionary } from '../i18n/types';
import { LanguageCode, QuantityStatus, Recipe } from '../types/recipe';
import { AskDadiSection } from './AskDadiSection';
import { SafeImage } from './SafeImage';

interface RecipeDetailViewProps {
  t: TranslationDictionary;
  recipe: Recipe;
  defaultRecipeLanguage: LanguageCode;
  onBack: () => void;
  onOpenTimeline: () => void;
  onOpenEditor: () => void;
  onToggleFavorite: (recipeId: string) => void;
  onUpdateRecipe: (updated: Recipe, toastText?: string) => void;
  onClarifyQuantity?: (
    recipeId: string,
    clarificationId: string,
    answer: string
  ) => Promise<void>;
  onAskQuestion?: (recipeId: string, question: string) => Promise<void>;
  onTranslateRecipe?: (recipeId: string, targetLanguage: LanguageCode) => Promise<void>;
}

export const RecipeDetailView: React.FC<RecipeDetailViewProps> = ({
  t,
  recipe,
  defaultRecipeLanguage,
  onBack,
  onOpenTimeline,
  onOpenEditor,
  onToggleFavorite,
  onUpdateRecipe,
  onClarifyQuantity,
  onAskQuestion,
  onTranslateRecipe,
}) => {
  const [recipeLanguage, setRecipeLanguage] = useState<LanguageCode>(
    recipe.defaultRecipeLanguage || defaultRecipeLanguage
  );
  const [isTranslating, setIsTranslating] = useState(false);

  useEffect(() => {
    setRecipeLanguage(recipe.defaultRecipeLanguage || defaultRecipeLanguage);
  }, [recipe.id]);

  const getLoc = (loc?: { en?: string; ta?: string; hi?: string } | null) =>
    loc?.[recipeLanguage] || loc?.en || loc?.ta || loc?.hi || '';

  const renderQuantityStatusIndicator = (status: QuantityStatus) => {
    const label = t.recipeDetail.quantityStatuses[status];
    if (status === 'unknown') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#B9684C]">
          <HelpCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    }
    if (status === 'human_confirmed' || status === 'known') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#719578]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-xs text-[#49372D]/70">
        <span>{label}</span>
      </span>
    );
  };

  const handleClarificationSubmit = async (clarificationId: string, answer: string) => {
    if (onClarifyQuantity && recipe.analysisSource === 'multimodal_ai') {
      await onClarifyQuantity(recipe.id, clarificationId, answer);
      return;
    }

    const target = recipe.clarifications.find((c) => c.id === clarificationId);
    if (!target) return;

    const updatedClarifications = recipe.clarifications.map((c) =>
      c.id === clarificationId
        ? {
            ...c,
            answer,
            answeredAt: new Date().toISOString(),
            status: 'human_confirmed' as const,
          }
        : c
    );

    const updatedIngredients = recipe.ingredients.map((ing) => {
      if (ing.id !== target.ingredientId) return ing;
      return {
        ...ing,
        originalAiQuantity: ing.originalAiQuantity || ing.quantity,
        quantity: {
          en: answer,
          ta: answer,
          hi: answer,
        },
        quantityStatus: 'human_confirmed' as const,
        humanConfirmedBy: recipe.cookName,
      };
    });

    const updatedSteps = recipe.steps.map((step) => {
      if (step.id !== target.stepId) return step;
      return {
        ...step,
        originalAiInstruction: step.originalAiInstruction || step.instruction,
        quantityConfidence: 'human_confirmed' as const,
        humanConfirmedNote: `${t.recipeDetail.askDadi.confirmedLabel}: ${answer}`,
      };
    });

    onUpdateRecipe(
      {
        ...recipe,
        clarifications: updatedClarifications,
        ingredients: updatedIngredients,
        steps: updatedSteps,
        updatedAt: new Date().toISOString(),
      },
      t.recipeDetail.askDadi.savedToast
    );
  };

  const handleLanguageSelect = async (nextLang: LanguageCode) => {
    setRecipeLanguage(nextLang);
    if (recipe.analysisSource !== 'multimodal_ai' || !onTranslateRecipe) {
      return;
    }

    const baseLang: LanguageCode = recipe.defaultRecipeLanguage || 'en';
    const titleVal = recipe.title?.[nextLang]?.trim();
    const titleNeedsTranslation =
      !titleVal || (nextLang !== baseLang && titleVal === recipe.title?.[baseLang]?.trim());
    const stepsNeedTranslation = recipe.steps.some((st) => {
      const val = st.instruction?.[nextLang]?.trim();
      return !val || (nextLang !== baseLang && val === st.instruction?.[baseLang]?.trim());
    });

    if (titleNeedsTranslation || stepsNeedTranslation) {
      setIsTranslating(true);
      try {
        await onTranslateRecipe(recipe.id, nextLang);
      } finally {
        setIsTranslating(false);
      }
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-10">
      {/* Top Action & Independent Language Switcher Row */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EBD8C4] pb-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#B9684C] hover:text-[#3D3029]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>{t.recipeDetail.backToCookbook}</span>
        </button>

        {/* Independent Recipe Language Switcher */}
        <div className="flex flex-wrap items-center gap-2.5">
          {isTranslating && (
            <span className="inline-flex items-center gap-1 text-xs text-[#B9684C]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>{t.recipeDetail.translating}</span>
            </span>
          )}
          <span className="text-xs font-medium text-[#49372D]/75">
            {t.recipeDetail.recipeLanguageLabel}:
          </span>
          <div className="inline-flex rounded-lg border border-[#EBD8C4] bg-white p-1">
            {LANGUAGE_OPTIONS.map((opt) => (
              <button
                key={opt.code}
                type="button"
                disabled={isTranslating}
                onClick={() => handleLanguageSelect(opt.code)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  recipeLanguage === opt.code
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

      {/* Editorial Recipe Hero */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        <div className="lg:col-span-6 rounded-2xl overflow-hidden border border-[#EBD8C4] bg-white">
          <SafeImage
            src={recipe.imageUrl}
            alt={getLoc(recipe.title)}
            fallbackTitle={getLoc(recipe.title)}
            className="w-full h-72 sm:h-96 lg:h-full object-cover"
          />
        </div>

        <div className="lg:col-span-6 flex flex-col justify-between space-y-6 py-1">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#49372D]/80">
              <span>{t.cookbook.categories[recipe.category] || t.cookbook.categories.other}</span>
              <span aria-hidden="true">·</span>
              <span>
                {t.recipeDetail.byCook} {recipe.cookName}
              </span>
              <span aria-hidden="true">·</span>
              <span>{t.languages[recipe.spokenLanguage] || t.languages.unknown}</span>
            </div>

            <h1 className="font-editorial text-3xl sm:text-4xl lg:text-[42px] font-medium text-[#3D3029] leading-tight text-balance">
              {getLoc(recipe.title)}
            </h1>

            <p className="text-base text-[#49372D]/85 leading-relaxed max-w-prose">
              {getLoc(recipe.storyNote)}
            </p>

            {/* Prep / Cook / Servings */}
            <dl className="grid grid-cols-3 gap-4 border-y border-[#EBD8C4] py-4 tabular-nums">
              <div>
                <dt className="text-xs text-[#49372D]/70 flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-[#C97852]" aria-hidden="true" />
                  <span>{t.recipeDetail.prepTime}</span>
                </dt>
                <dd className="mt-1 text-base font-semibold text-[#3D3029]">
                  {recipe.prepTimeMinutes} {t.recipeDetail.minutes}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[#49372D]/70 flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-[#C97852]" aria-hidden="true" />
                  <span>{t.recipeDetail.cookTime}</span>
                </dt>
                <dd className="mt-1 text-base font-semibold text-[#3D3029]">
                  {recipe.cookTimeMinutes} {t.recipeDetail.minutes}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[#49372D]/70 flex items-center gap-1">
                  <Users className="h-3.5 w-3.5 text-[#C97852]" aria-hidden="true" />
                  <span>{t.recipeDetail.servings}</span>
                </dt>
                <dd className="mt-1 text-base font-semibold text-[#3D3029]">
                  {recipe.servings}
                </dd>
              </div>
            </dl>
          </div>

          {/* Primary Actions */}
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={onOpenTimeline}
                className="inline-flex items-center gap-2 rounded-xl bg-[#3D3029] hover:bg-[#49372D] text-white text-sm font-semibold px-4 py-2.5 transition-colors min-h-[42px]"
              >
                <Film className="h-4 w-4 shrink-0" />
                <span>{t.recipeDetail.viewTimeline}</span>
              </button>

              <button
                type="button"
                onClick={onOpenEditor}
                className="inline-flex items-center gap-2 rounded-xl border border-[#3D3029]/25 bg-white hover:bg-[#FAF5ED] text-[#3D3029] text-sm font-semibold px-4 py-2.5 transition-colors min-h-[42px]"
              >
                <Pencil className="h-4 w-4 shrink-0" />
                <span>{t.recipeDetail.editRecipe}</span>
              </button>

              <button
                type="button"
                onClick={() => onToggleFavorite(recipe.id)}
                className={`inline-flex items-center gap-2 rounded-xl border text-sm font-semibold px-4 py-2.5 transition-colors min-h-[42px] ${
                  recipe.isFavorite
                    ? 'border-[#C97852] bg-[#EBD8C4]/45 text-[#3D3029]'
                    : 'border-[#EBD8C4] bg-white hover:bg-[#FAF5ED] text-[#49372D]'
                }`}
              >
                <Heart
                  className={`h-4 w-4 shrink-0 ${
                    recipe.isFavorite ? 'fill-[#C97852] text-[#C97852]' : ''
                  }`}
                />
                <span>
                  {recipe.isFavorite
                    ? t.recipeDetail.favoriteRemove
                    : t.recipeDetail.favoriteAdd}
                </span>
              </button>
            </div>

            <p className="text-xs text-[#49372D]/70 flex items-start gap-1.5">
              <Info className="h-3.5 w-3.5 text-[#719578] shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {recipe.analysisSource === 'simulated_demo'
                  ? t.recipeDetail.simulatedDisclosure
                  : t.recipeDetail.aiDisclosure}
              </span>
            </p>
          </div>
        </div>
      </section>

      {/* Two-Column Cookbook Body: Ingredients (35%) + Numbered Steps (65%) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Ingredients List */}
        <section className="lg:col-span-5 rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-5">
          <h2 className="font-editorial text-2xl font-medium text-[#3D3029] border-b border-[#EBD8C4] pb-3">
            {t.recipeDetail.ingredientsHeading}
          </h2>

          <ul className="divide-y divide-[#EBD8C4]/70">
            {recipe.ingredients.map((ing) => (
              <li key={ing.id} className="py-3.5 first:pt-1 last:pb-1 space-y-1.5">
                <div className="flex items-start justify-between gap-3">
                  <span className="font-semibold text-sm text-[#3D3029]">
                    {getLoc(ing.name)}
                  </span>
                  <button
                    type="button"
                    onClick={onOpenTimeline}
                    className="font-mono text-xs text-[#B9684C] hover:underline tabular-nums shrink-0"
                  >
                    {ing.evidenceTimestamp}
                  </button>
                </div>

                <p className="text-sm text-[#49372D]">{getLoc(ing.quantity)}</p>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  {renderQuantityStatusIndicator(ing.quantityStatus)}
                  {ing.hasConflict && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#B9684C]">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t.recipeDetail.conflictBadge}</span>
                    </span>
                  )}
                </div>

                {ing.quantityStatus === 'human_confirmed' && ing.originalAiQuantity && (
                  <p className="text-xs text-[#49372D]/65 italic">
                    {t.recipeDetail.askDadi.originalAiPreserved}:{' '}
                    {getLoc(ing.originalAiQuantity)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>

        {/* Numbered Steps with Visual Cues & Video Evidence */}
        <section className="lg:col-span-7 space-y-5">
          <h2 className="font-editorial text-2xl font-medium text-[#3D3029] border-b border-[#EBD8C4] pb-3">
            {t.recipeDetail.stepsHeading}
          </h2>

          <ol className="space-y-4">
            {recipe.steps.map((step) => (
              <li
                key={step.id}
                className="rounded-2xl border border-[#EBD8C4] bg-white p-5 sm:p-6 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span className="font-editorial text-xl font-semibold text-[#C97852] tabular-nums">
                      {step.stepNumber.toString().padStart(2, '0')}.
                    </span>
                    {step.isVariation && (
                      <span className="text-xs font-medium text-[#719578]">
                        · {t.recipeDetail.variationBadge}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {renderQuantityStatusIndicator(step.quantityConfidence)}
                    <button
                      type="button"
                      onClick={onOpenTimeline}
                      className="inline-flex items-center gap-1 text-xs font-mono text-[#B9684C] hover:text-[#3D3029] underline underline-offset-2 tabular-nums"
                    >
                      <Film className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {t.recipeDetail.evidenceAt} {step.evidenceTimestamp}
                      </span>
                    </button>
                  </div>
                </div>

                <p className="text-base text-[#3D3029] leading-relaxed">
                  {getLoc(step.instruction)}
                </p>

                <div className="rounded-xl bg-[#FAF5ED] border border-[#EBD8C4]/80 px-4 py-3 flex items-start gap-2.5">
                  <Eye className="h-4 w-4 text-[#719578] shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="text-sm text-[#49372D]">
                    <span className="font-semibold text-[#3D3029]">
                      {t.recipeDetail.visualCueLabel}:{' '}
                    </span>
                    <span>{getLoc(step.visualCue)}</span>
                  </div>
                </div>

                {step.hasConflict && (
                  <div className="rounded-xl border border-[#B9684C]/35 bg-[#B9684C]/10 px-4 py-2.5 flex items-start gap-2 text-xs text-[#3D3029]">
                    <AlertTriangle className="h-4 w-4 text-[#B9684C] shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      {step.conflictNote ? getLoc(step.conflictNote) : t.recipeDetail.conflictBadge}
                    </span>
                  </div>
                )}

                {step.humanConfirmedNote && (
                  <p className="text-xs font-medium text-[#719578]">
                    {step.humanConfirmedNote}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </section>
      </div>

      {/* Ask Dadi Interactive Clarification & Grounded Q&A Section */}
      <AskDadiSection
        t={t}
        clarifications={recipe.clarifications}
        qaHistory={recipe.qaHistory || []}
        allowFreeformQa={recipe.analysisSource === 'multimodal_ai' && Boolean(onAskQuestion)}
        recipeLanguage={recipeLanguage}
        onSubmitClarification={handleClarificationSubmit}
        onAskQuestion={
          onAskQuestion ? (question: string) => onAskQuestion(recipe.id, question) : undefined
        }
        onOpenTimeline={onOpenTimeline}
      />
    </div>
  );
};
