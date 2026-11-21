import {
  ADHERENCE_TIERS,
  AdherenceTier,
  DietaryRecallEstimate,
  PROTEIN_TIERS,
  ProteinTier,
  RecallBreakdownItem,
} from '@/lib/retrospectiveConfig';

export interface TypicalMealProfileEntry {
  mealName: string;
  avgCalories: number;
  avgProtein: number;
  avgCarbs: number;
  avgFat: number;
  sampleCount: number;
}

export interface AlreadyTrackedContext {
  totalCalories: number;
  totalProtein: number;
  mealsSummary: string[];
}

export interface DietaryRecallPromptInput {
  date: string;
  recallText: string;
  adherenceTier: AdherenceTier;
  proteinTier?: ProteinTier | null;
  effectiveCalorieTarget: number;
  scaleEstimatedCalories: number;
  scaleEstimatedProtein: number;
  isPartial: boolean;
  alreadyTracked?: AlreadyTrackedContext | null;
  typicalMealProfile: TypicalMealProfileEntry[];
}

const RECALL_SYSTEM_PROMPT = `Você é um nutricionista clínico brasileiro e especialista em estimativa quantitativa de recordatórios alimentares (24h/retrospectivos), usando como referência principal a Tabela TACO e porções usuais do Brasil.

Sua tarefa é estimar calorias e macronutrientes a partir do relato em texto livre do usuário, integrando:
1. O relato textual de alimentos/refeições do usuário.
2. A escala qualitativa escolhida pelo usuário (âncora de percepção global do dia).
3. O perfil histórico real de refeições típicas do usuário (quando ele disser "café normal", "almoço padrão da dieta", etc., USE os valores históricos dele em vez de chutar!).
4. O contexto de Dia Parcial: se o usuário já pesou parte do dia, estime EXCLUSIVAMENTE o restante não registrado (NUNCA some nem duplique os itens já pesados).

REGRAS DE ESTIMATIVA REALISTA:
- Considere gorduras de preparo, óleos de restaurante/self-service, molhos e bebidas relatadas (ou implícitas no preparo, ex.: bife à parmegiana, batata frita, pizza).
- Não aplique travas artificiais de mínimo ou máximo: se o usuário realmente comeu muito pouco (ex.: jejum/enjoo) ou exagerou pesado (ex.: rodízio/festa), reflita a realidade termodinâmica.
- Compare o total estimado pelo relato com a âncora da escala escolhida pelo usuário:
  - "aligned": diferença dentro de ~20% da âncora (ou coerente com o restante num dia parcial).
  - "text_lower_than_scale": os itens relatados somam bem menos do que o nível marcado na escala (sinal típico de petiscos/bebidas/porções esquecidas — aponte isso de forma útil e objetiva em alignmentNote).
  - "text_higher_than_scale": os itens relatados somam bem mais do que o nível marcado na escala (aponte isso em alignmentNote).
- Forneça um intervalo de incerteza realista (minCalories e maxCalories, geralmente ±12% a ±20% dependendo do detalhamento do texto).

Retorne EXCLUSIVAMENTE um objeto JSON válido (sem markdown, sem comentários fora do JSON) com este formato exato:
{
  "items": [
    {
      "name": "string (ex: 3 fatias de pizza calabresa)",
      "estimatedPortion": "string (ex: ~330g)",
      "calories": 0,
      "protein": 0,
      "carbs": 0,
      "fat": 0
    }
  ],
  "totals": {
    "calories": 0,
    "protein": 0,
    "carbs": 0,
    "fat": 0,
    "minCalories": 0,
    "maxCalories": 0
  },
  "scaleAlignment": "aligned",
  "alignmentNote": "string opcional em 1 frase curta (ou vazio se alinhado)"
}`;

interface RawRecallItem {
  name?: unknown;
  estimatedPortion?: unknown;
  calories?: unknown;
  protein?: unknown;
  carbs?: unknown;
  fat?: unknown;
}

