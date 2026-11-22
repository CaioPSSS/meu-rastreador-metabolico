import { describe, expect, it } from 'vitest';
import { deduplicateModels, extractJsonObject } from '@/lib/ai/openRouterClient';
import { parseRecallJson } from '@/lib/ai/dietaryRecallEstimate';
import { cleanNumber, parseOcrJson } from '@/lib/ai/nutritionOcr';
import { parseMealVisionJson } from '@/lib/ai/mealVisionEstimate';
import { parseArbiterResponse } from '@/lib/recalibrationService';
import { extractRecommendations } from '@/app/api/cron/ai-analysis/route';

describe('OpenRouter Client & AI Parsers', () => {
  it('extracts balanced JSON objects even when multiple JSON blocks appear', () => {
    const raw = 'Nota: {"a": 1} e {"b": {"c": "}"}}';
    expect(extractJsonObject(raw)).toEqual({ a: 1 });

    const fenced = '```json\n{"shouldAdjust": false, "newTarget": 2100}\n```\nOutro {"ignored": 1}';
    expect(extractJsonObject(fenced)).toEqual({ shouldAdjust: false, newTarget: 2100 });
    expect(deduplicateModels(['m1', 'm2', 'm1', null, ''])).toEqual(['m1', 'm2']);
  });

  it('parses dietary recall JSON: allows 0 kcal fasting, rejects {}, reconciles negatives & bounds', () => {
    expect(parseRecallJson('{}')).toBeNull();

    const fasting = parseRecallJson(
      JSON.stringify({
        items: [],
        totals: { calories: 0, protein: 0, carbs: 0, fat: 0 },
      }),
    );
    expect(fasting).not.toBeNull();
    expect(fasting?.totals.calories).toBe(0);
    expect(fasting?.totals.minCalories).toBe(0);
    expect(fasting?.totals.maxCalories).toBe(0);

    const negTotals = parseRecallJson(
      JSON.stringify({
        items: [{ name: 'Arroz', estimatedPortion: '200g', calories: 260, protein: 5, carbs: 56, fat: 1 }],
        totals: { calories: -100, protein: -5, carbs: 56, fat: 1, minCalories: 400, maxCalories: 100 },
      }),
    );
    expect(negTotals?.totals.calories).toBe(260);
    expect(negTotals!.totals.minCalories).toBeLessThanOrEqual(negTotals!.totals.calories);
    expect(negTotals!.totals.calories).toBeLessThanOrEqual(negTotals!.totals.maxCalories);
  });

  it('parses nutrition OCR JSON: rejects {}, fixes PT-BR thousands & parentheticals', () => {
    expect(cleanNumber('30g (120 kcal)')).toBe(30);
    expect(cleanNumber('1.200 mg')).toBe(1200);
    expect(cleanNumber('2,5g')).toBe(2.5);
    expect(parseOcrJson('{}')).toBeNull();

    const parsed = parseOcrJson(
      JSON.stringify({
        name: 'Whey Concentrado',
        servingSize: '30g (1 scoop)',
        servingUnit: 'g',
        calories: '120 kcal',
        protein: '24g',
        carbs: '3g',
        fat: '1,5g',
        sodium: '1.200 mg',
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.servingSize).toBe(30);
    expect(parsed?.fat).toBe(1.5);
    expect(parsed?.sodium).toBe(1200);
  });

  it('parses meal vision JSON: preserves 0g and clamps negatives', () => {
    const parsed = parseMealVisionJson(
      JSON.stringify({
        itens_analisados: [
          {
            nome_alimento: 'Sal',
            massa_estimada_g: 0,
            energia_kcal: -5,
            macronutrientes: { proteinas_g: 0, carboidratos_g: 0, gorduras_g: 0 },
          },
          {
            nome_alimento: 'Frango grelhado',
            massa_estimada_g: 150,
            energia_kcal: 240,
            macronutrientes: { proteinas_g: 45, carboidratos_g: 0, gorduras_g: 5 },
          },
        ],
        totais_refeicao: { energia_total_kcal: 240 },
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.components[0].estimatedGrams).toBe(0);
    expect(parsed?.components[0].calories).toBe(0);
    expect(parsed?.totals.totalCalories).toBe(240);
  });

  it('parses arbiter decisions and extracts only numbered/bulleted recommendations', () => {
    expect(parseArbiterResponse('invalid')).toBeNull();
    expect(parseArbiterResponse('{"shouldAdjust": "yes"}')).toBeNull();
    const ok = parseArbiterResponse(
      '{"shouldAdjust": true, "newTarget": 2100, "delta": -100, "confidence": "high", "reasoning": "Platô de 14 dias."}',
    );
    expect(ok?.newTarget).toBe(2100);

    const report = `📊 *Resumo:* Ok.
🎯 *Plano de Ação:* Na semana anterior você cumpriu 2 das 3 diretrizes planejadas.
*1. Manter proteína diária acima de 165g em 4 refeições.*
2. Atingir 3L de água antes das 20h todos os dias.
3. Registrar pesagem em jejum pelo menos 4x na semana.`;
    const recs = extractRecommendations(report);
    expect(recs).toHaveLength(3);
    expect(recs.some((r) => r.includes('semana anterior'))).toBe(false);
  });
});
