# 📘 Documentação Técnica: Metabolic Tracker

Esta documentação serve como guia operativo e arquitetural para desenvolvedores humanos e agentes de IA que forem manter ou evoluir este projeto. Ela descreve o estado atual da aplicação, as regras de negócio, as decisões técnicas e os pontos de cuidado para evitar regressões.

---

## 🤖 Diretrizes críticas para agentes de IA

Antes de editar qualquer arquivo, respeite estas regras:

1. Não atualize o Prisma para a versão 6 ou 7. O projeto permanece fixado na versão 5.x para compatibilidade com o Vercel Postgres e o esquema atual.
2. Não altere o script de build. O build deve continuar sendo: `prisma db push && next build`.
3. Não mude o campo de data do modelo DailyLog de String para DateTime. O formato ISO `YYYY-MM-DD` é parte do contrato do sistema.
4. Preserve os campos opcionais em DailyLog. Eles existem para evitar quebra de compatibilidade com registros antigos.
5. Sempre considere o efeito sobre o algoritmo adaptativo antes de alterar a estrutura de dados ou a lógica de insights.
6. Todas as chamadas de IA devem usar exclusivamente o **OpenRouter** (`OPENROUTER_API_KEY`). Não utilize a API direta do Google Gemini (`GEMINI_API_KEY`).

---

## 🧭 1. Visão geral do projeto

O Metabolic Tracker é uma aplicação full-stack para monitorar dados metabólicos de forma contínua e transformar isso em uma leitura clínica e preditiva, não apenas em um diário de anotações.

A aplicação atual possui cinco eixos centrais:

- Autenticação rápida e segura com sessão HMAC-SHA256 stateless de 30 dias (`mt_session` via Next.js 16 `proxy.ts`).
- Coleta de dados diários: peso, calorias, treino, sono, água, estresse, humor, proteína e circunferência da cintura.
- Cálculo adaptativo de meta calórica com base em tendência real de peso (EWMA) e eat-back de 65% de treinos.
- Visualizações analíticas de tendência, déficit acumulado e recuperação.
- Análise semanal automática com IA via OpenRouter, persistência de relatório e notificações em UI/WhatsApp.

### Stack atual

- Front-end e back-end: Next.js 16 com App Router e `proxy.ts`.
- Linguagem: TypeScript.
- Banco: PostgreSQL via Vercel Postgres / Neon.
- ORM: Prisma Client 5.x.
- UI: Tailwind CSS v4, Recharts, lucide-react.
- IA: OpenRouter (`deepseek/deepseek-chat-v3-0324`, `google/gemini-2.5-flash`, `google/gemini-2.0-flash-001`, `anthropic/claude-3.5-sonnet`, `openai/gpt-4o-mini`).
- Notificações: CallMeBot para WhatsApp.

---

## 🗂️ 2. Mapa de arquivos e responsabilidades

### Autenticação & Proxy

- [proxy.ts](proxy.ts): Next.js 16 Proxy convention que protege páginas e rotas `/api/*`, redirecionando sessões não autenticadas para `/login` e validando o cookie `mt_session`.
- [lib/auth.ts](lib/auth.ts): geração e validação HMAC-SHA256 de tokens de sessão (`mt_session`, 30 dias), comparação em tempo constante (`timingSafeEqual`) e validação de tokens do ecossistema (`verifyTrainerToken`).
- [app/login/page.tsx](app/login/page.tsx): tela de acesso rápido e seguro ao painel.
- [app/api/auth/login/route.ts](app/api/auth/login/route.ts): endpoint de autenticação com rate limiting por IP e gravação de cookie `httpOnly`.
- [app/api/auth/logout/route.ts](app/api/auth/logout/route.ts): encerramento de sessão.

### Front-end
 
