import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";

/**
 * QuestLog's EmailCodeThrottle, ticket stores and per-IP rate limiter, kept in Postgres
 * instead of process memory: on Vercel consecutive requests rarely share an instance.
 * Keys are emails, account ids or IPs; they never leave the server.
 */

export const RESEND_COOLDOWN_MS = 60_000;
export const MAX_FAILED_ATTEMPTS = 5;
export const REAUTH_TICKET_MS = 5 * 60_000;
export const RESET_TICKET_MS = 10 * 60_000;

/** Rows untouched for a day are dead weight; a few requests in a hundred sweep them. */
function maybeSweep() {
  if (Math.random() > 0.02) return;
  const dayAgo = new Date(Date.now() - 24 * 60 * 60_000);
  void Promise.all([
    db.authThrottle.deleteMany({ where: { updatedAt: { lt: dayAgo } } }),
    db.authTicket.deleteMany({ where: { expiresAt: { lt: new Date() } } }),
  ]).catch(() => undefined);
}

/** Records a send if the cooldown has passed. Either way, says when the next send is allowed. */
export async function tryRecordSend(key: string): Promise<{ allowed: boolean; nextAllowedAt: Date }> {
  maybeSweep();
  const now = new Date();
  await db.authThrottle.upsert({ where: { key }, create: { key }, update: {} });
  const { count } = await db.authThrottle.updateMany({
    where: { key, OR: [{ lastSentAt: null }, { lastSentAt: { lte: new Date(now.getTime() - RESEND_COOLDOWN_MS) } }] },
    // A fresh code wipes the wrong-code count for the old one.
    data: { lastSentAt: now, failures: 0 },
  });
  if (count === 1) return { allowed: true, nextAllowedAt: new Date(now.getTime() + RESEND_COOLDOWN_MS) };
  const row = await db.authThrottle.findUnique({ where: { key } });
  const last = row?.lastSentAt ?? now;
  return { allowed: false, nextAllowedAt: new Date(last.getTime() + RESEND_COOLDOWN_MS) };
}

export async function attemptsExceeded(key: string): Promise<boolean> {
  const row = await db.authThrottle.findUnique({ where: { key }, select: { failures: true } });
  return (row?.failures ?? 0) >= MAX_FAILED_ATTEMPTS;
}

export async function recordFailure(key: string): Promise<void> {
  await db.authThrottle.upsert({ where: { key }, create: { key, failures: 1 }, update: { failures: { increment: 1 } } });
}

export async function recordSuccess(key: string): Promise<void> {
  await db.authThrottle.updateMany({ where: { key }, data: { failures: 0 } });
}

/**
 * A fixed one-minute window per caller — QuestLog's "auth" policy: 10 requests a minute
 * per IP on every sign-in endpoint. Answers whether this request may proceed.
 */
export async function withinRateLimit(key: string, limit = 10, windowMs = 60_000): Promise<boolean> {
  maybeSweep();
  const now = new Date();
  try {
    const reset = await db.authThrottle.updateMany({
      where: { key, OR: [{ windowStart: null }, { windowStart: { lte: new Date(now.getTime() - windowMs) } }] },
      data: { windowStart: now, hits: 1 },
    });
    if (reset.count === 1) return true;
    const row = await db.authThrottle.upsert({
      where: { key },
      create: { key, windowStart: now, hits: 1 },
      update: { hits: { increment: 1 } },
    });
    return row.hits <= limit;
  } catch (error) {
    // A race on the first insert, or the database hiccuping: the provider's own limits
    // still stand behind this one, so let the request through rather than lock people out.
    console.warn("Rate limit check failed", error);
    return true;
  }
}

/** The caller's address as Vercel (or a local dev server) reports it. */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
}

/* ---------------------------------------------------------------- one-time tickets */

export type TicketKind = "reauth" | "reset";
export type TicketEntry = { hash: string; kind: TicketKind; userId: string; sessionId: string | null; email: string | null; expiresAt: Date };

export const randomToken = () => randomBytes(32).toString("base64url");
const hashOf = (ticket: string) => createHash("sha256").update(ticket).digest("hex");

export async function issueTicket(
  kind: TicketKind,
  owner: { userId: string; sessionId?: string | null; email?: string | null },
  lifetimeMs: number,
): Promise<{ ticket: string; expiresAt: Date }> {
  maybeSweep();
  const ticket = randomToken();
  const expiresAt = new Date(Date.now() + lifetimeMs);
  await db.authTicket.create({
    data: { hash: hashOf(ticket), kind, userId: owner.userId, sessionId: owner.sessionId ?? null, email: owner.email ?? null, expiresAt },
  });
  return { ticket, expiresAt };
}

/**
 * Takes a valid ticket out of the store so no concurrent request can use it. Hand the
 * result to `releaseTicket` when the protected step fails for a reason the user can fix.
 */
export async function reserveTicket(
  kind: TicketKind,
  ticket: string | null | undefined,
  match: { userId?: string; sessionId?: string | null } = {},
): Promise<TicketEntry | null> {
  if (!ticket) return null;
  const hash = hashOf(ticket);
  const row = await db.authTicket.findUnique({ where: { hash } });
  if (!row || row.kind !== kind) return null;
  if (row.expiresAt <= new Date()) {
    await db.authTicket.deleteMany({ where: { hash } });
    return null;
  }
  if (match.userId !== undefined && row.userId !== match.userId) return null;
  if (match.sessionId !== undefined && row.sessionId !== match.sessionId) return null;
  const { count } = await db.authTicket.deleteMany({ where: { hash } });
  return count === 1 ? { ...row, kind } : null;
}

export async function releaseTicket(entry: TicketEntry): Promise<void> {
  if (entry.expiresAt <= new Date()) return;
  await db.authTicket
    .create({
      data: {
        hash: entry.hash,
        kind: entry.kind,
        userId: entry.userId,
        sessionId: entry.sessionId,
        email: entry.email,
        expiresAt: entry.expiresAt,
      },
    })
    .catch(() => undefined);
}
