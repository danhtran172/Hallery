import {
  isFullPage,
  type GetDataSourceResponse,
  type PageObjectResponse,
  type QueryDataSourceParameters,
  type QueryDataSourceResponse,
} from "@notionhq/client";
import { after } from "next/server";
import { promisify } from "node:util";
import { brotliCompress, brotliDecompressSync, constants as zlibConstants } from "node:zlib";
import { db } from "@/lib/db";
import { getNotionClient } from "@/lib/notion";
import { NotionAccessError, classifyNotionError, type NotionProblem } from "@/lib/notion-errors";

/**
 * A fresh snapshot is never blocked on Notion. Once it becomes stale, callers still get
 * the last known-good data while a single refresh runs after the response, and the
 * visible Gallery's heartbeat refreshes the screen once that lands. Only a snapshot older
 * than the stale window makes a reader wait — and even then a failed refresh falls back
 * to the old copy, so a Notion outage degrades the Gallery instead of blanking it.
 */
const FRESH_TTL_MS = 60 * 1000;
const STALE_TTL_MS = 24 * 60 * 60 * 1000;
const FULL_RECONCILE_INTERVAL_MS = 10 * 60 * 1000;
const DELTA_OVERLAP_MS = 5 * 1000;
const FAILED_SYNC_BACKOFF_MS = 60 * 1000;

/**
 * Rows per request — Notion's maximum. The rate limit counts requests, not rows, and every
 * extra page is another ~0.6 s answer plus the 340 ms gap below: at 50 a 289-row database
 * took six round trips on its first open, at 100 it takes three.
 */
const PAGE_SIZE = 100;

/**
 * Ceiling on how many pages one crawl will walk. At Notion's ~3 req/s a database large
 * enough to hit this would keep the first visitor waiting well over ten seconds; stopping
 * leaves `has_more` set, which every counter already reads as "there are more than this".
 */
const MAX_PAGES = 25; // × PAGE_SIZE = the same 2,500-row ceiling as before (raising it is the owner's call).

/** Notion allows roughly three requests a second, and a cursor walk is the one place we can outrun it. */
const MIN_REQUEST_GAP_MS = 340;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One Notion crawl per Gallery at a time. Postgres remains the durable cache. */
const refreshesInFlight = new Map<string, Promise<GalleryNotionSnapshot>>();
const deltaSyncsInFlight = new Map<string, Promise<GallerySyncResult>>();

export type GalleryNotionSnapshot = {
  dataSourceRes: GetDataSourceResponse;
  queryRes: QueryDataSourceResponse;
  /** Every full page in the snapshot, in Notion's order. */
  pages: PageObjectResponse[];
  /** The same pages by id, so a single item never needs a scan. */
  pageById: Map<string, PageObjectResponse>;
  /**
   * Set when the latest attempt to refresh from Notion failed. The data is still the last
   * good copy; the reader just deserves to know it may be behind, and why.
   */
  syncProblem: NotionProblem | null;
};

export type GallerySyncResult = { changed: boolean; reconciled: boolean };

/** The cache row's bookkeeping columns, small enough to ride along with a gallery query. */
export const SNAPSHOT_META_SELECT = {
  updatedAt: true,
  freshUntil: true,
  staleUntil: true,
  expiresAt: true,
  lastSyncError: true,
} as const;

type SnapshotMeta = {
  updatedAt: Date;
  freshUntil: Date | null;
  staleUntil: Date | null;
  expiresAt: Date;
  lastSyncError: string | null;
};

const NOTION_PROBLEMS = new Set<NotionProblem>(["unauthorized", "not_shared", "rate_limited", "unavailable"]);

/** The stored sync error starts with its classification, e.g. `not_shared: Could not find…`. */
function problemFromStoredError(stored: string | null): NotionProblem | null {
  if (!stored) return null;
  const head = stored.split(":", 1)[0] as NotionProblem;
  return NOTION_PROBLEMS.has(head) ? head : "unavailable";
}

function storedSyncError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Notion refresh failed";
  return `${classifyNotionError(error)}: ${message}`.slice(0, 500);
}

function buildSnapshot(
  dataSourceRes: GetDataSourceResponse,
  queryRes: QueryDataSourceResponse,
  syncProblem: NotionProblem | null,
): GalleryNotionSnapshot {
  const pages = queryRes.results.filter(isFullPage);
  return { dataSourceRes, queryRes, pages, pageById: new Map(pages.map((page) => [page.id, page])), syncProblem };
}

