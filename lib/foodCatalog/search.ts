import tacoDataRaw from './tacoData.json';

export interface CatalogFoodItem {
  id: string;
  name: string;
  brand?: string | null;
  category?: string | null;
  barcode?: string | null;
  servingSize: number;
  servingUnit: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber?: number | null;
  sodium?: number | null;
  isCustom?: boolean;
}

const TACO_ITEMS: CatalogFoodItem[] = tacoDataRaw as CatalogFoodItem[];

export function normalizeSearchText(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Busca rápida com ordenação por relevância (prefixo > frase exata > todos os termos AND > termos parciais),
 * com filtro opcional por categoria server-side (AUD-P1-21, AUD-P2-11).
 */
export function searchTacoFoods(
  query: string,
  limit = 120,
  category?: string | null,
): CatalogFoodItem[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit) || 120));
  const categoryNorm = category && category !== 'Todos' ? normalizeSearchText(category) : null;

  const pool = categoryNorm
    ? TACO_ITEMS.filter((item) => item.category && normalizeSearchText(item.category) === categoryNorm)
    : TACO_ITEMS;

  if (!query || query.trim().length === 0) {
    return pool.slice(0, safeLimit);
  }

  const q = normalizeSearchText(query);
  const terms = q.split(/\s+/).filter(Boolean);

  const scored = pool
    .map((item) => {
      const nameNorm = normalizeSearchText(item.name);
      const brandNorm = item.brand ? normalizeSearchText(item.brand) : '';
      const catNorm = item.category ? normalizeSearchText(item.category) : '';
      const combined = `${nameNorm} ${brandNorm} ${catNorm}`;

      let score = 0;

      if (nameNorm.startsWith(q)) {
        score += 120;
      } else if (nameNorm.includes(q)) {
        score += 65;
      }

      let matchedTerms = 0;
      for (const term of terms) {
        if (combined.includes(term)) {
          matchedTerms += 1;
          score += nameNorm.includes(term) ? 20 : 10;
        }
      }

      // Em buscas multi-termo, exige correspondência de todos os termos para evitar ruído OR excessivo
      if (terms.length > 1 && matchedTerms < terms.length) {
        return { item, score: 0 };
      }

      if (matchedTerms === terms.length && terms.length > 1) {
        score += 35;
      }

      return { item, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, safeLimit).map((entry) => entry.item);
}

export function getTacoCategories(): string[] {
  const seen = new Set<string>();
  for (const item of TACO_ITEMS) {
    if (item.category) seen.add(item.category);
  }
  return Array.from(seen);
}

export function getAllTacoFoods(): CatalogFoodItem[] {
  return TACO_ITEMS;
}
