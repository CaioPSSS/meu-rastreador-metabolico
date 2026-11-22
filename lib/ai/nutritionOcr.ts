import {
  DEFAULT_VISION_MODELS,
  callOpenRouterWithFallback,
  extractJsonObject,
} from './openRouterClient';

export interface ExtractedNutritionLabel {
  productName: string;
  brand?: string;
  servingSize: number;
  servingUnit: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber?: number;
  sodium?: number;
  notes?: string;
}

const OCR_SYSTEM_PROMPT = `Você é um leitor de visão computacional especializado em tabelas de informação nutricional de alimentos (padrão ANVISA brasileiro e internacional).
Analise a imagem da tabela nutricional fornecida e extraia os valores nutricionais com máxima precisão.

Instruções:
1. Extraia os dados referentes à PORÇÃO informada (ou 100g se não houver porção explícita).
2. Se houver duas colunas (ex: 100g vs Porção), PREFIRA a porção de consumo (ex: 30g, 50g, 2 colheres) OU normalize para a porção indicada.
3. Extraia valores numéricos puros (sem unidades, sem parênteses, sem %VD):
   - Nome do produto (se visível no rótulo, senão "Alimento Escaneado")
   - Marca (se visível)
   - Tamanho da porção numérica (> 0, ex: 30) e unidade ("g", "ml", "un")
   - Valor energético / Calorias (em kcal, >= 0)
   - Proteínas (em gramas, >= 0)
   - Carboidratos totais (em gramas, >= 0)
   - Gorduras totais (em gramas, >= 0)
   - Fibra alimentar (em gramas, se presente, >= 0)
   - Sódio (em mg, se presente, >= 0)
4. Retorne APENAS um objeto JSON válido no seguinte formato estrito:
{
  "productName": "Nome do Alimento",
  "brand": "Marca",
  "servingSize": 30,
  "servingUnit": "g",
  "calories": 140,
  "protein": 6.5,
  "carbs": 18.0,
  "fat": 4.5,
  "fiber": 2.0,
  "sodium": 110,
  "notes": "Valores extraídos da porção de 30g"
}`;

/**
 * Extrai com segurança apenas o PRIMEIRO token numérico de uma string,
 * tratando corretamente formato brasileiro de milhar ("1.200 mg" → 1200)
 * e decimal com vírgula ("18,2g (6% VD)" → 18.2), sem concatenar números
 * subsequentes ("30g (120 kcal)" → 30, nunca 30120).
 */
export function cleanNumber(val: unknown, fallback = 0): number {
  if (val === undefined || val === null) return fallback;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : fallback;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return fallback;
    // Captura o primeiro número (com opcional separador de milhar BR e/ou decimal)
    const match = /-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:[.,]\d+)?/.exec(trimmed);
    if (!match) return fallback;
    let token = match[0];
    if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(token)) {
      // Formato BR: pontos são milhares, vírgula é decimal (ex.: "1.200,5" → "1200.5")
      token = token.replace(/\./g, '').replace(',', '.');
    } else {
      token = token.replace(',', '.');
    }
    const num = parseFloat(token);
    return Number.isFinite(num) ? num : fallback;
  }
  return fallback;
}

function cleanNonNegative(val: unknown, fallback = 0): number {
  const n = cleanNumber(val, fallback);
  return n >= 0 ? n : fallback;
}

export function parseOcrJson(rawText: string): ExtractedNutritionLabel | null {
  const data = extractJsonObject(rawText);
  if (!data) return null;

  // Rejeita objeto vazio `{}` para não abortar o fallback de modelos!
  const hasAnyNutritionField =
    data.calories !== undefined ||
    data.protein !== undefined ||
    data.carbs !== undefined ||
    data.fat !== undefined;

  if (!hasAnyNutritionField) {
    return null;
  }

  const rawServingSize = cleanNumber(data.servingSize, 100);
  const servingSize = rawServingSize > 0 ? Math.round(rawServingSize * 10) / 10 : 100;

  return {
    productName:
      typeof data.productName === 'string' && data.productName.trim().length > 0
        ? data.productName.trim().slice(0, 150)
        : 'Alimento Identificado',
    brand:
      typeof data.brand === 'string' && data.brand.trim().length > 0
        ? data.brand.trim().slice(0, 100)
        : undefined,
    servingSize,
    servingUnit:
      typeof data.servingUnit === 'string' && data.servingUnit.trim().length > 0
        ? data.servingUnit.trim().slice(0, 30)
        : 'g',
    calories: Math.round(cleanNonNegative(data.calories, 0)),
    protein: Math.round(cleanNonNegative(data.protein, 0) * 10) / 10,
    carbs: Math.round(cleanNonNegative(data.carbs, 0) * 10) / 10,
    fat: Math.round(cleanNonNegative(data.fat, 0) * 10) / 10,
    fiber:
      data.fiber !== undefined && data.fiber !== null
        ? Math.round(cleanNonNegative(data.fiber, 0) * 10) / 10
        : undefined,
    sodium:
      data.sodium !== undefined && data.sodium !== null
        ? Math.round(cleanNonNegative(data.sodium, 0))
        : undefined,
    notes:
      typeof data.notes === 'string' && data.notes.trim().length > 0
        ? data.notes.trim().slice(0, 300)
        : undefined,
  };
}

export async function extractNutritionFromImage(base64Image: string): Promise<ExtractedNutritionLabel> {
  const formattedImageUrl = base64Image.startsWith('data:')
    ? base64Image
    : `data:image/jpeg;base64,${base64Image}`;

  try {
    const response = await callOpenRouterWithFallback({
      models: [process.env.OPENROUTER_OCR_MODEL, ...DEFAULT_VISION_MODELS],
      messages: [
        { role: 'system', content: OCR_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Extraia os dados nutricionais desta tabela:' },
            { type: 'image_url', image_url: { url: formattedImageUrl } },
          ],
        },
      ],
      title: 'Metabolic Tracker Nutrition OCR',
      logTag: 'nutritionOcr',
      temperature: 0.1,
      maxTokens: 600,
      jsonMode: true,
      timeoutMs: 25_000,
      parse: parseOcrJson,
    });
    return response.data;
  } catch {
    throw new Error(
      'Não foi possível extrair a tabela nutricional da imagem. Verifique a iluminação e enquadramento da foto.',
    );
  }
}