const brotli = promisify(brotliCompress);

/**
 * A Notion response as stored: brotli-compressed JSON. Supabase is a network hop away and a
 * 290-item snapshot is 945 KB of JSON — ~300 ms to read and ~130 ms to write back on every
 * item save. Compressed it is ~42 KB, about one round trip either way. Quality 5 takes ~8 ms
 * for that snapshot; higher qualities save a few KB for several times the CPU.
 */
async function packJson(value: unknown): Promise<Uint8Array<ArrayBuffer>> {
  const json = Buffer.from(JSON.stringify(value), "utf8");
  const packed = await brotli(json, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: json.length },
  });
  return new Uint8Array(packed);
}

function unpackJson<T>(packed: Uint8Array): T {
  return JSON.parse(brotliDecompressSync(packed).toString("utf8")) as T;
}

function parseSnapshot(dataSource: Uint8Array, query: Uint8Array): Pick<GalleryNotionSnapshot, "dataSourceRes" | "queryRes"> {
  return {
    dataSourceRes: unpackJson<GetDataSourceResponse>(dataSource),
    queryRes: unpackJson<QueryDataSourceResponse>(query),
  };
}

/**
 * Parsed snapshots, keyed by Gallery and versioned by the row's `updatedAt`.
 *
 * The stored JSON for a few hundred pages runs to megabytes, and every Gallery render, item
 * popup and cover request used to read and parse all of it again. A row only changes when a
 * sync or a write lands, so the parsed copy is reused until then. Readers must treat it as
 * immutable — it is shared between requests.
 */
const MAX_PARSED_SNAPSHOTS = 16;
const parsedSnapshots = new Map<string, { version: number; snapshot: GalleryNotionSnapshot }>();

function rememberParsed(galleryId: string, version: number, snapshot: GalleryNotionSnapshot) {
  parsedSnapshots.delete(galleryId);
  parsedSnapshots.set(galleryId, { version, snapshot });
  while (parsedSnapshots.size > MAX_PARSED_SNAPSHOTS) {
    const oldest = parsedSnapshots.keys().next().value;
    if (oldest === undefined) break;
    parsedSnapshots.delete(oldest);
  }
}

/** The parsed snapshot for a row version, reading the JSON only when that version is new. */
async function loadParsedSnapshot(
  galleryId: string,
  version: number,
  syncProblem: NotionProblem | null,
): Promise<GalleryNotionSnapshot | null> {
  const memo = parsedSnapshots.get(galleryId);
  if (memo && memo.version === version) return memo.snapshot;

  const row = await db.galleryNotionCache.findUnique({
    where: { galleryId },
    select: { dataSourceJsonBr: true, queryJsonBr: true, updatedAt: true },
  });
  // A row from before compression that was never converted: as good as none, so the
  // caller crawls Notion and the row is rewritten in the new form.
  if (!row?.dataSourceJsonBr || !row.queryJsonBr) return null;
  try {
    const parsed = parseSnapshot(row.dataSourceJsonBr, row.queryJsonBr);
    const snapshot = buildSnapshot(parsed.dataSourceRes, parsed.queryRes, syncProblem);
    rememberParsed(galleryId, row.updatedAt.getTime(), snapshot);
    return snapshot;
  } catch {
    // A bad record must never make a Gallery unavailable; it is replaced by the next crawl.
    await db.galleryNotionCache.deleteMany({ where: { galleryId } });
    parsedSnapshots.delete(galleryId);
    return null;
  }
}

/**
 * Reads a Gallery's durable Notion snapshot. A fresh row is returned immediately; a stale
 * row is also returned immediately and revalidated in the background. Only an absent row,
 * or one past the stale window, makes the request wait for Notion — and a failure there
 * still returns the old copy when one exists. Throws `NotionAccessError` only when there is
 * nothing at all to show.
 */
