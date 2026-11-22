# Documentação Técnica — Metabolic Tracker

Este documento descreve a arquitetura real, modelos de dados, motor metabólico, segurança, integrações e operação em produção do **Metabolic Tracker**.

---

## 1. Stack & Requisitos

- **Runtime:** Node.js `>= 20` (CI em Node 24 LTS)
- **Framework:** Next.js `16.2.9` (App Router + Turbopack + `proxy.ts`)
- **UI:** React `19.2.4`, Tailwind CSS v4, Lucide Icons, Recharts (carregamento dinâmico `ssr: false`)
- **Banco de Dados:** PostgreSQL (Neon / Vercel Postgres) via Prisma `5.22.0`
- **Validação:** Zod v4 (`lib/validation.ts`) em todas as rotas de API
- **Testes & CI:** Vitest (`tests/*.test.ts`) + GitHub Actions (`.github/workflows/ci.yml`)
- **Fuso Horário Canônico:** `America/Sao_Paulo` (`lib/dateUtils.ts` via `Intl.DateTimeFormat`, imune ao UTC da Vercel)

---

## 2. Variáveis de Ambiente (Produção — Vercel)

| Variável | Obrigatória | Escopo / Uso |
|---|---|---|
| `POSTGRES_PRISMA_URL` | Sim | Conexão pooled Neon/PostgreSQL usada pelo Prisma em runtime |
| `POSTGRES_URL_NON_POOLING` | Sim | Conexão direta usada por `prisma db push` / `prisma migrate deploy` |
| `APP_PASSWORD` | **Sim (Prod)** | Senha/PIN do login web (`/login`) e `Authorization: Bearer <APP_PASSWORD>`. **Fail-closed em produção** se vazia |
| `SESSION_SECRET` (ou `AUTH_SECRET`) | **Recomendada** | Chave HMAC-SHA256 dos cookies `mt_session` (fallback derivado via HMAC de `APP_PASSWORD`) |
| `CRON_SECRET` | Sim (Cron) | Token exclusivo do cron semanal `GET /api/cron/ai-analysis` |
| `ECOSYSTEM_SYNC_SECRET` | Opcional | Token exclusivo da integração Personal-Trainer (`/api/integrations/trainer/*`) |
| `OPENROUTER_API_KEY` | Sim (IA) | Chave da OpenRouter para Árbitro, Narrativa, Recall, OCR e Visão |
| `OPENROUTER_MODEL` | Opcional | Override de modelo texto principal |
| `OPENROUTER_VISION_MODEL` | Opcional | Override de modelo visão (estimativa de prato) |
| `OPENROUTER_OCR_MODEL` | Opcional | Override de modelo OCR de rótulo nutricional |
| `AI_SYSTEM_PROMPT` | Opcional | Override de persona do relatório narrativo semanal |
| `CALLMEBOT_PHONE` / `CALLMEBOT_API_KEY` | Opcional | Notificação WhatsApp **privacy-safe** (ping curto sem dados clínicos na URL GET) |
| `NEXT_PUBLIC_APP_URL` | Opcional | URL pública para header `HTTP-Referer` e link de abertura no ping WhatsApp |

> **Isolamento de segredos:** `APP_PASSWORD`, `CRON_SECRET` e `ECOSYSTEM_SYNC_SECRET` nunca são aceitos fora de seus respectivos domínios.

---

## 3. Modelos de Dados (`prisma/schema.prisma`)

1. **`UserSettings`** (`id = "singleton"`): perfil (`age`, `height`, `gender`, `activityLevel`), fase (`goal`, `weeklyRate`), `currentCalorieTarget`, `previousCalorieTarget`, `lastRecalcAt`, `recalcReason`, `adherenceScaleConfig` (JSON).
2. **`TargetHistory`**: trilha auditável de cada ajuste de meta (`previousTarget`, `newTarget`, `delta`, `reason`, `goal`, `weeklyRate`, `reasoning`, `createdAt`).
3. **`DailyLog`** (`date` `"YYYY-MM-DD"` como `@id`): peso, calorias, `proteinConsumed`, `carbsConsumed`, `fatConsumed`, exercício (`caloriesBurned`, `trainingType`), sono, água, estresse, humor, cintura e metadados retrospectivos (`loggingMode`, `adherenceTier`, `proteinTier`, `retrospectiveCalories`, `retrospectiveProtein`, `retrospectiveCaloriesMin`, `retrospectiveCaloriesMax`, `recallText`, `recallBreakdown`, `updatedAt`).
4. **`WorkoutSession`**: sessões individuais de treino recebidas via Personal-Trainer webhook (`trainingType`, `workoutTitle`, `caloriesBurned`, `durationMin`, `sessionRpe`), agregadas diariamente em `DailyLog.caloriesBurned`.
5. **`AiReport`**: laudos semanais da IA (`content`, `isRead`, `weekSummary`, `recommendations`, `recalibration`), com índice composto `(isRead, createdAt DESC)`.
6. **`FoodItem`**: alimentos customizados e cache local do Open Food Facts (`barcode @unique`).
7. **`Meal` & `MealItem`**: refeições do dia e itens com rastreio de origem (`source`: `catalog | custom | quick_add | vision_ai | barcode | ocr`). `GET /api/meals` é **100% read-only** (retorna slots virtuais `virtual:...` até o primeiro `POST`).

