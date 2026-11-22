# Metabolic Tracker — Controle Metabólico Adaptativo

Aplicação web/PWA em **Next.js 16 (App Router) + React 19 + TypeScript + PostgreSQL/Neon (Prisma)** para acompanhamento nutricional, composição corporal e ajuste calórico semanal com **motor híbrido determinístico + IA (OpenRouter)**.

## Principais Recursos

- **Motor Metabólico Adaptativo (Portão Semanal Único):**
  - EWMA temporal contínua ($\alpha(\Delta t) = 1 - e^{-\Delta t / 4.48}$) resiliente a pesagens esparsas.
  - Densidade energética unificada (`7700 kcal/kg`) e cálculo de TDEE base descontando `65%` de eat-back dos treinos (sem dupla contagem).
  - Média uniforme `1/N` na ingestão com propagação de incerteza ($\sigma_{\bar{I}}$), eliminando viés MNAR.
  - Clamping de segurança baseado em TMB/sexo aplicado **exclusivamente na meta calórica prescrita** (zero travas artificiais na ingestão diária).
  - Árbitro IA semanal (Cron segunda-feira ou check-in manual) com validação aritmética server-side e trilha auditável em `TargetHistory`.
- **Diário Alimentar Completo & IA Multimodal:**
  - Base **TACO** integrada (**95 alimentos** em 17 categorias) com busca server-side acento-insensível.
  - Scanner de código de barras (Open Food Facts + cache local), OCR de tabela nutricional por foto e estimativa de prato por visão computacional (`source: 'vision_ai'`).
- **Sistema de Registro Retrospectivo Inteligente:**
  - Escala qualitativa personalizável de 5 níveis, modo **Dia Parcial**, recordatório alimentar com IA, retomada rápida em lote (Catch-up) e pesos dinâmicos de confiabilidade.
- **Gestão de Ciclo de Vida & Segurança:**
  - Editor de perfil/fases (`loss` / `maintenance` / `gain`), histórico de alterações de meta (`TargetHistory`), arquivo completo de relatórios semanais da IA e exportação **JSON / CSV**.
  - Autenticação fail-closed em produção com cookies HMAC-SHA256, isolamento de segredos, cabeçalhos CSP/HSTS, validação Zod em todas as rotas de API e PWA instalável.

## Desenvolvimento Local

```bash
npm install
npx prisma generate
npm run dev
```

## Qualidade, Testes & CI

```bash
npx prisma validate
npx tsc --noEmit --incremental false
npm run lint
npm test          # Vitest (testes unitários sob TZ=UTC)
npm run build:app # Next.js production build
```

Consulte [DOCUMENTATION.md](./DOCUMENTATION.md) para arquitetura detalhada, modelos Prisma, variáveis de ambiente e guia de migrações.
