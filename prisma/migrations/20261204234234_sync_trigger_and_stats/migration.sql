-- CreateEnum
CREATE TYPE "SyncTrigger" AS ENUM ('CONNECT', 'MANUAL', 'SCHEDULED', 'WEBHOOK');

-- AlterEnum
BEGIN;
CREATE TYPE "SyncType_new" AS ENUM ('INITIAL', 'INCREMENTAL', 'FULL');
ALTER TABLE "SyncLog" ALTER COLUMN "syncType" TYPE "SyncType_new" USING ("syncType"::text::"SyncType_new");
ALTER TYPE "SyncType" RENAME TO "SyncType_old";
ALTER TYPE "SyncType_new" RENAME TO "SyncType";
DROP TYPE "public"."SyncType_old";
COMMIT;

-- AlterTable
ALTER TABLE "SyncLog" ADD COLUMN     "stats" JSONB,
ADD COLUMN     "trigger" "SyncTrigger" NOT NULL;

