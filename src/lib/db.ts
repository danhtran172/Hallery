import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/**
 * Supabase Postgres, through its transaction pooler (port 6543). On Vercel every function
 * instance opens its own pool, so each keeps only a few connections and lets idle ones go;
 * the pooler multiplexes them onto the database's small connection budget.
 */
function createClient() {
  const connectionString = process.env.DATABASE_URL;
  // Not a throw: `next build` imports this while collecting routes, before any query runs.
  if (!connectionString?.startsWith("postgres")) console.error("DATABASE_URL chưa trỏ tới Postgres — xem .env.example.");
  const adapter = new PrismaPg({ connectionString, max: 5, idleTimeoutMillis: 10_000 });
  return new PrismaClient({ adapter });
}

export const db = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = db;
}
