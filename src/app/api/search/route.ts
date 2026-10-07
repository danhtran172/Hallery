import type { NextRequest } from "next/server";
import { searchEverything } from "@/lib/global-search";
import { getSession } from "@/lib/auth/session";

/**
 * Backs the Ctrl+K search. Answers from the local snapshots only, so it is cheap enough to
 * call on every pause in typing. Refuses cross-site callers: titles are Notion data. Only
 * the signed-in account's own galleries are searched.
 */
export async function GET(request: NextRequest) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return Response.json({ error: "Forbidden" }, { status: 403 });

  const session = await getSession();
  if (!session || session.account.onboarding !== "complete" || session.account.mustChangePassword) {
    return Response.json({ galleries: [], items: [], error: "Cần đăng nhập" }, { status: 401 });
  }

  const query = (request.nextUrl.searchParams.get("q") ?? "").slice(0, 100);
  try {
    const results = await searchEverything(session.account.id, query);
    return Response.json(results, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Search failed", error);
    return Response.json({ galleries: [], items: [], error: "Search unavailable" }, { status: 503 });
  }
}