export async function getGalleryNotionSnapshot({
  galleryId,
  dataSourceId,
  accessToken,
  meta: knownMeta,
}: {
  galleryId: string;
  dataSourceId: string;
  accessToken: string;
  /**
   * The cache row's bookkeeping when the caller already loaded it with the gallery (see
   * SNAPSHOT_META_SELECT) — saves a round trip; `null` means the gallery has no row yet.
   */
  meta?: SnapshotMeta | null;
}): Promise<GalleryNotionSnapshot> {
  const meta =
    knownMeta !== undefined
      ? knownMeta
      : await db.galleryNotionCache.findUnique({ where: { galleryId }, select: SNAPSHOT_META_SELECT });

  if (meta) {
    const syncProblem = problemFromStoredError(meta.lastSyncError);
    const snapshot = await loadParsedSnapshot(galleryId, meta.updatedAt.getTime(), syncProblem);
    if (snapshot) {
      const now = Date.now();
      // Existing rows receive their new policy lazily, so a migration never has to make
      // one expensive Notion crawl per Gallery before the app can start.
      const freshUntil = meta.freshUntil ?? meta.expiresAt;
      const staleUntil = Math.max(
        meta.staleUntil?.getTime() ?? 0,
        freshUntil.getTime() + STALE_TTL_MS,
      );

      if (freshUntil.getTime() > now) return snapshot;
      const retryAfter = meta.lastSyncError ? meta.updatedAt.getTime() + FAILED_SYNC_BACKOFF_MS : 0;
      // Notion refused moments ago (a database no longer shared, say): asking again on
      // every render only made each visit wait a second for the same refusal.
      if (retryAfter > now) return snapshot;
      // A row whose last refresh already failed is retried behind the response too: making
      // the reader wait is only worth it when that wait is likely to bring fresher data.
      if (staleUntil > now || meta.lastSyncError) {
        after(() => {
          // The previous snapshot stays visible on failure. The refresh stores a concise
          // diagnostic itself, and swallowing here avoids an unhandled background task.
          return syncGalleryNotionSnapshot({ galleryId, dataSourceId, accessToken }).catch(() => undefined);
        });
        return snapshot;
      }

      try {
        return await refreshGalleryNotionSnapshot({ galleryId, dataSourceId, accessToken });
      } catch (error) {
        return { ...snapshot, syncProblem: classifyNotionError(error) };
      }
    }
  }

  try {
    return await refreshGalleryNotionSnapshot({ galleryId, dataSourceId, accessToken });
  } catch (error) {
    throw new NotionAccessError(classifyNotionError(error));
  }
}

/**
 * The stored snapshot as it is, without ever calling Notion — for looking things up in
 * another Gallery (a relation's titles) where waiting on a crawl is not worth it. Takes the
 * row's version from the caller's own query, so a memoised snapshot costs no query at all.
 */
export function peekKnownSnapshot(
  galleryId: string,
  meta: { updatedAt: Date; lastSyncError: string | null },
): Promise<GalleryNotionSnapshot | null> {
  return loadParsedSnapshot(galleryId, meta.updatedAt.getTime(), problemFromStoredError(meta.lastSyncError));
}

/** The snapshot's page with this id, when the Gallery holds one. */
export function snapshotPage(snapshot: GalleryNotionSnapshot, pageId: string): PageObjectResponse | undefined {
  return snapshot.pageById.get(pageId) ?? snapshot.pageById.get(normalizeNotionId(pageId));
}

