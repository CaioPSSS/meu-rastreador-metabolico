// ---------------------------------------------------------------------------
// Cliente OpenRouter Unificado (Onda 1 — AUD-P1-14 / AUD-P1-17 / AUD-P2-06)
//
// Centraliza:
//   - AbortSignal.timeout por tentativa (impede travamento de função Vercel)
//   - Deduplicação de cadeia de modelos via Set
//   - Verificação obrigatória de !result.error
//   - Parâmetros determinísticos (temperature, response_format, max_tokens)
//   - Privacidade LGPD / ZDR (provider.data_collection: 'deny')
//   - Parser JSON balanceado por pilha (substitui regex gulosa /\{[\s\S]*\}/)
//   - Telemetria estruturada (model, latencyMs, usage) + truncamento de erros
// ---------------------------------------------------------------------------

export type OpenRouterMessageContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

export interface OpenRouterMessage {
  role: 'system' | 'user' | 'assistant';
  content: OpenRouterMessageContent;
}

export interface OpenRouterCallOptions<T> {
  apiKey?: string;
  models: Array<string | undefined | null>;
  messages: OpenRouterMessage[];
  title: string;
  logTag: string;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  /**
   * Parser/validador executado DENTRO do loop de fallback:
   * se retornar null, o cliente continua automaticamente para o próximo modelo.
   */
  parse: (rawContent: string) => T | null;
}

export interface OpenRouterCallResult<T> {
  data: T;
  model: string;
  latencyMs: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export const DEFAULT_TEXT_MODELS = [
  'google/gemini-2.5-flash',
  'deepseek/deepseek-chat-v3-0324',
  'openai/gpt-4o-mini',
] as const;

export const DEFAULT_VISION_MODELS = [
  'google/gemini-2.5-flash',
  'openai/gpt-4o-mini',
] as const;

/**
 * Extrai o primeiro objeto JSON sintaticamente balanceado de uma string de LLM,
 * ignorando markdown fences, chaves dentro de strings e blocos JSON subsequentes.
 */
export function extractJsonObject(rawText: string): Record<string, unknown> | null {
  if (!rawText || typeof rawText !== 'string') return null;

  // 1. Tenta parse direto primeiro (caminho rápido em jsonMode)
  const trimmed = rawText.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const direct = JSON.parse(trimmed);
      if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
        return direct as Record<string, unknown>;
      }
    } catch {
      // Prossegue para o extrator balanceado
    }
  }

  // 2. Varre todos os objetos balanceados `{ ... }` e retorna o primeiro JSON válido
  let idx = 0;
  while (idx < rawText.length) {
    const start = rawText.indexOf('{', idx);
    if (start === -1) break;

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < rawText.length; i++) {
      const ch = rawText[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const candidate = rawText.slice(start, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>;
            }
          } catch {
            // Tenta próximo bloco `{...}`
          }
          idx = i + 1;
          break;
        }
      }
    }

    if (depth !== 0) {
      idx = start + 1;
    }
  }

  return null;
}

/**
 * Deduplica lista de modelos removendo vazios/duplicados preservando ordem de prioridade.
 */
export function deduplicateModels(models: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of models) {
    const cleaned = typeof m === 'string' ? m.trim() : '';
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

/**
 * Executa uma chamada OpenRouter com fallback automático, timeout e validação dentro do loop.
 */
export async function callOpenRouterWithFallback<T>(
  options: OpenRouterCallOptions<T>,
): Promise<OpenRouterCallResult<T>> {
  const apiKey = options.apiKey || process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error('Serviço de IA não configurado no servidor.');
  }

  const models = deduplicateModels(options.models);
  if (models.length === 0) {
    throw new Error('Nenhum modelo de IA configurado.');
  }

  const timeoutMs = options.timeoutMs ?? 20_000;
  const errors: string[] = [];

  for (const model of models) {
    const startedAt = Date.now();
    try {
      const requestBody: Record<string, unknown> = {
        model,
        messages: options.messages,
        temperature: options.temperature ?? (options.jsonMode ? 0.1 : 0.3),
        provider: {
          data_collection: 'deny',
        },
      };

      if (options.maxTokens !== undefined) {
        requestBody.max_tokens = options.maxTokens;
      }

      if (options.jsonMode) {
        requestBody.response_format = { type: 'json_object' };
      }

      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://meu-rastreador-metabolico.vercel.app',
          'X-Title': options.title,
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const latencyMs = Date.now() - startedAt;

      if (!response.ok) {
        const errText = (await response.text()).slice(0, 200);
        errors.push(`${model} (HTTP ${response.status})`);
        console.warn(`[${options.logTag}] Modelo ${model} retornou HTTP ${response.status} (${latencyMs}ms):`, errText);
        continue;
      }

      const result = await response.json();
      if (result?.error) {
        errors.push(`${model} (API error)`);
        console.warn(`[${options.logTag}] Modelo ${model} retornou erro no payload (${latencyMs}ms):`, JSON.stringify(result.error).slice(0, 200));
        continue;
      }

      const content: unknown = result?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.trim().length === 0) {
        errors.push(`${model} (empty content)`);
        console.warn(`[${options.logTag}] Modelo ${model} retornou conteúdo vazio (${latencyMs}ms).`);
        continue;
      }

      const parsed = options.parse(content);
      if (parsed === null) {
        errors.push(`${model} (invalid format)`);
        console.warn(`[${options.logTag}] Modelo ${model} falhou na validação da resposta (${latencyMs}ms).`);
        continue;
      }

      const usage = result?.usage
        ? {
            promptTokens: typeof result.usage.prompt_tokens === 'number' ? result.usage.prompt_tokens : undefined,
            completionTokens: typeof result.usage.completion_tokens === 'number' ? result.usage.completion_tokens : undefined,
            totalTokens: typeof result.usage.total_tokens === 'number' ? result.usage.total_tokens : undefined,
          }
        : undefined;

      console.log(
        `[${options.logTag}] Sucesso:`,
        JSON.stringify({ model: result.model || model, latencyMs, usage }),
      );

      return {
        data: parsed,
        model: result.model || model,
        latencyMs,
        usage,
      };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const errMsg = err instanceof Error ? err.message.slice(0, 150) : String(err).slice(0, 150);
      errors.push(`${model} (${errMsg})`);
      console.warn(`[${options.logTag}] Erro no modelo ${model} (${latencyMs}ms):`, errMsg);
    }
  }

  throw new Error(`[${options.logTag}] Todos os modelos falharam: ${errors.join(' | ')}`);
}
