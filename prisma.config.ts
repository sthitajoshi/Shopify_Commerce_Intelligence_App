import "dotenv/config";
import { defineConfig } from "prisma/config";

/**
 * Prisma CLI (migrate, studio) connection. On Neon the app uses the POOLED url at runtime
 * (DATABASE_URL), while migrations need a DIRECT (non-pooled) connection: DIRECT_URL.
 * Locally DIRECT_URL is unset and DATABASE_URL is used.
 */
const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL (and DIRECT_URL on Neon) before running Prisma commands");

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url,
  },
});