/** Notion ids arrive dashed or undashed depending on the source; the API answers in dashed form. */
export function normalizeNotionId(id: string): string {
  const hex = id.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return id;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function refreshGalleryNotionSnapshot({
  galleryId,
  dataSourceId,
  accessToken,
}: {
  galleryId: string;
  dataSourceId: string;
  accessToken: string;
}): Promise<GalleryNotionSnapshot> {
  const existing = refreshesInFlight.get(galleryId);
  if (existing) return existing;

  const refresh = fetchAndStoreGalleryNotionSnapshot({ galleryId, dataSourceId, accessToken });
  refreshesInFlight.set(galleryId, refresh);
  try {
    return await refresh;
  } finally {
    refreshesInFlight.delete(galleryId);
  }
}

/** Whether a gallery keeps its data in Hallery's own tables — then Notion is never asked. */
async function isNativeGallery(galleryId: string): Promise<boolean> {
  const gallery = await db.gallery.findUnique({ where: { id: galleryId }, select: { source: true } });
  return gallery?.source === "native";
}

async function fetchAndStoreGalleryNotionSnapshot({
  galleryId,
  dataSourceId,
  accessToken,
  maxPages = MAX_PAGES,
}: {
  galleryId: string;
  dataSourceId: string;
  accessToken: string;
  maxPages?: number;
}): Promise<GalleryNotionSnapshot> {
  // Only reached without a usable stored copy. A native gallery's copy is rebuilt from its
  // own rows, which are the data — there is no Notion database to crawl.
  if (await isNativeGallery(galleryId)) {
    const { rebuildNativeSnapshot } = await import("@/lib/native-store");
    return rebuildNativeSnapshot(galleryId);
  }
  const notion = getNotionClient(accessToken);
  try {
    const [dataSourceRes, queryRes] = await Promise.all([
      notion.dataSources.retrieve({ data_source_id: dataSourceId }),
      queryAllPages(notion, dataSourceId, undefined, maxPages),
    ]);
    const snapshot = buildSnapshot(dataSourceRes, queryRes, null);
    const now = Date.now();
    const freshUntil = new Date(now + FRESH_TTL_MS);
    const [dataSourceJsonBr, queryJsonBr] = await Promise.all([packJson(dataSourceRes), packJson(queryRes)]);

    const stored = await db.galleryNotionCache.upsert({
      select: { updatedAt: true },
      where: { galleryId },
      create: {
        galleryId,
        dataSourceJson: "",
        queryJson: "",
        dataSourceJsonBr,
        queryJsonBr,
        expiresAt: freshUntil,
        freshUntil,
        staleUntil: new Date(now + STALE_TTL_MS),
        lastDeltaSyncAt: new Date(now),
        lastFullReconcileAt: new Date(now),
        lastSyncError: null,
      },
      update: {
        dataSourceJsonBr,
        queryJsonBr,
        expiresAt: freshUntil,
        freshUntil,
        staleUntil: new Date(now + STALE_TTL_MS),
        lastDeltaSyncAt: new Date(now),
        lastFullReconcileAt: new Date(now),
        lastSyncError: null,
      },
    });
    rememberParsed(galleryId, stored.updatedAt.getTime(), snapshot);

    return snapshot;
  } catch (error) {
    // Do not persist error objects (they can contain sensitive request details); a concise
    // reason is enough for local diagnostics and is cleared by the next successful sync.
    await db.galleryNotionCache.updateMany({
      where: { galleryId },
      data: { lastSyncError: storedSyncError(error) },
    });
    throw error;
  }
}

/**
 * Walks the cursor to the end of the data source, returning one response holding every row.
 *
 * Notion answers 100 rows at a time, and until now a Gallery only ever saw the first page —
 * so anything past the hundredth item was invisible and every count was a lower bound. The
 * merged result keeps the response shape its callers already expect, with `has_more` left
 * true only when MAX_PAGES cut the walk short, which is exactly when a count is still
 * partial.
 */
async function queryAllPages(
  notion: ReturnType<typeof getNotionClient>,
  dataSourceId: string,
  options?: Pick<QueryDataSourceParameters, "filter">,
  maxPages: number = MAX_PAGES,
): Promise<QueryDataSourceResponse> {
  let response = await notion.dataSources.query({
    data_source_id: dataSourceId,
    page_size: PAGE_SIZE,
    ...(options?.filter ? { filter: options.filter } : {}),
  });
  const results = [...response.results];
  let pages = 1;

  while (response.has_more && response.next_cursor && pages < maxPages) {
    // The walk is serial, so this is the one throttle that matters: without it a fast link
    // fires cursors back to back and trips Notion's rate limit.
    await wait(MIN_REQUEST_GAP_MS);
    response = await notion.dataSources.query({
      data_source_id: dataSourceId,
      page_size: PAGE_SIZE,
      start_cursor: response.next_cursor,
      ...(options?.filter ? { filter: options.filter } : {}),
    });
    results.push(...response.results);
    pages += 1;
  }

  return { ...response, results, has_more: Boolean(response.has_more), next_cursor: null };
}

/**
 * Merges changes made directly in Notion without blocking the reader's response. Deletions
 * and schema changes still need a bounded full reconcile because Notion's timestamp query
 * cannot enumerate records that no longer belong to the data source.
 */
export async function syncGalleryNotionSnapshot({
  galleryId,
  dataSourceId,
  accessToken,
}: {
  galleryId: string;
  dataSourceId: string;
  accessToken: string;
}): Promise<GallerySyncResult> {
  const pending = deltaSyncsInFlight.get(galleryId);
  if (pending) return pending;
  // Nothing to reconcile with: a native gallery's stored copy is rewritten by every write.
  if (await isNativeGallery(galleryId)) return { changed: false, reconciled: false };

  const sync = syncGalleryNotionSnapshotOnce({ galleryId, dataSourceId, accessToken });
  deltaSyncsInFlight.set(galleryId, sync);
  try {
    return await sync;
  } finally {
    deltaSyncsInFlight.delete(galleryId);
  }
}

async function syncGalleryNotionSnapshotOnce({
  galleryId,
  dataSourceId,
  accessToken,
}: {
  galleryId: string;
  dataSourceId: string;
  accessToken: string;
}): Promise<GallerySyncResult> {
  const fullRefresh = refreshesInFlight.get(galleryId);
  if (fullRefresh) {
    await fullRefresh;
    return { changed: true, reconciled: true };
  }

  const cached = await db.galleryNotionCache.findUnique({
    where: { galleryId },
    select: { lastFullReconcileAt: true, lastDeltaSyncAt: true, lastSyncError: true, updatedAt: true },
  });
  const now = Date.now();
  if (!cached || !cached.lastFullReconcileAt || now - cached.lastFullReconcileAt.getTime() >= FULL_RECONCILE_INTERVAL_MS) {
    await refreshGalleryNotionSnapshot({ galleryId, dataSourceId, accessToken });
    return { changed: true, reconciled: true };
  }
  if (cached.lastSyncError && now - cached.updatedAt.getTime() < FAILED_SYNC_BACKOFF_MS) {
    return { changed: false, reconciled: false };
  }

  const watermark = cached.lastDeltaSyncAt ?? cached.lastFullReconcileAt;
  const since = new Date(Math.max(0, watermark.getTime() - DELTA_OVERLAP_MS)).toISOString();
  try {
    const notion = getNotionClient(accessToken);
    const delta = await queryAllPages(notion, dataSourceId, {
      filter: {
        timestamp: "last_edited_time",
        last_edited_time: { after: since },
      },
    });
    return mergeDeltaIntoSnapshot(galleryId, delta.results.filter(isFullPage), new Date(now));
  } catch (error) {
    await recordSyncError(galleryId, error);
    throw error;
  }
}

/** Notion's edit stamp of a snapshot row, or -∞ for a partial page that has none. */
function editedAt(result: QueryDataSourceResponse["results"][number] | undefined): number {
  return result && "last_edited_time" in result && typeof result.last_edited_time === "string"
    ? Date.parse(result.last_edited_time)
    : Number.NEGATIVE_INFINITY;
}

/**
 * Applies `edit` to the current snapshot and stores the result, guarded by the row's
 * `updatedAt` so a concurrent full refresh is never overwritten by an older copy. The new
 * parsed snapshot is remembered directly, so the next reader does not parse it again.
 */
async function rewriteSnapshot(
  galleryId: string,
  edit: (snapshot: GalleryNotionSnapshot) => {
    results: QueryDataSourceResponse["results"] | null;
    data?: { freshUntil?: Date; staleUntil?: Date; lastDeltaSyncAt?: Date };
  } | null,
): Promise<{ written: boolean; changed: boolean }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // First against the version this server already holds parsed — almost always the current
    // one, and it saves a round trip on every save. A stale guess only fails the guarded
    // update below, and the retry reads the row.
    const memo = attempt === 0 ? parsedSnapshots.get(galleryId) : undefined;
    let version: Date;
    let snapshot: GalleryNotionSnapshot | null;
    if (memo) {
      version = new Date(memo.version);
      snapshot = memo.snapshot;
    } else {
      const meta = await db.galleryNotionCache.findUnique({ where: { galleryId }, select: { updatedAt: true } });
      if (!meta) return { written: false, changed: false };
      version = meta.updatedAt;
      snapshot = await loadParsedSnapshot(galleryId, version.getTime(), null);
    }
    if (!snapshot) return { written: false, changed: false };

    const next = edit(snapshot);
    if (!next) return { written: false, changed: false };
    const queryRes = next.results ? { ...snapshot.queryRes, results: next.results } : snapshot.queryRes;

    try {
      const stored = await db.galleryNotionCache.update({
        where: { galleryId, updatedAt: version },
        data: {
          ...(next.results ? { queryJsonBr: await packJson(queryRes) } : {}),
          ...next.data,
          lastSyncError: null,
        },
        select: { updatedAt: true },
      });
      rememberParsed(galleryId, stored.updatedAt.getTime(), buildSnapshot(snapshot.dataSourceRes, queryRes, null));
      return { written: true, changed: Boolean(next.results) };
    } catch {
      // Another writer got there first; re-read and apply the edit on top of theirs.
    }
  }
  return { written: false, changed: false };
}