- [app/page.tsx](app/page.tsx): Server Component que carrega dados iniciais via Prisma e passa props para o dashboard cliente.
- [app/components/DashboardClient.tsx](app/components/DashboardClient.tsx): componente principal do dashboard. Gerencia estado da UI, notificações, modal de relatório, logout e envio do formulário diário.
- [app/components/meals/MealTracker.tsx](app/components/meals/MealTracker.tsx): painel principal de rastreamento de refeições e macros com seletor de datas.
- [app/components/meals/MealCard.tsx](app/components/meals/MealCard.tsx): card individual de cada refeição com lista de itens, atalhos de adição e edição inline de gramas/macros.
- [app/components/meals/MacroSummaryBar.tsx](app/components/meals/MacroSummaryBar.tsx): barras de progresso calórico e distribuição dos 3 macros (%P, %C, %G).
- [app/components/meals/MealVisionModal.tsx](app/components/meals/MealVisionModal.tsx): modal de estimativa física e volumétrica do prato por foto e IA (OpenRouter), com ajuste interativo de gramas proporcional à base e inserção em lote (`add_items_batch`).
- [app/components/meals/FoodSearchModal.tsx](app/components/meals/FoodSearchModal.tsx): modal de busca inteligente (TACO + custom) com debounce, `AbortController` e seletor de peso proporcional.
- [app/components/meals/BarcodeScannerModal.tsx](app/components/meals/BarcodeScannerModal.tsx): leitor de código de barras com câmera ao vivo e consulta OpenFoodFacts.
- [app/components/meals/NutritionOcrModal.tsx](app/components/meals/NutritionOcrModal.tsx): captura/upload de foto da tabela nutricional e extração via IA multimodal (OpenRouter).
- [app/components/meals/QuickAddModal.tsx](app/components/meals/QuickAddModal.tsx): lançamento rápido de calorias e macros para uma refeição.
- [app/components/meals/CustomFoodModal.tsx](app/components/meals/CustomFoodModal.tsx): cadastro manual de alimento personalizado.
- [app/components/OnboardingForm.tsx](app/components/OnboardingForm.tsx): onboarding inicial do usuário.
- [app/components/DailyEntryForm.tsx](app/components/DailyEntryForm.tsx): formulário de registro diário.
- [app/components/MetabolicCharts.tsx](app/components/MetabolicCharts.tsx): visualizações analíticas principais.
- [app/components/RecentHistoryTable.tsx](app/components/RecentHistoryTable.tsx): tabela com histórico recente.

### Estado e dados

- [app/hooks/useMetabolicData.ts](app/hooks/useMetabolicData.ts): hook central para sincronizar settings, logs, insights, loading e erro.
- [lib/foodCatalog/tacoData.json](lib/foodCatalog/tacoData.json): dataset curado com ~400 alimentos brasileiros essenciais da tabela TACO/TBCA.
- [lib/foodCatalog/search.ts](lib/foodCatalog/search.ts): mecanismo de busca difusa normalizada (fuzzy search) para alimentos locais.
- [lib/foodCatalog/openFoodFacts.ts](lib/foodCatalog/openFoodFacts.ts): cliente para consulta de produtos por código de barras na API v2 do Open Food Facts.
- [lib/ai/mealVisionEstimate.ts](lib/ai/mealVisionEstimate.ts): motor físico-volumétrico de estimativa calórica por visão computacional via OpenRouter (`google/gemini-2.5-flash`, `google/gemini-2.0-flash-001`, `anthropic/claude-3.5-sonnet`, `openai/gpt-4o-mini`).
- [lib/ai/nutritionOcr.ts](lib/ai/nutritionOcr.ts): pipeline de visão multimodal via OpenRouter para leitura e estruturação de tabelas nutricionais ANVISA/FDA.
- [lib/mealSync.ts](lib/mealSync.ts): sincronização e rollup automático de calorias e proteínas das refeições para o DailyLog, além de checagem do gate semanal de recálculo adaptativo.
- [lib/dateUtils.ts](lib/dateUtils.ts): utilitários para manipulação de datas no fuso de Brasília (`America/Sao_Paulo`).
- [lib/metabolicAlgo.ts](lib/metabolicAlgo.ts): motor metabólico com heurística inicial, EWMA por dias reais, gate semanal, fator eat-back de 65% (`EXERCISE_EATBACK_FACTOR = 0.65`) e geração de insights.
- [lib/motorSignals.ts](lib/motorSignals.ts): cálculo determinístico de sinais do motor (TDEE empírico, tendência EWMA, compliance calórico ajustado com eat-back, confidence level) e construção do WeekSummary.
- [lib/recalibrationService.ts](lib/recalibrationService.ts): lógica da IA árbitro (chamada ao OpenRouter, validação aritmética server-side, aplicação atômica da decisão).
- [lib/prisma.ts](lib/prisma.ts): instância singleton do Prisma Client.

