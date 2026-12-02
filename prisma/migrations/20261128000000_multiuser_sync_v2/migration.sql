-- Migração não-destrutiva: Multi-Usuário + Sync v2 + Reparo de Duplicatas de WorkoutSession
-- Estruturada em comandos SQL individuais de nível superior para compatibilidade com Prisma $executeRawUnsafe (prepared statements).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'UserRole') THEN
    CREATE TYPE "UserRole" AS ENUM ('owner', 'member');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "AppUser" (
  "id" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "role" "UserRole" NOT NULL DEFAULT 'member',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AppUser_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AppUser_email_key" ON "AppUser"("email");

-- Pré-adição idempotente das colunas antes do bloco PL/pgSQL
ALTER TABLE IF EXISTS "UserSettings" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE IF EXISTS "UserSettings" ALTER COLUMN "id" DROP DEFAULT;

ALTER TABLE IF EXISTS "TargetHistory" ADD COLUMN IF NOT EXISTS "userId" TEXT;

ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "id" TEXT;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "grossCaloriesBurned" INTEGER;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "netCaloriesBurned" INTEGER;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "bmrDeductedCalories" INTEGER;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "workoutTitle" TEXT;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "workoutDurationMin" INTEGER;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "workoutSessionRpe" DOUBLE PRECISION;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "workoutSource" TEXT;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "workoutSyncVersion" INTEGER;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "workoutActivities" JSONB;
ALTER TABLE IF EXISTS "DailyLog" ADD COLUMN IF NOT EXISTS "workoutSyncedAt" TIMESTAMP(3);

ALTER TABLE IF EXISTS "WorkoutSession" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE IF EXISTS "WorkoutSession" ADD COLUMN IF NOT EXISTS "externalActivityId" TEXT;
ALTER TABLE IF EXISTS "WorkoutSession" ADD COLUMN IF NOT EXISTS "grossCaloriesBurned" INTEGER;
ALTER TABLE IF EXISTS "WorkoutSession" ADD COLUMN IF NOT EXISTS "netCaloriesBurned" INTEGER;

ALTER TABLE IF EXISTS "AiReport" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE IF EXISTS "FoodItem" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE IF EXISTS "Meal" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE IF EXISTS "MealItem" ADD COLUMN IF NOT EXISTS "userId" TEXT;

DO $$
DECLARE
  owner_id TEXT;
  has_legacy_data BOOLEAN := FALSE;
  daily_pk_is_id BOOLEAN := FALSE;
BEGIN
  SELECT id INTO owner_id FROM "AppUser" WHERE role = 'owner' ORDER BY "createdAt" ASC LIMIT 1;

  IF owner_id IS NULL THEN
    IF (to_regclass('"UserSettings"') IS NOT NULL AND EXISTS (SELECT 1 FROM "UserSettings" LIMIT 1))
       OR (to_regclass('"TargetHistory"') IS NOT NULL AND EXISTS (SELECT 1 FROM "TargetHistory" LIMIT 1))
       OR (to_regclass('"DailyLog"') IS NOT NULL AND EXISTS (SELECT 1 FROM "DailyLog" LIMIT 1))
       OR (to_regclass('"WorkoutSession"') IS NOT NULL AND EXISTS (SELECT 1 FROM "WorkoutSession" LIMIT 1))
       OR (to_regclass('"AiReport"') IS NOT NULL AND EXISTS (SELECT 1 FROM "AiReport" LIMIT 1))
       OR (to_regclass('"FoodItem"') IS NOT NULL AND EXISTS (SELECT 1 FROM "FoodItem" LIMIT 1))
       OR (to_regclass('"Meal"') IS NOT NULL AND EXISTS (SELECT 1 FROM "Meal" LIMIT 1))
       OR (to_regclass('"MealItem"') IS NOT NULL AND EXISTS (SELECT 1 FROM "MealItem" LIMIT 1)) THEN
      has_legacy_data := TRUE;
    END IF;

    IF has_legacy_data THEN
      owner_id := 'owner_bootstrap';
      INSERT INTO "AppUser" ("id", "email", "name", "passwordHash", "role", "isActive", "createdAt", "updatedAt")
      VALUES (
        owner_id,
        'pending-owner-setup@metabolic.local',
        'Owner (Configuração Pendente)',
        'PENDING_INITIAL_SETUP',
        'owner',
        true,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT ("id") DO NOTHING;
    END IF;
  END IF;

  -- 1. UserSettings
  IF to_regclass('"UserSettings"') IS NOT NULL THEN
    IF owner_id IS NOT NULL THEN
      UPDATE "UserSettings" SET "userId" = owner_id WHERE "userId" IS NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "UserSettings" WHERE "userId" IS NULL) THEN
      ALTER TABLE "UserSettings" ALTER COLUMN "userId" SET NOT NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserSettings_userId_fkey') THEN
      ALTER TABLE "UserSettings" ADD CONSTRAINT "UserSettings_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    CREATE UNIQUE INDEX IF NOT EXISTS "UserSettings_userId_key" ON "UserSettings"("userId");
  END IF;

  -- 2. TargetHistory
  IF to_regclass('"TargetHistory"') IS NOT NULL THEN
    IF owner_id IS NOT NULL THEN
      UPDATE "TargetHistory" SET "userId" = owner_id WHERE "userId" IS NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "TargetHistory" WHERE "userId" IS NULL) THEN
      ALTER TABLE "TargetHistory" ALTER COLUMN "userId" SET NOT NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TargetHistory_userId_fkey') THEN
      ALTER TABLE "TargetHistory" ADD CONSTRAINT "TargetHistory_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    DROP INDEX IF EXISTS "TargetHistory_createdAt_idx";
    CREATE INDEX IF NOT EXISTS "TargetHistory_userId_createdAt_idx" ON "TargetHistory"("userId", "createdAt" DESC);
  END IF;

  -- 3. DailyLog (migra PK de "date" para "id" + unique(userId, date))
  IF to_regclass('"DailyLog"') IS NOT NULL THEN
    UPDATE "DailyLog"
      SET "id" = 'dl_' || md5(random()::text || clock_timestamp()::text || "date")
      WHERE "id" IS NULL;

    IF NOT EXISTS (SELECT 1 FROM "DailyLog" WHERE "id" IS NULL) THEN
      ALTER TABLE "DailyLog" ALTER COLUMN "id" SET NOT NULL;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
      WHERE n.nspname = 'public'
        AND c.relname = 'DailyLog'
        AND i.indisprimary
        AND a.attname = 'id'
    ) INTO daily_pk_is_id;

    IF NOT daily_pk_is_id THEN
      ALTER TABLE "DailyLog" DROP CONSTRAINT IF EXISTS "DailyLog_pkey";
      ALTER TABLE "DailyLog" ADD CONSTRAINT "DailyLog_pkey" PRIMARY KEY ("id");
    END IF;

    IF owner_id IS NOT NULL THEN
      UPDATE "DailyLog" SET "userId" = owner_id WHERE "userId" IS NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "DailyLog" WHERE "userId" IS NULL) THEN
      ALTER TABLE "DailyLog" ALTER COLUMN "userId" SET NOT NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DailyLog_userId_fkey') THEN
      ALTER TABLE "DailyLog" ADD CONSTRAINT "DailyLog_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    DROP INDEX IF EXISTS "DailyLog_date_idx";
    CREATE UNIQUE INDEX IF NOT EXISTS "DailyLog_userId_date_key" ON "DailyLog"("userId", "date");
    CREATE INDEX IF NOT EXISTS "DailyLog_userId_date_idx" ON "DailyLog"("userId", "date" DESC);
  END IF;

  -- 4. WorkoutSession + Reparo de duplicatas legadas (pré-v2, grossCaloriesBurned IS NULL)
  IF to_regclass('"WorkoutSession"') IS NOT NULL THEN
    IF owner_id IS NOT NULL THEN
      UPDATE "WorkoutSession" SET "userId" = owner_id WHERE "userId" IS NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "WorkoutSession" WHERE "userId" IS NULL) THEN
      ALTER TABLE "WorkoutSession" ALTER COLUMN "userId" SET NOT NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkoutSession_userId_fkey') THEN
      ALTER TABLE "WorkoutSession" ADD CONSTRAINT "WorkoutSession_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    DROP INDEX IF EXISTS "WorkoutSession_date_idx";
    CREATE INDEX IF NOT EXISTS "WorkoutSession_userId_date_idx" ON "WorkoutSession"("userId", "date");

    WITH ranked AS (
      SELECT "id", "userId", "date", "caloriesBurned", "trainingType", "workoutTitle",
             ROW_NUMBER() OVER (PARTITION BY "userId", "date" ORDER BY "createdAt" DESC, "id" DESC) AS rn,
             COUNT(*) OVER (PARTITION BY "userId", "date") AS cnt
      FROM "WorkoutSession"
      WHERE "source" = 'trainer_webhook' AND "grossCaloriesBurned" IS NULL
    ),
    deleted AS (
      DELETE FROM "WorkoutSession"
      WHERE "id" IN (SELECT "id" FROM ranked WHERE rn > 1)
      RETURNING "id"
    )
    UPDATE "DailyLog" dl
      SET "caloriesBurned" = r."caloriesBurned",
          "grossCaloriesBurned" = r."caloriesBurned",
          "trainingType" = r."trainingType",
          "workoutTitle" = COALESCE(dl."workoutTitle", r."workoutTitle"),
          "workoutSource" = COALESCE(dl."workoutSource", 'Personal-Trainer')
      FROM ranked r
      WHERE r.rn = 1 AND r.cnt > 1 AND dl."userId" = r."userId" AND dl."date" = r."date";

    UPDATE "WorkoutSession"
      SET "grossCaloriesBurned" = "caloriesBurned"
      WHERE "source" = 'trainer_webhook' AND "grossCaloriesBurned" IS NULL;
  END IF;

  -- 5. AiReport
  IF to_regclass('"AiReport"') IS NOT NULL THEN
    IF owner_id IS NOT NULL THEN
      UPDATE "AiReport" SET "userId" = owner_id WHERE "userId" IS NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "AiReport" WHERE "userId" IS NULL) THEN
      ALTER TABLE "AiReport" ALTER COLUMN "userId" SET NOT NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AiReport_userId_fkey') THEN
      ALTER TABLE "AiReport" ADD CONSTRAINT "AiReport_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    DROP INDEX IF EXISTS "AiReport_createdAt_idx";
    DROP INDEX IF EXISTS "AiReport_isRead_createdAt_idx";
    CREATE INDEX IF NOT EXISTS "AiReport_userId_createdAt_idx" ON "AiReport"("userId", "createdAt" DESC);
    CREATE INDEX IF NOT EXISTS "AiReport_userId_isRead_createdAt_idx" ON "AiReport"("userId", "isRead", "createdAt" DESC);
  END IF;

  -- 6. FoodItem
  IF to_regclass('"FoodItem"') IS NOT NULL THEN
    IF owner_id IS NOT NULL THEN
      UPDATE "FoodItem" SET "userId" = owner_id WHERE "userId" IS NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "FoodItem" WHERE "userId" IS NULL) THEN
      ALTER TABLE "FoodItem" ALTER COLUMN "userId" SET NOT NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FoodItem_userId_fkey') THEN
      ALTER TABLE "FoodItem" ADD CONSTRAINT "FoodItem_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    ALTER TABLE "FoodItem" DROP CONSTRAINT IF EXISTS "FoodItem_barcode_key";
    DROP INDEX IF EXISTS "FoodItem_barcode_key";
    DROP INDEX IF EXISTS "FoodItem_name_idx";
    CREATE UNIQUE INDEX IF NOT EXISTS "FoodItem_userId_barcode_key" ON "FoodItem"("userId", "barcode");
    CREATE INDEX IF NOT EXISTS "FoodItem_userId_name_idx" ON "FoodItem"("userId", "name");
    CREATE INDEX IF NOT EXISTS "FoodItem_barcode_idx" ON "FoodItem"("barcode");
  END IF;

  -- 7. Meal
  IF to_regclass('"Meal"') IS NOT NULL THEN
    IF owner_id IS NOT NULL THEN
      UPDATE "Meal" SET "userId" = owner_id WHERE "userId" IS NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "Meal" WHERE "userId" IS NULL) THEN
      ALTER TABLE "Meal" ALTER COLUMN "userId" SET NOT NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Meal_userId_fkey') THEN
      ALTER TABLE "Meal" ADD CONSTRAINT "Meal_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    DROP INDEX IF EXISTS "Meal_date_idx";
    CREATE INDEX IF NOT EXISTS "Meal_userId_date_idx" ON "Meal"("userId", "date");
  END IF;

  -- 8. MealItem
  IF to_regclass('"MealItem"') IS NOT NULL THEN
    UPDATE "MealItem" mi
      SET "userId" = m."userId"
      FROM "Meal" m
      WHERE mi."mealId" = m."id" AND mi."userId" IS NULL AND m."userId" IS NOT NULL;
    IF owner_id IS NOT NULL THEN
      UPDATE "MealItem" SET "userId" = owner_id WHERE "userId" IS NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "MealItem" WHERE "userId" IS NULL) THEN
      ALTER TABLE "MealItem" ALTER COLUMN "userId" SET NOT NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'MealItem_userId_fkey') THEN
      ALTER TABLE "MealItem" ADD CONSTRAINT "MealItem_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    CREATE INDEX IF NOT EXISTS "MealItem_userId_idx" ON "MealItem"("userId");
  END IF;
END $$;
