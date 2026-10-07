/**
 * One-off: copies everything Hallery kept in the old SQLite file (dev.db) into Supabase.
 *
 *   node scripts/copy-sqlite-to-supabase.mjs
 *
 * Run after `npx prisma migrate deploy` has created the tables. Reads dev.db read-only and
 * writes through DIRECT_URL in one transaction, so it either copies everything or nothing.
 * Refuses to run when Supabase already holds a workspace, so it cannot duplicate data.
 *
 * PageImageCache is left behind on purpose: its rows name files on this PC's disk, which
 * the new bucket does not have. Covers are fetched again from Notion as galleries open.
 */
import "dotenv/config";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import pg from "pg";

// A plain path: node:sqlite on Node 22.14 refuses a file URL.
const SQLITE_PATH = fileURLToPath(new URL("../dev.db", import.meta.url));
const TABLES = [
  "Workspace",
  "Gallery",
  "GalleryView",
  "GalleryNotionCache",
  "CoverPosition",
  "CategoryAxis",
  "PropertyConfig",
];

const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
if (!connectionString?.startsWith("postgres")) {
  console.error("DIRECT_URL (hoặc DATABASE_URL) phải là chuỗi kết nối Postgres của Supabase.");
  process.exit(1);
}

const sqlite = new DatabaseSync(SQLITE_PATH, { readOnly: true });
const client = new pg.Client({ connectionString });
await client.connect();

/** Prisma's SQLite stored dates as ISO text (older rows: epoch ms) and booleans as 0/1. */
function convert(value, type) {
  if (value === null || value === undefined) return null;
  if (type === "boolean") return Boolean(value);
  if (type.startsWith("timestamp")) {
    const date = typeof value === "number" ? new Date(value) : new Date(String(value));
    // Prisma keeps UTC in `timestamp without time zone`; an ISO string with Z keeps it UTC.
    return date.toISOString();
  }
  return value;
}

try {
  const existing = await client.query('select count(*)::int as n from "Workspace"');
  if (existing.rows[0].n > 0) {
    console.error(`Supabase đã có ${existing.rows[0].n} workspace — dừng để không chép trùng.`);
    process.exit(1);
  }

  await client.query("begin");
  const parents = [];
  for (const table of TABLES) {
    const columns = await client.query(
      "select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = $1",
      [table],
    );
    const types = new Map(columns.rows.map((row) => [row.column_name, row.data_type]));
    const rows = sqlite.prepare(`select * from "${table}"`).all();

    for (const row of rows) {
      const names = Object.keys(row).filter((name) => types.has(name));
      const values = names.map((name) => {
        // Self-reference: link sub-galleries once every gallery exists.
        if (table === "Gallery" && name === "parentGalleryId") {
          if (row[name]) parents.push([row.id, row[name]]);
          return null;
        }
        return convert(row[name], types.get(name));
      });
      const placeholders = names.map((_, index) => `$${index + 1}`).join(", ");
      await client.query(
        `insert into "${table}" (${names.map((name) => `"${name}"`).join(", ")}) values (${placeholders})`,
        values,
      );
    }
    console.log(`${table}: ${rows.length}`);
  }
  for (const [id, parentId] of parents) {
    await client.query('update "Gallery" set "parentGalleryId" = $2 where id = $1', [id, parentId]);
  }
  await client.query("commit");
  console.log("Xong.");
} catch (error) {
  await client.query("rollback").catch(() => undefined);
  console.error("Không chép được, Supabase giữ nguyên:", error.message);
  process.exitCode = 1;
} finally {
  await client.end();
  sqlite.close();
}
