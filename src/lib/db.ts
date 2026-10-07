import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/**
 * Supabase Postgres, through its transaction pooler (port 6543). On Vercel every function
 * instance opens its own pool, so each keeps only a few connections and lets idle ones go;
 * the pooler multiplexes them onto the database's small connection budget.
 *
 * Opening a connection costs a TLS handshake to the pooler (~170 ms from the owner's PC),
 * so a long-running server keeps idle ones for minutes: closing them after ten seconds made
 * the first click after any pause pay that again.
 *
 * HALLERY_QUERY_LOG=1 prints every query with its duration — the way to see how many round
 * trips a page costs, each ~40 ms away.
 */
function createClient() {
  const connectionString = process.env.DATABASE_URL;
  // Not a throw: `next build` imports this while collecting routes, before any query runs.
  if (!connectionString?.startsWith("postgres")) console.error("DATABASE_URL chưa trỏ tới Postgres — xem .env.example.");
  const adapter = new PrismaPg({
    connectionString,
    max: process.env.VERCEL ? 5 : 10,
    idleTimeoutMillis: process.env.VERCEL ? 10_000 : 5 * 60_000,
  });
  if (process.env.HALLERY_QUERY_LOG !== "1") return new PrismaClient({ adapter });

  const client = new PrismaClient({ adapter, log: [{ emit: "event", level: "query" }] });
  client.$on("query", (event) => {
    console.log(`[query] ${String(event.duration).padStart(4)}ms ${event.query.replace(/\s+/g, " ").slice(0, 140)}`);
  });
  return client;
}

export const db = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = db;
}