function parseRecallJson(rawContent: string): DietaryRecallEstimate | null {
  try {
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const data = JSON.parse(jsonMatch[0]);

    const rawItems: RawRecallItem[] = Array.isArray(data.items) ? data.items : [];
    const items: RecallBreakdownItem[] = rawItems.map((item) => ({
      name: String(item.name || 'Item estimado'),
      estimatedPortion: item.estimatedPortion ? String(item.estimatedPortion) : undefined,
      calories: Math.max(0, Math.round(Number(item.calories) || 0)),
      protein: Math.max(0, Math.round((Number(item.protein) || 0) * 10) / 10),
      carbs: Math.max(0, Math.round((Number(item.carbs) || 0) * 10) / 10),
      fat: Math.max(0, Math.round((Number(item.fat) || 0) * 10) / 10),
    }));

    const sumCalories = items.reduce((acc, i) => acc + i.calories, 0);
    const sumProtein = items.reduce((acc, i) => acc + i.protein, 0);
    const sumCarbs = items.reduce((acc, i) => acc + i.carbs, 0);
    const sumFat = items.reduce((acc, i) => acc + i.fat, 0);

    const rawTotals = data.totals || {};
    const totalCalories = Math.max(0, Math.round(Number(rawTotals.calories) || sumCalories));
    const totalProtein = Math.max(0, Math.round((Number(rawTotals.protein) || sumProtein) * 10) / 10);
    const totalCarbs = Math.max(0, Math.round((Number(rawTotals.carbs) || sumCarbs) * 10) / 10);
    const totalFat = Math.max(0, Math.round((Number(rawTotals.fat) || sumFat) * 10) / 10);

    const minCalories = Math.max(
      0,
      Math.round(Number(rawTotals.minCalories) || totalCalories * 0.85),
    );
    const maxCalories = Math.max(
      totalCalories,
      Math.round(Number(rawTotals.maxCalories) || totalCalories * 1.15),
    );

    const validAlignments = new Set(['aligned', 'text_lower_than_scale', 'text_higher_than_scale']);
    const scaleAlignment = validAlignments.has(data.scaleAlignment)
      ? (data.scaleAlignment as DietaryRecallEstimate['scaleAlignment'])
      : 'aligned';

    const alignmentNote =
      typeof data.alignmentNote === 'string' && data.alignmentNote.trim().length > 0
        ? data.alignmentNote.trim()
        : undefined;

    if (items.length === 0 && totalCalories === 0) return null;

    return {
      items,
      totals: {
        calories: totalCalories,
        protein: totalProtein,
        carbs: totalCarbs,
        fat: totalFat,
        minCalories,
        maxCalories,
      },
      scaleAlignment,
      alignmentNote,
    };
  } catch (err) {
    console.error('[dietaryRecallEstimate] Falha no parse JSON:', err);
    return null;
  }
}

export async function estimateDietaryRecall(
  input: DietaryRecallPromptInput,
): Promise<DietaryRecallEstimate> {
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  if (!openRouterKey) {
    throw new Error('Chave OPENROUTER_API_KEY não configurada no servidor.');
  }

  const tierMeta = ADHERENCE_TIERS.find((t) => t.value === input.adherenceTier);
  const proteinMeta = input.proteinTier
    ? PROTEIN_TIERS.find((p) => p.value === input.proteinTier)
    : null;

  const profileLines =
    input.typicalMealProfile.length > 0
      ? input.typicalMealProfile
          .map(
            (m) =>
              `- ${m.mealName}: ~${m.avgCalories} kcal | ${m.avgProtein}g prot | ${m.avgCarbs}g carb | ${m.avgFat}g gord (base: ${m.sampleCount} registros)`,
          )
          .join('\n')
      : 'Sem histórico recente de refeições pesadas.';

  const partialBlock =
    input.isPartial && input.alreadyTracked
      ? `\nMODO: DIA PARCIAL (ESTIMAR APENAS O RESTANTE NÃO PESADO)
- Já pesado no dia: ${input.alreadyTracked.totalCalories} kcal | ${input.alreadyTracked.totalProtein}g proteína
- Refeições já registradas:\n${input.alreadyTracked.mealsSummary.map((s) => `  • ${s}`).join('\n')}
- IMPORTANTE: Retorne nos "items" e "totals" SOMENTE o que faltou registrar (o sistema somará automaticamente com os ${input.alreadyTracked.totalCalories} kcal já pesados).`
      : '\nMODO: DIA INTEIRO RETROSPECTIVO (estimar toda a ingestão do dia).';

  const userPrompt = `DATA: ${input.date}
META EFETIVA DO DIA (já com eat-back de exercício): ${input.effectiveCalorieTarget} kcal
ESCALA QUALITATIVA ESCOLHIDA: ${tierMeta?.label ?? input.adherenceTier} (${tierMeta?.description ?? ''}) → âncora de dia inteiro: ~${input.scaleEstimatedCalories} kcal
NÍVEL DE PROTEÍNA INDICADO: ${proteinMeta ? `${proteinMeta.label} (${proteinMeta.hint})` : 'Não especificado'} → referência: ~${input.scaleEstimatedProtein}g/dia
${partialBlock}

PERFIL HISTÓRICO REAL DAS REFEIÇÕES TÍPICAS DO USUÁRIO (últimos 14 dias exatos):
${profileLines}

RELATO DO USUÁRIO (RECORDATÓRIO ALIMENTAR):
"${input.recallText.trim()}"

Estime os itens, calorias, macros e intervalo de incerteza em JSON válido.`;

  const models = [
    process.env.OPENROUTER_MODEL,
    'google/gemini-2.5-flash',
    'deepseek/deepseek-chat-v3-0324',
    'openai/gpt-4o-mini',
  ].filter((m): m is string => Boolean(m));

  for (const model of models) {
    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${openRouterKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://meu-rastreador-metabolico.vercel.app',
          'X-Title': 'Metabolic Tracker Dietary Recall',
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: RECALL_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });

      if (response.ok) {
        const result = await response.json();
        const content: string | undefined = result.choices?.[0]?.message?.content;
        if (content && !result.error) {
          const parsed = parseRecallJson(content);
          if (parsed) return parsed;
        }
      } else {
        const errBody = await response.text();
        console.warn(`[dietaryRecallEstimate] Modelo ${model} retornou status ${response.status}:`, errBody.slice(0, 200));
      }
    } catch (err) {
      console.warn(`[dietaryRecallEstimate] Erro no modelo ${model}:`, err);
    }
  }

  throw new Error(
    'Não foi possível estimar o recordatório alimentar via IA no momento. Você ainda pode salvar usando a escala rápida.',
  );
}