### API Routes

- [app/api/meals/route.ts](app/api/meals/route.ts): listagem de refeições por data, criação de refeições e adição de itens (`add_item` e `add_items_batch`) com sincronização no DailyLog.
- [app/api/meals/[id]/route.ts](app/api/meals/[id]/route.ts): renomeação, reordenação e exclusão de refeições.
- [app/api/meals/items/[id]/route.ts](app/api/meals/items/[id]/route.ts): edição de gramas/macros e exclusão de itens de refeição.
- [app/api/foods/route.ts](app/api/foods/route.ts): busca combinada de alimentos (TACO + custom) e cadastro de novos alimentos.
- [app/api/foods/barcode/[barcode]/route.ts](app/api/foods/barcode/[barcode]/route.ts): consulta por código de barras com fallback e cache do Open Food Facts.
- [app/api/ai/meal-vision-estimate/route.ts](app/api/ai/meal-vision-estimate/route.ts): estimativa calórica e física de prato por foto (visão computacional via OpenRouter).
- [app/api/ai/nutrition-ocr/route.ts](app/api/ai/nutrition-ocr/route.ts): OCR e extração estruturada de tabelas nutricionais por IA via OpenRouter.
- [app/api/logs/route.ts](app/api/logs/route.ts): leitura e gravação de logs diários com validação server-side de Dia Livre.
- [app/api/setup/route.ts](app/api/setup/route.ts): onboarding e persistência de UserSettings.
- [app/api/cron/ai-analysis/route.ts](app/api/cron/ai-analysis/route.ts): pipeline semanal completo (recalibração IA + relatório narrativo via OpenRouter + WhatsApp).
- [app/api/ai/recalibrate/route.ts](app/api/ai/recalibrate/route.ts): gatilho manual de recalibração (POST, autenticado por sessão ou `CRON_SECRET`).
- [app/api/reports/unread/route.ts](app/api/reports/unread/route.ts): consulta do relatório não lido mais recente.
- [app/api/reports/[id]/read/route.ts](app/api/reports/[id]/read/route.ts): marca um relatório como lido.
- [app/api/integrations/trainer/activity/route.ts](app/api/integrations/trainer/activity/route.ts): webhook de sincronização de treinos vindo do app Personal-Trainer.
- [app/api/integrations/trainer/nutrition/route.ts](app/api/integrations/trainer/nutrition/route.ts): endpoint de leitura de nutrição para o app Personal-Trainer.
- [app/api/integrations/trainer/test/route.ts](app/api/integrations/trainer/test/route.ts): health-check da integração entre apps do ecossistema.

### Banco

- [prisma/schema.prisma](prisma/schema.prisma): modelo de dados do projeto.
- [vercel.json](vercel.json): configuração de cron jobs do Vercel.

---

## 🗄️ 3. Modelo de dados

### 3.1 UserSettings

Modelo singleton usado para armazenar as preferências clínicas e a meta atual.

Campos:
- id: fixo como `singleton`
- age, height, gender, activityLevel: usados na heurística inicial.
- goal: `loss`, `maintenance` ou `gain`
- weeklyRate: progresso esperado por semana
- currentCalorieTarget: meta atual recalculada pelo motor
- previousCalorieTarget: Int opcional — meta anterior para auditoria
- lastRecalcAt: DateTime opcional — quando a meta foi ajustada pela última vez (gate semanal)
- recalcReason: String opcional — motivo do ajuste (`initial`, `weekly_cycle`, `ai_decision`)
- createdAt / updatedAt: auditoria