### Guia de Migrações Prisma (Neon)
O script padrão `npm run build` executa `prisma db push && next build` para compatibilidade contínua com bancos Neon sem histórico de migrações. Quando desejar migrar para `prisma migrate deploy`:
1. Crie uma migration inicial: `npx prisma migrate dev --name init --create-only`
2. Marque o banco atual como baseline: `npx prisma migrate resolve --applied <nome_da_migration>`
3. Atualize o comando de build para `prisma migrate deploy && next build`.

---

## 4. Núcleo Metabólico & Sistema Retrospectivo

- **Arquivos-chave:** `lib/metabolicAlgo.ts`, `lib/motorSignals.ts`, `lib/recalibrationService.ts`, `lib/retrospectiveConfig.ts`, `lib/mealSync.ts`.
- **Portão Semanal Único:** mutações diárias (`POST /api/logs`, `POST /api/meals`, `POST /api/logs/retrospective`, `POST /api/integrations/trainer/activity`) **nunca** alteram `UserSettings.currentCalorieTarget`. Ajustes ocorrem apenas no ciclo semanal (`/api/cron/ai-analysis`), no check-in manual (`POST /api/ai/recalibrate`) ou em troca de fase explícita (`PATCH /api/setup`).
- **Equações:**
  - EWMA temporal: $\alpha(\Delta t) = 1 - e^{-\Delta t / 4.48}$ (equivale a $\alpha \approx 0.20$ em pesagem diária, sem atenuação em pesagens esparsas).
  - Balanço energético: $TDEE_{\text{total}} = \bar{I}_{1/N} - 7700 \cdot v_{\text{EWMA}}$, $TDEE_{\text{base}} = TDEE_{\text{total}} - \overline{0.65 \cdot E}$.
  - Deadband de estabilidade: $|\,7 \cdot v_{\text{EWMA}} - \text{weeklyRate}\,| < 0.10\text{ kg/sem}$.
  - Corredor seguro **apenas na meta prescrita**: piso $\max(M?1500:1200,\; 0.85 \cdot \text{TMB})$ e teto $\min(6000,\; \max(3500,\; 2.8 \cdot \text{TMB}))$, com passo máximo de $\pm 200\text{ kcal}$ por ciclo.
- **Modos de Registro & Confiabilidade:**
  - `tracked` (`1.00`), `partial_completed` (peso dinâmico proporcional entre `0.40/0.65` e `1.00`), `vision_estimated` (`0.70`), `retrospective_recall` (`0.65`), `retrospective_scale` (`0.40`), `untracked` (`0.00`).
  - Média de ingestão usa `1/N` uniforme (sem viés MNAR); os pesos controlam `effectiveCalorieDays`, `confidence` e amortecimento do ganho.

---

## 5. Catálogo de Alimentos & IA Unificada

- **Catálogo TACO (`lib/foodCatalog/tacoData.json` + `search.ts`):** **95 alimentos** em 17 categorias com filtro server-side (`GET /api/foods?q=...&category=...&limit=120`) e busca multi-termo AND acento-insensível.
- **Open Food Facts (`lib/foodCatalog/openFoodFacts.ts`):** consulta por EAN-13/UPC com timeout de 10s e normalização estrita `/100g` ou `/100ml`.
- **Cliente OpenRouter Unificado (`lib/ai/openRouterClient.ts`):** `AbortSignal.timeout`, deduplicação de modelos, `provider: { data_collection: 'deny' }` (LGPD/ZDR), `response_format: { type: 'json_object' }` e extrator JSON balanceado.

---

## 6. Rotas de API Principais

| Rota | Métodos | Auth | Função |
|---|---|---|---|
| `/api/auth/login`, `/api/auth/logout` | `POST` | Pública | Autenticação HMAC + rate limiting |
| `/api/setup` | `GET`, `POST`, `PATCH` | Sessão / Bearer | Onboarding, edição de perfil/fase, calibração da escala e `TargetHistory` |
| `/api/logs` | `GET`, `POST` | Sessão / Bearer | Histórico (90 dias), insights e registro diário |
| `/api/logs/retrospective` | `POST` | Sessão / Bearer | Registro retrospectivo individual ou lote atômico (até 31 dias) |
| `/api/meals`, `/api/meals/[id]`, `/api/meals/items/[id]` | `GET`, `POST`, `PUT`, `DELETE` | Sessão / Bearer | Refeições (GET read-only com slots virtuais + sync transacional) |
| `/api/foods`, `/api/foods/barcode/[barcode]` | `GET`, `POST` | Sessão / Bearer | Catálogo TACO + customizados + Open Food Facts |
| `/api/ai/dietary-recall`, `meal-vision-estimate`, `nutrition-ocr`, `recalibrate` | `POST` | Sessão / Bearer + Rate Limit | Estimativas multimodais e check-in manual |
| `/api/reports`, `/api/reports/unread`, `/api/reports/[id]/read` | `GET`, `POST` | Sessão / Bearer | Arquivo completo de relatórios semanais da IA |
| `/api/export` | `GET` | Sessão / Bearer | Exportação JSON e CSV (com proteção contra CSV formula injection) |
| `/api/cron/ai-analysis` | `GET` | `CRON_SECRET` | Pipeline semanal idempotente (12h) Árbitro → Narrativa → WhatsApp |
| `/api/integrations/trainer/activity`, `nutrition`, `test` | `GET`, `POST` | `ECOSYSTEM_SYNC_SECRET` | Integração Personal-Trainer (`WorkoutSession`, nutrição e healthcheck DB) |
