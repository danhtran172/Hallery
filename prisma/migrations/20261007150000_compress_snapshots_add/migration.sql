-- A Gallery's Notion snapshot moves from plain JSON text to brotli-compressed bytes. The
-- 290-item snapshot was 945 KB of JSON: ~300 ms to read from Supabase and ~130 ms to write
-- back on every item save. Compressed it is ~42 KB, one round trip either way.
--
-- Added beside the text columns so the existing rows could be converted by a one-off node
-- script (Postgres cannot brotli). The text columns are no longer read; dropping them is a
-- later migration, once the owner approves deleting the old copies.
ALTER TABLE "GalleryNotionCache" ADD COLUMN "dataSourceJsonBr" BYTEA, ADD COLUMN "queryJsonBr" BYTEA;