async function mergeDeltaIntoSnapshot(
  galleryId: string,
  deltaPages: PageObjectResponse[],
  syncedAt: Date,
): Promise<GallerySyncResult> {
  const { changed } = await rewriteSnapshot(galleryId, (snapshot) => {
    const results = [...snapshot.queryRes.results];
    let dirty = false;
    for (const page of deltaPages) {
      const index = results.findIndex((result) => result.id === page.id);
      if (editedAt(index >= 0 ? results[index] : undefined) >= Date.parse(page.last_edited_time)) continue;
      if (index >= 0) results[index] = page;
      else results.push(page);
      dirty = true;
    }
    return {
      results: dirty ? results : null,
      data: {
        freshUntil: new Date(syncedAt.getTime() + FRESH_TTL_MS),
        staleUntil: new Date(syncedAt.getTime() + STALE_TTL_MS),
        lastDeltaSyncAt: syncedAt,
      },
    };
  });
  return { changed, reconciled: false };
}

async function recordSyncError(galleryId: string, error: unknown) {
  await db.galleryNotionCache.updateMany({
    where: { galleryId },
    data: { lastSyncError: storedSyncError(error) },
  });
}

/**
 * Applies Hallery's own successful page write to an existing snapshot. This preserves
 * read-your-own-write without replacing schema or unrelated pages with a new full crawl.
 */
