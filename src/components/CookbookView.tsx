import React, { useState, useMemo } from 'react';
import {
  Search,
  Heart,
  Clock,
  Pencil,
  Trash2,
  BookOpen,
} from 'lucide-react';
import { LANGUAGE_OPTIONS } from '../i18n';
import { TranslationDictionary } from '../i18n/types';
import { LanguageCode, Recipe, RecipeCategory, SpokenLanguageCode } from '../types/recipe';
import { SafeImage } from './SafeImage';

interface CookbookViewProps {
  t: TranslationDictionary;
  recipes: Recipe[];
  interfaceLanguage: LanguageCode;
  mode: 'cookbook' | 'my-recipes';
  onOpenRecipe: (recipeId: string) => void;
  onEditRecipe: (recipeId: string) => void;
  onDeleteRecipe: (recipeId: string) => void;
  onToggleFavorite: (recipeId: string) => void;
  onRecordNew: () => void;
}

export const CookbookView: React.FC<CookbookViewProps> = ({
  t,
  recipes,
  interfaceLanguage,
  mode,
  onOpenRecipe,
  onEditRecipe,
  onDeleteRecipe,
  onToggleFavorite,
  onRecordNew,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | RecipeCategory>('all');
  const [languageFilter, setLanguageFilter] = useState<'all' | SpokenLanguageCode>('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filteredRecipes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return recipes.filter((recipe) => {
      if (mode === 'my-recipes' && recipe.isSample && !recipe.isFavorite) {
        return false;
      }
      if (favoritesOnly && !recipe.isFavorite) return false;
      if (categoryFilter !== 'all' && recipe.category !== categoryFilter) return false;
      if (languageFilter !== 'all' && recipe.spokenLanguage !== languageFilter) return false;

      if (!q) return true;

      const inTitle =
        (recipe.title?.en || '').toLowerCase().includes(q) ||
        (recipe.title?.ta || '').toLowerCase().includes(q) ||
        (recipe.title?.hi || '').toLowerCase().includes(q);
      const inCook = (recipe.cookName || '').toLowerCase().includes(q);
      const inIngredients = (recipe.ingredients || []).some(
        (ing) =>
          (ing.name?.en || '').toLowerCase().includes(q) ||
          (ing.name?.ta || '').toLowerCase().includes(q) ||
          (ing.name?.hi || '').toLowerCase().includes(q)
      );
      return inTitle || inCook || inIngredients;
    });
  }, [recipes, mode, searchQuery, categoryFilter, languageFilter, favoritesOnly]);

  const getLoc = (loc?: { en?: string; ta?: string; hi?: string } | null) =>
    loc?.[interfaceLanguage] || loc?.en || loc?.ta || loc?.hi || '';

  return (
    <div className="max-w-6xl mx-auto space-y-8">
      <div className="border-b border-[#EBD8C4] pb-5">
        <h1 className="font-editorial text-3xl sm:text-4xl font-medium text-[#3D3029]">
          {mode === 'my-recipes' ? t.cookbook.myRecipesTitle : t.cookbook.title}
        </h1>
        <p className="mt-2 text-base text-[#49372D]/85">{t.cookbook.subtitle}</p>
      </div>

      {/* Search & Filters Bar */}
      <section className="rounded-2xl border border-[#EBD8C4] bg-white p-4 sm:p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search
              className="h-4 w-4 text-[#49372D]/50 absolute left-3.5 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.cookbook.searchPlaceholder}
              aria-label={t.cookbook.searchPlaceholder}
              className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 pl-10 pr-4 py-2.5 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none min-h-[42px]"
            />
          </div>

          <div className="md:col-span-3">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'all' | RecipeCategory)}
              aria-label={t.cookbook.allCategories}
              className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-3.5 py-2.5 text-sm text-[#3D3029] min-h-[42px]"
            >
              <option value="all">{t.cookbook.allCategories}</option>
              {(Object.keys(t.cookbook.categories) as RecipeCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {t.cookbook.categories[cat]}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              value={languageFilter}
              onChange={(e) => setLanguageFilter(e.target.value as 'all' | SpokenLanguageCode)}
              aria-label={t.cookbook.allLanguages}
              className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-3.5 py-2.5 text-sm text-[#3D3029] min-h-[42px]"
            >
              <option value="all">{t.cookbook.allLanguages}</option>
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.nativeLabel}
                </option>
              ))}
              <option value="unknown">{t.languages.unknown}</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <button
              type="button"
              onClick={() => setFavoritesOnly((prev) => !prev)}
              aria-pressed={favoritesOnly}
              className={`w-full inline-flex items-center justify-center gap-2 rounded-xl border px-3.5 py-2.5 text-sm font-medium transition-colors min-h-[42px] whitespace-nowrap ${
                favoritesOnly
                  ? 'border-[#C97852] bg-[#EBD8C4]/50 text-[#3D3029]'
                  : 'border-[#EBD8C4] bg-[#FAF5ED]/50 text-[#49372D] hover:bg-[#FAF5ED]'
              }`}
            >
              <Heart
                className={`h-4 w-4 shrink-0 ${
                  favoritesOnly ? 'fill-[#C97852] text-[#C97852]' : ''
                }`}
                aria-hidden="true"
              />
              <span>{t.cookbook.favoritesOnly}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Recipes Grid or Empty State */}
      {filteredRecipes.length === 0 ? (
        <div className="rounded-2xl border border-[#EBD8C4] bg-white p-10 text-center space-y-4">
          <BookOpen className="h-9 w-9 text-[#C97852] mx-auto" aria-hidden="true" />
          <div>
            <h2 className="font-editorial text-xl font-medium text-[#3D3029]">
              {t.cookbook.emptyTitle}
            </h2>
            <p className="mt-1.5 text-sm text-[#49372D]/80 max-w-md mx-auto">
              {t.cookbook.emptyBody}
            </p>
          </div>
          <button
            type="button"
            onClick={onRecordNew}
            className="inline-flex items-center justify-center rounded-xl bg-[#C97852] hover:bg-[#B9684C] text-white text-sm font-semibold px-5 py-2.5 min-h-[42px]"
          >
            {t.cookbook.emptyAction}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredRecipes.map((recipe) => {
            const pendingQuestions = recipe.clarifications.filter(
              (c) => c.status === 'pending'
            ).length;

            return (
              <article
                key={recipe.id}
                className="rounded-2xl border border-[#EBD8C4] bg-white overflow-hidden flex flex-col transition-shadow hover:shadow-md"
              >
                <div className="relative aspect-[4/3] bg-[#EBD8C4]/30 overflow-hidden">
                  <SafeImage
                    src={recipe.imageUrl}
                    alt={getLoc(recipe.title)}
                    fallbackTitle={getLoc(recipe.title)}
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => onToggleFavorite(recipe.id)}
                    aria-label={
                      recipe.isFavorite
                        ? t.recipeDetail.favoriteRemove
                        : t.recipeDetail.favoriteAdd
                    }
                    className="absolute top-3 right-3 h-9 w-9 rounded-full bg-white/95 border border-[#EBD8C4] flex items-center justify-center hover:bg-white transition-colors"
                  >
                    <Heart
                      className={`h-4 w-4 ${
                        recipe.isFavorite
                          ? 'fill-[#C97852] text-[#C97852]'
                          : 'text-[#49372D]'
                      }`}
                    />
                  </button>
                </div>

                <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#49372D]/75">
                      <span>{t.cookbook.categories[recipe.category] || t.cookbook.categories.other}</span>
                      <span aria-hidden="true">·</span>
                      <span>{t.languages[recipe.spokenLanguage] || t.languages.unknown}</span>
                      {pendingQuestions > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#B9684C] font-medium">
                            {pendingQuestions} Ask Dadi
                          </span>
                        </>
                      )}
                    </div>

                    <h2 className="font-editorial text-xl font-medium text-[#3D3029] leading-snug">
                      {getLoc(recipe.title)}
                    </h2>

                    <p className="text-xs text-[#49372D]/80 flex items-center gap-2 tabular-nums">
                      <span>{recipe.cookName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        {recipe.prepTimeMinutes + recipe.cookTimeMinutes} {t.dashboard.minutesUnit}
                      </span>
                    </p>
                  </div>

                  {/* Card Actions */}
                  {confirmDeleteId === recipe.id ? (
                    <div className="rounded-xl border border-[#B9684C]/40 bg-[#FAF5ED] p-3 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#3D3029]">
                        {t.cookbook.confirmDeletePrompt}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteRecipe(recipe.id);
                            setConfirmDeleteId(null);
                          }}
                          className="rounded-lg bg-[#B9684C] text-white text-xs font-semibold px-2.5 py-1.5"
                        >
                          {t.cookbook.confirmDeleteYes}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-[#EBD8C4] bg-white text-[#3D3029] text-xs font-medium px-2.5 py-1.5"
                        >
                          {t.cookbook.confirmDeleteNo}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="pt-2 border-t border-[#EBD8C4]/70 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenRecipe(recipe.id)}
                        className="rounded-xl bg-[#3D3029] hover:bg-[#49372D] text-white text-xs font-semibold px-4 py-2 transition-colors min-h-[36px]"
                      >
                        {t.cookbook.openAction}
                      </button>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onEditRecipe(recipe.id)}
                          aria-label={t.cookbook.editAction}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#49372D] hover:bg-[#FAF5ED] min-h-[36px]"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t.cookbook.editAction}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(recipe.id)}
                          aria-label={t.cookbook.deleteAction}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#B9684C] hover:bg-[#FAF5ED] min-h-[36px]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t.cookbook.deleteAction}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
