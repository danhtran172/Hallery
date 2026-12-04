import { createClient } from "@supabase/supabase-js";

/**
 * Hallery's copies of cover images, in a private Supabase Storage bucket.
 *
 * They used to sit on the local disk, which stopped working once the database moved to
 * Supabase: a Vercel function has no writable disk worth keeping, and a row saying "this
 * cover is stored" would point at a file only one machine had. In the bucket, the PC and
 * every Vercel instance see the same files.
 *
 * Private on purpose: the bytes reach a browser only through /api/covers, behind sign-in.
 * Without SUPABASE_URL and SUPABASE_SECRET_KEY nothing is stored, and covers fall
 * back to Notion's own (expiring) URLs, as they always did for a failed download.
 */

const BUCKET = "covers";

type Bucket = ReturnType<ReturnType<typeof createClient>["storage"]["from"]>;

const buckets = new Map<string, Bucket | null>();
const bucketsReady = new Map<string, Promise<void>>();

/**
 * A private bucket by name. "covers" is a cache, pruned to a byte budget; native galleries'
 * own files live in another bucket (see native-files.ts) that nothing ever prunes.
 */
export function storageBucket(name: string = BUCKET): Bucket | null {
  if (!buckets.has(name)) {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    buckets.set(
      name,
      url && key
        ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).storage.from(name)
        : null,
    );
  }
  return buckets.get(name) ?? null;
}

function storage(): Bucket | null {
  return storageBucket(BUCKET);
}

/** Creates the bucket the first time a write finds it missing, once per instance. */
export function ensureBucket(name: string = BUCKET): Promise<void> {
  let ready = bucketsReady.get(name);
  if (!ready) {
    ready = (async () => {
      const url = process.env.SUPABASE_URL;
      const key = process.env.SUPABASE_SECRET_KEY;
      if (!url || !key) return;
      const { error } = await createClient(url, key, { auth: { persistSession: false } }).storage.createBucket(name, {
        public: false,
      });
      // "already exists" is the outcome we wanted.
      if (error && !/exist/i.test(error.message)) throw error;
    })().catch((error) => {
      bucketsReady.delete(name);
      throw error;
    });
    bucketsReady.set(name, ready);
  }
  return ready;
}

export function blobStoreEnabled(): boolean {
  return storage() !== null;
}

/**
 * Recently used files, in memory. Each one fetched from the bucket costs a round trip to
 * Supabase Storage (~0.7 s from the owner's PC for a 20 KB card), and a gallery asks for
 * dozens at once. Derivative names carry a hash of their source, so a cached copy never goes
 * stale; the original's fixed name is refreshed by `putBlob` below. Bounded by bytes, and
 * files too big to be worth keeping (full originals) are skipped.
 */
const MEMORY_BUDGET_BYTES = 64 * 1024 * 1024;
const MEMORY_MAX_FILE_BYTES = 512 * 1024;
const memory = new Map<string, Buffer>();
let memoryBytes = 0;

function remember(name: string, bytes: Buffer) {
  forget(name);
  if (bytes.byteLength > MEMORY_MAX_FILE_BYTES) return;
  memory.set(name, bytes);
  memoryBytes += bytes.byteLength;
  for (const [oldest, oldBytes] of memory) {
    if (memoryBytes <= MEMORY_BUDGET_BYTES) break;
    memory.delete(oldest);
    memoryBytes -= oldBytes.byteLength;
  }
}

function forget(name: string) {
  const known = memory.get(name);
  if (!known) return;
  memory.delete(name);
  memoryBytes -= known.byteLength;
}

export async function putBlob(name: string, bytes: Buffer, contentType: string): Promise<void> {
  const store = storage();
  if (!store) throw new Error("Blob store is not configured");
  const upload = () => store.upload(name, bytes, { contentType, upsert: true, cacheControl: "31536000" });
  let { error } = await upload();
  if (error && /bucket not found/i.test(error.message)) {
    await ensureBucket();
    ({ error } = await upload());
  }
  if (error) throw error;
  // Just made, so likely asked for in a moment — the card that requested it is waiting.
  remember(name, bytes);
}

export async function getBlob(name: string): Promise<Buffer | null> {
  const known = memory.get(name);
  if (known) {
    // Re-insert so the map's order stays least-recently-used first.
    memory.delete(name);
    memory.set(name, known);
    return known;
  }
  const store = storage();
  if (!store) return null;
  const { data, error } = await store.download(name);
  if (error || !data) return null;
  const bytes = Buffer.from(await data.arrayBuffer());
  remember(name, bytes);
  return bytes;
}

export type BlobEntry = { name: string; size: number; usedAt: number };

/** Every stored file with its size and last use, for pruning to a byte budget. */
export async function listBlobs(): Promise<BlobEntry[]> {
  const store = storage();
  if (!store) return [];
  const entries: BlobEntry[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await store.list("", { limit: pageSize, offset, sortBy: { column: "name", order: "asc" } });
    if (error || !data) return entries;
    for (const file of data) {
      if (!file.id || !file.metadata) continue;
      const usedAt = Date.parse(file.last_accessed_at ?? file.updated_at ?? file.created_at ?? "") || 0;
      entries.push({ name: file.name, size: file.metadata.size, usedAt });
    }
    if (data.length < pageSize) return entries;
  }
}

export async function removeBlobs(names: string[]): Promise<void> {
  const store = storage();
  if (!store || names.length === 0) return;
  for (const name of names) forget(name);
  for (let start = 0; start < names.length; start += 100) {
    await store.remove(names.slice(start, start + 100));
  }
}
