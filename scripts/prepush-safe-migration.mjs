import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

async function main() {
  const datasourceUrl = process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_PRISMA_URL;
  if (!datasourceUrl || datasourceUrl.includes('localhost:5432/ci')) {
    console.log('[prepush-safe-migration] Ambiente sem banco remoto; pulando migração pré-push.');
    return;
  }

  const migrationPath = path.resolve(
    process.cwd(),
    'prisma/migrations/20261128000000_multiuser_sync_v2/migration.sql'
  );

  if (!fs.existsSync(migrationPath)) {
    return;
  }

  const sql = fs.readFileSync(migrationPath, 'utf8');
  const prisma = new PrismaClient({ datasourceUrl });

  try {
    const existingTables = await prisma.$queryRawUnsafe(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('UserSettings', 'DailyLog', 'AppUser')`
    );

    if (!Array.isArray(existingTables) || existingTables.length === 0) {
      console.log('[prepush-safe-migration] Banco vazio detectado; prisma db push criará o schema inicial.');
      return;
    }

    console.log('[prepush-safe-migration] Aplicando migração não-destrutiva multi-usuário + Sync v2 + deduplicação WorkoutSession...');
    await prisma.$executeRawUnsafe(sql);
    console.log('[prepush-safe-migration] Migração aplicada com sucesso.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('[prepush-safe-migration] Erro ao executar migração:', err);
  process.exit(1);
});
