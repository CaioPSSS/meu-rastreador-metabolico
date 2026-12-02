import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';

/**
 * Divide um script PostgreSQL em comandos top-level individuais, respeitando:
 * - comentários de linha (`-- ...`) e de bloco (`/* ... *\/`)
 * - strings simples (`'...'`, com escape `''`)
 * - identificadores com aspas duplas (`"..."`, com escape `""`)
 * - dollar-quoting (`$$...$$` e `$tag$...$tag$`), comum em blocos `DO $$ ... END $$;`
 *
 * Necessário porque `prisma.$executeRawUnsafe` usa prepared statements do PostgreSQL,
 * que rejeitam múltiplos comandos em uma mesma chamada (erro 42601).
 */
export function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let i = 0;
  let hasCode = false;
  let dollarTag = null;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      current += ch;
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }

    if (inBlockComment) {
      current += ch;
      if (ch === '*' && next === '/') {
        current += '/';
        inBlockComment = false;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }

    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
      } else {
        current += ch;
        i += 1;
      }
      hasCode = true;
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += "'";
          i += 2;
          continue;
        }
        inSingleQuote = false;
      }
      i += 1;
      hasCode = true;
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"') {
        if (next === '"') {
          current += '"';
          i += 2;
          continue;
        }
        inDoubleQuote = false;
      }
      i += 1;
      hasCode = true;
      continue;
    }

    // Início de comentários
    if (ch === '-' && next === '-') {
      current += '--';
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      current += '/*';
      inBlockComment = true;
      i += 2;
      continue;
    }

    // Início de dollar-quoting ($tag$ ou $$)
    if (ch === '$') {
      const rest = sql.slice(i);
      const match = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
      if (match) {
        dollarTag = match[0];
        current += dollarTag;
        i += dollarTag.length;
        hasCode = true;
        continue;
      }
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      i += 1;
      hasCode = true;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      i += 1;
      hasCode = true;
      continue;
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (hasCode && trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = '';
      hasCode = false;
      i += 1;
      continue;
    }

    current += ch;
    if (!/\s/.test(ch)) {
      hasCode = true;
    }
    i += 1;
  }

  const tail = current.trim();
  if (hasCode && tail.length > 0) {
    statements.push(tail);
  }

  return statements;
}

export async function main() {
  const datasourceUrl = process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_PRISMA_URL;
  if (!datasourceUrl || datasourceUrl.includes('localhost:5432/ci') || datasourceUrl.includes('localhost:5432/dummy')) {
    console.log('[prepush-safe-migration] Ambiente sem banco remoto; pulando migração pré-push.');
    return;
  }

  const migrationPath = path.resolve(
    process.cwd(),
    'prisma/migrations/20261128000000_multiuser_sync_v2/migration.sql',
  );

  if (!fs.existsSync(migrationPath)) {
    return;
  }

  const sql = fs.readFileSync(migrationPath, 'utf8');
  const statements = splitSqlStatements(sql);
  const prisma = new PrismaClient({ datasourceUrl });

  try {
    const existingTables = await prisma.$queryRawUnsafe(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('UserSettings', 'DailyLog', 'AppUser')`,
    );

    if (!Array.isArray(existingTables) || existingTables.length === 0) {
      console.log('[prepush-safe-migration] Banco vazio detectado; prisma db push criará o schema inicial.');
      return;
    }

    console.log(
      `[prepush-safe-migration] Aplicando migração não-destrutiva (${statements.length} comandos individuais)...`,
    );
    for (let idx = 0; idx < statements.length; idx += 1) {
      await prisma.$executeRawUnsafe(statements[idx]);
    }
    console.log('[prepush-safe-migration] Migração aplicada com sucesso.');
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  main().catch((err) => {
    console.error('[prepush-safe-migration] Erro ao executar migração:', err);
    process.exit(1);
  });
}
