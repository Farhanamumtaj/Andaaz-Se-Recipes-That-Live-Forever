import React, { useState } from 'react';
import { Plus, Trash2, AlertCircle } from 'lucide-react';
import { LANGUAGE_OPTIONS } from '../i18n';
import { TranslationDictionary } from '../i18n/types';
import {
  IngredientItem,
  LanguageCode,
  QuantityStatus,
  Recipe,
  RecipeCategory,
  RecipeStep,
} from '../types/recipe';

interface RecipeEditorViewProps {
  t: TranslationDictionary;
  recipe: Recipe;
  interfaceLanguage: LanguageCode;
  onSave: (updated: Recipe) => Promise<void> | void;
  onCancel: () => void;
}

export const RecipeEditorView: React.FC<RecipeEditorViewProps> = ({
  t,
  recipe,
  interfaceLanguage,
  onSave,
  onCancel,
}) => {
  const [editLang, setEditLang] = useState<LanguageCode>(
    recipe.defaultRecipeLanguage || interfaceLanguage
  );
  const [draft, setDraft] = useState<Recipe>(() => {
    const cloned = JSON.parse(JSON.stringify(recipe)) as Recipe;
    return {
      ...cloned,
      category: cloned.category || 'other',
      spokenLanguage: cloned.spokenLanguage || 'unknown',
    };
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const updateLocalized = (
    loc: { en: string; ta: string; hi: string },
    value: string
  ) => ({
    ...loc,
    [editLang]: value,
  });

  const handleAddIngredient = () => {
    const nextIng: IngredientItem = {
      id: `ing-${Date.now()}`,
      name: { en: '', ta: '', hi: '' },
      quantity: {
        en: 'Unknown – confirmation required',
        ta: 'தெரியவில்லை – உறுதிப்படுத்தல் தேவை',
        hi: 'अज्ञात – पुष्टि आवश्यक',
      },
      quantityStatus: 'unknown',
      evidenceTimestamp: '00:00',
    };
    setDraft((prev) => ({
      ...prev,
      ingredients: [...prev.ingredients, nextIng],
    }));
  };

  const handleRemoveIngredient = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      ingredients: prev.ingredients.filter((ing) => ing.id !== id),
    }));
  };

  const handleAddStep = () => {
    const nextStep: RecipeStep = {
      id: `step-${Date.now()}`,
      stepNumber: draft.steps.length + 1,
      instruction: { en: '', ta: '', hi: '' },
      visualCue: { en: '', ta: '', hi: '' },
      evidenceTimestamp: '00:00',
      quantityConfidence: 'known',
    };
    setDraft((prev) => ({
      ...prev,
      steps: [...prev.steps, nextStep],
    }));
  };

  const handleRemoveStep = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps
        .filter((s) => s.id !== id)
        .map((s, idx) => ({ ...s, stepNumber: idx + 1 })),
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setErrorMsg(null);

    const currentTitle = (
      draft.title?.[editLang] ||
      draft.title?.en ||
      draft.title?.ta ||
      draft.title?.hi ||
      ''
    ).trim();
    if (
      !currentTitle ||
      !draft.cookName.trim() ||
      draft.ingredients.length === 0 ||
      draft.steps.length === 0
    ) {
      setErrorMsg(t.editor.validationError);
      return;
    }

    const sanitizedIngredients = draft.ingredients.map((ing) => {
      const nameVal = ing.name?.[editLang] || ing.name?.en || ing.name?.ta || ing.name?.hi || '';
      const qtyVal = ing.quantity?.[editLang] || ing.quantity?.en || ing.quantity?.ta || ing.quantity?.hi || '';
      return {
        ...ing,
        name: {
          en: ing.name?.en || nameVal,
          ta: ing.name?.ta || nameVal,
          hi: ing.name?.hi || nameVal,
        },
        quantity: {
          en: ing.quantity?.en || qtyVal,
          ta: ing.quantity?.ta || qtyVal,
          hi: ing.quantity?.hi || qtyVal,
        },
      };
    });

    const sanitizedSteps = draft.steps.map((step, idx) => {
      const instVal =
        step.instruction?.[editLang] ||
        step.instruction?.en ||
        step.instruction?.ta ||
        step.instruction?.hi ||
        '';
      const cueVal =
        step.visualCue?.[editLang] ||
        step.visualCue?.en ||
        step.visualCue?.ta ||
        step.visualCue?.hi ||
        '';
      return {
        ...step,
        stepNumber: idx + 1,
        instruction: {
          en: step.instruction?.en || instVal,
          ta: step.instruction?.ta || instVal,
          hi: step.instruction?.hi || instVal,
        },
        visualCue: {
          en: step.visualCue?.en || cueVal,
          ta: step.visualCue?.ta || cueVal,
          hi: step.visualCue?.hi || cueVal,
        },
      };
    });

    setIsSaving(true);
    try {
      await onSave({
        ...draft,
        ingredients: sanitizedIngredients,
        steps: sanitizedSteps,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save recipe.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EBD8C4] pb-5">
        <div>
          <h1 className="font-editorial text-3xl font-medium text-[#3D3029]">
            {t.editor.title}
          </h1>
          <p className="mt-1 text-sm text-[#49372D]/80">{t.editor.subtitle}</p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-[#49372D]/75">
            {t.editor.editingLanguageLabel}:
          </span>
          <div className="inline-flex rounded-lg border border-[#EBD8C4] bg-white p-1">
            {LANGUAGE_OPTIONS.map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => setEditLang(opt.code)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                  editLang === opt.code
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

      <form onSubmit={handleSubmit} noValidate className="space-y-8">
        {/* Core Details */}
        <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label className="block text-sm font-medium text-[#3D3029] mb-1.5">
                {t.editor.recipeTitleLabel}
              </label>
              <input
                type="text"
                value={draft.title[editLang]}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    title: updateLocalized(prev.title, e.target.value),
                  }))
                }
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none min-h-[42px]"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-[#3D3029] mb-1.5">
                {t.editor.cookNameLabel}
              </label>
              <input
                type="text"
                value={draft.cookName}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, cookName: e.target.value }))
                }
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none min-h-[42px]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#3D3029] mb-1.5">
                {t.editor.categoryLabel}
              </label>
              <select
                value={draft.category || 'other'}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    category: e.target.value as RecipeCategory,
                  }))
                }
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-3 py-2 text-sm text-[#3D3029] min-h-[42px]"
              >
                {(Object.keys(t.cookbook.categories) as RecipeCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {t.cookbook.categories[cat]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#3D3029] mb-1.5">
                {t.editor.prepTimeLabel}
              </label>
              <input
                type="number"
                min={0}
                value={draft.prepTimeMinutes}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    prepTimeMinutes: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-3 py-2 text-sm text-[#3D3029] tabular-nums min-h-[42px]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#3D3029] mb-1.5">
                {t.editor.cookTimeLabel}
              </label>
              <input
                type="number"
                min={0}
                value={draft.cookTimeMinutes}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    cookTimeMinutes: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-3 py-2 text-sm text-[#3D3029] tabular-nums min-h-[42px]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#3D3029] mb-1.5">
                {t.editor.servingsLabel}
              </label>
              <input
                type="number"
                min={1}
                value={draft.servings}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    servings: Math.max(1, Number(e.target.value) || 1),
                  }))
                }
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-3 py-2 text-sm text-[#3D3029] tabular-nums min-h-[42px]"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-[#3D3029] mb-1.5">
              {t.editor.storyNoteLabel}
            </label>
            <textarea
              rows={2}
              value={draft.storyNote[editLang]}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  storyNote: updateLocalized(prev.storyNote, e.target.value),
                }))
              }
              className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 p-3 text-sm text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none"
            />
          </div>
        </section>

        {/* Ingredients Editor */}
        <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-4">
          <div className="flex items-center justify-between gap-4 border-b border-[#EBD8C4] pb-3">
            <h2 className="font-editorial text-xl font-medium text-[#3D3029]">
              {t.editor.ingredientsHeading}
            </h2>
            <button
              type="button"
              onClick={handleAddIngredient}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#FAF5ED] border border-[#EBD8C4] hover:bg-[#EBD8C4]/60 px-3 py-1.5 text-xs font-semibold text-[#3D3029]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t.editor.addIngredient}</span>
            </button>
          </div>

          <div className="space-y-3">
            {draft.ingredients.map((ing) => (
              <div
                key={ing.id}
                className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center rounded-xl border border-[#EBD8C4]/80 bg-[#FAF5ED]/40 p-3"
              >
                <input
                  type="text"
                  value={ing.name[editLang]}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      ingredients: prev.ingredients.map((item) =>
                        item.id === ing.id
                          ? { ...item, name: updateLocalized(item.name, e.target.value) }
                          : item
                      ),
                    }))
                  }
                  placeholder={t.editor.ingredientNamePlaceholder}
                  className="sm:col-span-4 rounded-lg border border-[#EBD8C4] bg-white px-3 py-2 text-sm text-[#3D3029]"
                />
                <input
                  type="text"
                  value={ing.quantity[editLang]}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      ingredients: prev.ingredients.map((item) =>
                        item.id === ing.id
                          ? {
                              ...item,
                              quantity: updateLocalized(item.quantity, e.target.value),
                            }
                          : item
                      ),
                    }))
                  }
                  placeholder={t.editor.ingredientQtyPlaceholder}
                  className="sm:col-span-4 rounded-lg border border-[#EBD8C4] bg-white px-3 py-2 text-sm text-[#3D3029]"
                />
                <select
                  value={ing.quantityStatus}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      ingredients: prev.ingredients.map((item) =>
                        item.id === ing.id
                          ? { ...item, quantityStatus: e.target.value as QuantityStatus }
                          : item
                      ),
                    }))
                  }
                  className="sm:col-span-3 rounded-lg border border-[#EBD8C4] bg-white px-2.5 py-2 text-xs text-[#3D3029]"
                >
                  {(
                    Object.keys(t.recipeDetail.quantityStatuses) as QuantityStatus[]
                  ).map((st) => (
                    <option key={st} value={st}>
                      {t.recipeDetail.quantityStatuses[st]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => handleRemoveIngredient(ing.id)}
                  aria-label={t.editor.removeLabel}
                  className="sm:col-span-1 flex items-center justify-center p-2 text-[#B9684C] hover:text-[#3D3029]"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* Steps Editor */}
        <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-4">
          <div className="flex items-center justify-between gap-4 border-b border-[#EBD8C4] pb-3">
            <h2 className="font-editorial text-xl font-medium text-[#3D3029]">
              {t.editor.stepsHeading}
            </h2>
            <button
              type="button"
              onClick={handleAddStep}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#FAF5ED] border border-[#EBD8C4] hover:bg-[#EBD8C4]/60 px-3 py-1.5 text-xs font-semibold text-[#3D3029]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t.editor.addStep}</span>
            </button>
          </div>

          <div className="space-y-4">
            {draft.steps.map((step) => (
              <div
                key={step.id}
                className="rounded-xl border border-[#EBD8C4]/80 bg-[#FAF5ED]/40 p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="font-editorial font-semibold text-[#C97852] tabular-nums">
                    {step.stepNumber.toString().padStart(2, '0')}.
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={step.evidenceTimestamp}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          steps: prev.steps.map((s) =>
                            s.id === step.id
                              ? { ...s, evidenceTimestamp: e.target.value }
                              : s
                          ),
                        }))
                      }
                      placeholder={t.editor.stepTimestampPlaceholder}
                      className="w-20 rounded-lg border border-[#EBD8C4] bg-white px-2.5 py-1 text-xs font-mono text-[#3D3029]"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveStep(step.id)}
                      aria-label={t.editor.removeLabel}
                      className="p-1.5 text-[#B9684C] hover:text-[#3D3029]"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <textarea
                  rows={2}
                  value={step.instruction[editLang]}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      steps: prev.steps.map((s) =>
                        s.id === step.id
                          ? {
                              ...s,
                              instruction: updateLocalized(s.instruction, e.target.value),
                            }
                          : s
                      ),
                    }))
                  }
                  placeholder={t.editor.stepInstructionPlaceholder}
                  className="w-full rounded-lg border border-[#EBD8C4] bg-white p-2.5 text-sm text-[#3D3029]"
                />

                <input
                  type="text"
                  value={step.visualCue[editLang]}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      steps: prev.steps.map((s) =>
                        s.id === step.id
                          ? {
                              ...s,
                              visualCue: updateLocalized(s.visualCue, e.target.value),
                            }
                          : s
                      ),
                    }))
                  }
                  placeholder={t.editor.stepCuePlaceholder}
                  className="w-full rounded-lg border border-[#EBD8C4] bg-white px-3 py-2 text-sm text-[#49372D]"
                />
              </div>
            ))}
          </div>
        </section>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl border border-[#B9684C]/40 bg-[#B9684C]/10 px-4 py-3 text-sm text-[#3D3029] flex items-start gap-2.5"
          >
            <AlertCircle className="h-4 w-4 text-[#B9684C] shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={isSaving}
            onClick={onCancel}
            className="rounded-xl border border-[#EBD8C4] bg-white hover:bg-[#FAF5ED] disabled:opacity-60 text-[#3D3029] text-sm font-semibold px-5 py-2.5 min-h-[44px]"
          >
            {t.editor.cancel}
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="rounded-xl bg-[#C97852] hover:bg-[#B9684C] disabled:opacity-60 text-white text-sm font-semibold px-6 py-2.5 min-h-[44px]"
          >
            {isSaving ? t.common.loading : t.editor.saveChanges}
          </button>
        </div>
      </form>
    </div>
  );
};