### 3.2 DailyLog

Modelo de série temporal que representa um dia de registro.

Campos principais:
- date: String com formato `YYYY-MM-DD`
- weight: Float opcional
- caloriesConsumed: Int opcional
- caloriesBurned: Int opcional
- trainingType: String
- sleepHours: Float opcional
- waterIntake: Int opcional
- stressLevel: Int opcional
- mood: String opcional
- proteinConsumed: Int opcional
- waistCircumference: Float opcional
- createdAt: DateTime

Regras de integridade:
- Nunca trocar `date` para DateTime.
- Preservar todos os campos opcionais.
- Não remover campos sem planejar migração compatível.

### 3.3 AiReport

Modelo criado para persistir relatórios semanais de IA.

Campos:
- id: cuid()
- createdAt: DateTime
- content: String em Text
- isRead: Boolean default false
- weekSummary: Json opcional
- recommendations: Json opcional
- recalibration: Json opcional

---

## 🧠 4. Motor metabólico e lógica de negócio

A lógica central está em [lib/metabolicAlgo.ts](lib/metabolicAlgo.ts) e [lib/motorSignals.ts](lib/motorSignals.ts).

- **Gate semanal**: a meta só recalcula se passaram >= 7 dias desde o último recálculo (`lastRecalcAt`) E há >= 4 pesagens válidas nos últimos 14 dias corridos (`getDaysAgoLocalISODate(14)`).
- **EWMA por dias reais**: calcula a taxa semanal de peso dividindo a diferença da série EWMA pelo intervalo real em dias corridos entre a referência (~7 dias atrás) e a última pesagem, multiplicado por 7.
- **Constante de energia mista**: usa 6200 kcal/kg para conversão entre mudança de peso e energia.
- **Eat-back equilibrado (`EXERCISE_EATBACK_FACTOR = 0.65`)**: 65% das calorias queimadas em exercício (`caloriesBurned`) são incorporadas ao orçamento calórico diário visível e ao cálculo de compliance/TDEE.
- **Suavização 50/50 e limite de ±200 kcal**: evita mudanças bruscas na meta base semanal.

---

## 🧪 5. Variáveis de ambiente

As variáveis abaixo devem existir no ambiente local e/ou Vercel:

- `POSTGRES_PRISMA_URL`: conexão principal do Prisma (com pool).
- `POSTGRES_URL_NON_POOLING`: conexão direta sem pool usada pelo Prisma para migrações e `db push`.
- `OPENROUTER_API_KEY`: chave de API do OpenRouter (obrigatória para visão computacional, OCR, recalibração e análise semanal).
- `APP_PASSWORD`: senha de acesso do usuário na tela `/login`.
- `AUTH_SECRET`: segredo opcional para assinatura HMAC do cookie `mt_session` (usa fallback seguro derivado se omitido).
- `CRON_SECRET`: token Bearer para o cron semanal (`/api/cron/ai-analysis`) e recalibração manual.
- `ECOSYSTEM_SYNC_SECRET`: token Bearer compartilhado com o app Personal-Trainer (`/api/integrations/trainer/*`).
- `WHATSAPP_NUMBER`: número de destino do CallMeBot (opcional).
- `CALLMEBOT_API_KEY`: chave do CallMeBot (opcional).

### Exemplo local (`.env`)

```env
POSTGRES_PRISMA_URL="postgres://..."
POSTGRES_URL_NON_POOLING="postgres://..."
OPENROUTER_API_KEY="sk-or-v1-..."
APP_PASSWORD="sua-senha-segura"
CRON_SECRET="super-secret-cron"
ECOSYSTEM_SYNC_SECRET="super-secret-sync"
WHATSAPP_NUMBER="5511999999999"
CALLMEBOT_API_KEY="..."
```

---

## ✅ 6. Comandos de verificação

```bash
npx prisma generate
npx tsc --noEmit
npm run lint
```
