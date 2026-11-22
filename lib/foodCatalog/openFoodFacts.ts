import { CatalogFoodItem } from './search';

function safeNonNegative(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export async function fetchOpenFoodFactsByBarcode(barcode: string): Promise<CatalogFoodItem | null> {
  const cleanBarcode = barcode.trim().replace(/\D/g, '');
  if (!cleanBarcode || cleanBarcode.length < 6) {
    return null;
  }

  try {
    const url = `https://world.openfoodfacts.org/api/v2/product/${cleanBarcode}.json?fields=product_name,product_name_pt,brands,nutriments,serving_size,serving_quantity,code`;

    const response = await fetch(url, {
      headers: {
        'User-Agent': 'MeuRastreadorMetabolico - Web/App - Version 1.0',
        Accept: 'application/json',
      },
      next: { revalidate: 86400 },
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    if (data.status !== 1 || !data.product) {
      return null;
    }

    const p = data.product;
    const nutriments = p.nutriments || {};

    const name = String(p.product_name_pt || p.product_name || `Produto (${cleanBarcode})`).trim();
    const brand = String(p.brands || 'Industrializado').trim();

    // Sempre padronizado na base 100g / 100ml para evitar erro 100x com unidades ("unidade", "colheres")
    const rawEnergyKj = safeNonNegative(nutriments['energy_100g'], -1);
    const calories100g = safeNonNegative(
      nutriments['energy-kcal_100g'] ?? (rawEnergyKj >= 0 ? rawEnergyKj / 4.184 : 0),
      0,
    );

    const protein100g = safeNonNegative(nutriments['proteins_100g'], 0);
    const carbs100g = safeNonNegative(nutriments['carbohydrates_100g'], 0);
    const fat100g = safeNonNegative(nutriments['fat_100g'], 0);
    const fiber100g =
      nutriments['fiber_100g'] !== undefined && nutriments['fiber_100g'] !== null
        ? safeNonNegative(nutriments['fiber_100g'], 0)
        : null;
    const sodium100g =
      nutriments['sodium_100g'] !== undefined && nutriments['sodium_100g'] !== null
        ? safeNonNegative(nutriments['sodium_100g'], 0) * 1000
        : null;

    // Como os nutrientes são por 100g/100ml, servingUnit só pode ser 'ml' (líquidos) ou 'g'
    let servingUnit: 'g' | 'ml' = 'g';
    if (typeof p.serving_size === 'string' && /\bml\b/i.test(p.serving_size)) {
      servingUnit = 'ml';
    }

    return {
      id: `off-${cleanBarcode}`,
      name: name.slice(0, 100),
      brand: brand.slice(0, 50),
      barcode: cleanBarcode,
      category: 'Industrializados',
      servingSize: 100,
      servingUnit,
      calories: Math.round(calories100g * 10) / 10,
      protein: Math.round(protein100g * 10) / 10,
      carbs: Math.round(carbs100g * 10) / 10,
      fat: Math.round(fat100g * 10) / 10,
      fiber: fiber100g !== null ? Math.round(fiber100g * 10) / 10 : null,
      sodium: sodium100g !== null ? Math.round(sodium100g) : null,
      isCustom: false,
    };
  } catch (err) {
    console.error('[openFoodFacts] Erro ao buscar código de barras:', err);
    return null;
  }
}
