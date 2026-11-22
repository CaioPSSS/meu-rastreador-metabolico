import { describe, expect, it } from 'vitest';
import {
  isoDateSchema,
  mealPostSchema,
  nonFutureIsoDateSchema,
  setupPatchSchema,
  setupPostSchema,
} from '@/lib/validation';
import { getAllTacoFoods, getTacoCategories, searchTacoFoods } from '@/lib/foodCatalog/search';

describe('Zod API Validation', () => {
  it('validates calendar dates and rejects future/impossible dates', () => {
    expect(isoDateSchema.safeParse('2026-02-30').success).toBe(false);
    expect(nonFutureIsoDateSchema.safeParse('2099-01-01').success).toBe(false);
    expect(
      setupPostSchema.safeParse({
        age: 30,
        height: 175,
        weight: 75,
        gender: 'M',
        activityLevel: 1.55,
        goal: 'loss',
        weeklyRate: -0.5,
      }).success,
    ).toBe(true);
    expect(
      setupPatchSchema.safeParse({
        goal: 'gain',
        weeklyRate: 0.25,
        recalculateTarget: true,
      }).success,
    ).toBe(true);
    expect(setupPatchSchema.safeParse({}).success).toBe(false);
    expect(
      mealPostSchema.safeParse({
        action: 'add_items_batch',
        mealId: 'virtual:2026-11-21:0:Café da Manhã',
        items: [
          {
            name: 'Frango',
            amount: 150,
            unit: 'g',
            calories: 240,
            protein: 45,
            carbs: 0,
            fat: 5,
            source: 'vision_ai',
          },
        ],
      }).success,
    ).toBe(true);
  });
});

describe('TACO Food Catalog & Search', () => {
  it('returns all 95 items, supports server-side category filter, and fixes TACO nutrition consistency', () => {
    const all = getAllTacoFoods();
    expect(all.length).toBeGreaterThanOrEqual(95);

    const categories = getTacoCategories();
    expect(categories.length).toBeGreaterThanOrEqual(15);

    // Every single TACO category returns items cleanly (fixes AUD-P1-21 empty categories)
    for (const cat of categories) {
      expect(searchTacoFoods('', 120, cat).length).toBeGreaterThan(0);
    }

    // Multi-word AND search finds exact match without unrelated noise
    const chicken = searchTacoFoods('peito frango grelhado', 10);
    expect(chicken.length).toBeGreaterThan(0);
    expect(chicken[0].id).toBe('taco-1');

    // Olive oil uses g (100g = 884 kcal) and no item has fiber > carbs
    const oliveOil = all.find((f) => f.id === 'taco-130');
    expect(oliveOil?.servingUnit).toBe('g');
    for (const item of all) {
      if (item.fiber !== null && item.fiber !== undefined) {
        expect(item.fiber).toBeLessThanOrEqual(item.carbs + 0.01);
      }
    }
  });
});
