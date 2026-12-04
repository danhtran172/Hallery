import { apiOwnerId, ownsGallery } from "@/lib/auth/access";
import { isSafeKey, readNativeFile } from "@/lib/native-files";

/**
 * Serves a native gallery's stored file. The first segment is the gallery, and only its
 * owner gets the bytes; the names are random and never reused, so the browser may keep them.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/files/[...path]">) {
  const { path } = await ctx.params;
  const key = path.join("/");
  if (path.length !== 2 || !isSafeKey(key)) return new Response("Not found", { status: 404 });

  const ownerId = await apiOwnerId();
  if (!ownerId) return new Response("Unauthorized", { status: 401 });
  if (!(await ownsGallery(ownerId, path[0]))) return new Response("Not found", { status: 404 });

  const file = await readNativeFile(key);
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.contentType,
      "Cache-Control": "private, max-age=31536000, immutable",
      // Stored files are opened, not run: an SVG or HTML upload must never script the app.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
