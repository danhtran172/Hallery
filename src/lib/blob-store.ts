import { createClient } from "@supabase/supabase-js";

/**
 * Hallery's copies of cover images, in a private Supabase Storage bucket.
 *
 * They used to sit on the local disk, which stopped working once the database moved to
 * Supabase: a Vercel function has no writable disk worth keeping, and a row saying "this
 * cover is stored" would point at a file only one machine had. In the bucket, the PC and
 * every Vercel instance see the same files.
 *
 * Private on purpose: the bytes reach a browser only through /api/covers, behind the app's
 * password. Without SUPABASE_URL and SUPABASE_SECRET_KEY nothing is stored, and covers fall
 * back to Notion's own (expiring) URLs, as they always did for a failed download.
 */

const BUCKET = "covers";

type Bucket = ReturnType<ReturnType<typeof createClient>["storage"]["from"]>;

let bucket: Bucket | null | undefined;
let bucketReady: Promise<void> | null = null;

function storage(): Bucket | null {
  if (bucket === undefined) {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    bucket = url && key
      ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).storage.from(BUCKET)
      : null;
  }
  return bucket;
}

/** Creates the bucket the first time a write finds it missing, once per instance. */
function ensureBucket(): Promise<void> {
  bucketReady ??= (async () => {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!url || !key) return;
    const { error } = await createClient(url, key, { auth: { persistSession: false } }).storage.createBucket(BUCKET, {
      public: false,
    });
    // "already exists" is the outcome we wanted.
    if (error && !/exist/i.test(error.message)) throw error;
  })().catch((error) => {
    bucketReady = null;
    throw error;
  });
  return bucketReady;
}

export function blobStoreEnabled(): boolean {
  return storage() !== null;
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
}

export async function getBlob(name: string): Promise<Buffer | null> {
  const store = storage();
  if (!store) return null;
  const { data, error } = await store.download(name);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

export async function blobExists(name: string): Promise<boolean> {
  const store = storage();
  if (!store) return false;
  const { data, error } = await store.exists(name);
  return !error && data;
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
  for (let start = 0; start < names.length; start += 100) {
    await store.remove(names.slice(start, start + 100));
  }
}