export async function patchGalleryNotionSnapshot(galleryId: string, page: PageObjectResponse): Promise<boolean> {
  const { written } = await rewriteSnapshot(galleryId, (snapshot) => {
    const index = snapshot.queryRes.results.findIndex((result) => result.id === page.id);
    if (editedAt(index >= 0 ? snapshot.queryRes.results[index] : undefined) > Date.parse(page.last_edited_time)) {
      return null;
    }
    const results = [...snapshot.queryRes.results];
    if (index >= 0) results[index] = page;
    else results.push(page);
    return { results };
  });
  return written;
}

/** Takes a deleted record out of the stored copy. False when it could not be rewritten. */
export async function removeFromGalleryNotionSnapshot(galleryId: string, pageId: string): Promise<boolean> {
  const { written } = await rewriteSnapshot(galleryId, (snapshot) => {
    const results = snapshot.queryRes.results.filter((result) => result.id !== pageId);
    return results.length === snapshot.queryRes.results.length ? null : { results };
  });
  return written;
}

/**
 * The far-off moment a native gallery's copy is fresh until. That copy caches nothing
 * remote — every write rewrites it — so the freshness checks above must never send it off
 * to Notion.
 */
const NATIVE_FOREVER = new Date("9999-12-31T00:00:00.000Z");

/** Stores a native gallery's copy, built from its own rows, where a Notion snapshot would go. */
export async function storeNativeSnapshot(
  galleryId: string,
  dataSourceRes: GetDataSourceResponse,
  queryRes: QueryDataSourceResponse,
): Promise<GalleryNotionSnapshot> {
  const snapshot = buildSnapshot(dataSourceRes, queryRes, null);
  const [dataSourceJsonBr, queryJsonBr] = await Promise.all([packJson(dataSourceRes), packJson(queryRes)]);
  const now = new Date();
  const data = {
    dataSourceJsonBr,
    queryJsonBr,
    expiresAt: NATIVE_FOREVER,
    freshUntil: NATIVE_FOREVER,
    staleUntil: NATIVE_FOREVER,
    lastDeltaSyncAt: now,
    lastFullReconcileAt: now,
    lastSyncError: null,
  };
  const stored = await db.galleryNotionCache.upsert({
    select: { updatedAt: true },
    where: { galleryId },
    create: { galleryId, dataSourceJson: "", queryJson: "", ...data },
    update: data,
  });
  rememberParsed(galleryId, stored.updatedAt.getTime(), snapshot);
  return snapshot;
}

/**
 * A complete crawl of a Notion gallery, well past the usual row ceiling — what converting
 * it to a native gallery copies. `has_more` still set means even this one cut it short.
 */
export function crawlWholeGallery(options: {
  galleryId: string;
  dataSourceId: string;
  accessToken: string;
}): Promise<GalleryNotionSnapshot> {
  return fetchAndStoreGalleryNotionSnapshot({ ...options, maxPages: 400 });
}

