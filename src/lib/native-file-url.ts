/**
 * Links to a native gallery's stored files: `/api/files/<galleryId>/<name>`. Pure, so the
 * browser side (which draws these links) and the server side (which stores and serves the
 * bytes, see native-files.ts) agree on one shape.
 */

export const NATIVE_FILE_PREFIX = "/api/files/";

export function nativeFileUrl(key: string): string {
  return `${NATIVE_FILE_PREFIX}${key}`;
}

/** `<galleryId>/<file>` and nothing that could climb out of it. */
export function isSafeKey(key: string): boolean {
  return /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(key) && !key.includes("..");
}

/** The bucket key behind a stored file's link, or null for any other link. */
export function nativeFileKey(url: string): string | null {
  if (!url.startsWith(NATIVE_FILE_PREFIX)) return null;
  const key = url.slice(NATIVE_FILE_PREFIX.length).split("?")[0];
  return isSafeKey(key) ? key : null;
}
