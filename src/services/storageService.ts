import { Recipe } from '../types/recipe';
import { createSampleRecipes } from '../data/sampleRecipes';

/**
 * Storage Service (Demo Local Persistence)
 * Abstracts recipe CRUD & media metadata so it can later map directly to
 * FastAPI endpoints + Amazon S3 presigned URLs.
 */

const RECIPES_STORAGE_PREFIX = 'andaaz_se_recipes_v1_';

function getStorageKey(userId: string): string {
  return `${RECIPES_STORAGE_PREFIX}${userId}`;
}

export const storageService = {
  getRecipes(userId: string): Recipe[] {
    try {
      const key = getStorageKey(userId);
      const raw = localStorage.getItem(key);
      if (!raw) {
        const seeded = createSampleRecipes(userId);
        localStorage.setItem(key, JSON.stringify(seeded));
        return seeded;
      }
      const parsed = JSON.parse(raw) as Recipe[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return createSampleRecipes(userId);
    }
  },

  saveRecipes(userId: string, recipes: Recipe[]): void {
    try {
      localStorage.setItem(getStorageKey(userId), JSON.stringify(recipes));
    } catch (err) {
      console.error('Failed to persist recipes to local storage:', err);
    }
  },

  saveRecipe(userId: string, recipe: Recipe): Recipe[] {
    const existing = this.getRecipes(userId);
    const idx = existing.findIndex((r) => r.id === recipe.id);
    const next =
      idx === -1
        ? [recipe, ...existing]
        : existing.map((r) => (r.id === recipe.id ? recipe : r));
    this.saveRecipes(userId, next);
    return next;
  },

  deleteRecipe(userId: string, recipeId: string): Recipe[] {
    const existing = this.getRecipes(userId);
    const next = existing.filter((r) => r.id !== recipeId);
    this.saveRecipes(userId, next);
    return next;
  },

  restoreSampleRecipes(userId: string): Recipe[] {
    const existing = this.getRecipes(userId);
    const samples = createSampleRecipes(userId);
    const existingIds = new Set(existing.map((r) => r.id));
    const missingSamples = samples.filter((s) => !existingIds.has(s.id));
    const next = [...existing, ...missingSamples];
    this.saveRecipes(userId, next);
    return next;
  },
};
