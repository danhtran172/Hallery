/**
 * The hover preview of a gallery card: a panel that opens beside a card while the pointer
 * rests on it, showing what the reader picked — the title, the cover, some properties, and
 * Hallery's own image properties ("Ảnh preview", up to six pictures in a 3 × 2 frame).
 *
 * The preview belongs to a view, like the card it hovers over (`GalleryConfig.preview`).
 * Image properties belong to the gallery (`GalleryConfig.imageSets`): they are data, and
 * every view reads the same pictures. Pure, so the editor and the server share it.
 */

/**
 * Id prefix of a Hallery-only image property. Notion property ids are short and
 * URL-encoded, so it can never collide with one (the same reasoning as Hallery buttons).
 */
export const IMAGE_SET_PREFIX = "hallery-images:";

/** A 3 × 2 frame: past six pictures the preview stops being a glance. */
export const MAX_SET_IMAGES = 6;

export const MAX_SET_NAME = 60;

export type ImageSetDef = { id: string; name: string };

export type PreviewField = { id: string; showLabel: boolean };

export type CardPreviewConfig = {
  enabled: boolean;
  title: boolean;
  cover: boolean;
  /** Notion property ids and image-property ids, in the order the panel draws them. */
  fields: PreviewField[];
};

/** The preview's picture of one item, as the card and the detail draw it. */
export type ItemImageView = { id: string; url: string; thumbUrl: string };

export function isImageSetId(id: string): boolean {
  return id.startsWith(IMAGE_SET_PREFIX);
}

export function parseImageSets(raw: unknown): ImageSetDef[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const sets: ImageSetDef[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, name } = entry as { id?: unknown; name?: unknown };
    if (typeof id !== "string" || !isImageSetId(id) || seen.has(id)) continue;
    seen.add(id);
    sets.push({ id, name: typeof name === "string" && name.trim() ? name.trim().slice(0, MAX_SET_NAME) : "Ảnh preview" });
  }
  return sets;
}

export function parsePreviewConfig(raw: unknown): CardPreviewConfig | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const fields: PreviewField[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value.fields)) {
    for (const entry of value.fields) {
      if (typeof entry !== "object" || entry === null) continue;
      const { id, showLabel } = entry as { id?: unknown; showLabel?: unknown };
      if (typeof id !== "string" || id === "" || seen.has(id)) continue;
      seen.add(id);
      fields.push({ id, showLabel: showLabel !== false });
    }
  }
  return {
    enabled: value.enabled === true,
    title: value.title !== false,
    cover: value.cover === true,
    fields,
  };
}

/**
 * What a preview shows before anyone arranges it: the title, the first few properties with
 * their names (a preview is where a card's unlabelled values get explained), and every
 * image property — the pictures are usually why a preview is switched on.
 */
export function defaultPreviewConfig(propertyIds: string[], imageSets: ImageSetDef[]): CardPreviewConfig {
  return {
    enabled: false,
    title: true,
    cover: false,
    fields: [
      ...propertyIds.slice(0, 5).map((id) => ({ id, showLabel: true })),
      ...imageSets.map((set) => ({ id: set.id, showLabel: true })),
    ],
  };
}

/** A preview with nothing in it would open an empty panel; it reads as off instead. */
export function previewHasContent(config: CardPreviewConfig): boolean {
  return config.title || config.cover || config.fields.length > 0;
}
