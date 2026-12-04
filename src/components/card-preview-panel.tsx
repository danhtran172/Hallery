import type { PageObjectResponse } from "@notionhq/client";
import { CardIcon } from "@/components/gallery-card";
import { PropertyValue } from "@/components/property-value";
import { parseDisplayConfig } from "@/lib/display-config";
import { propertyById } from "@/lib/page-properties";
import type { ItemImageView } from "@/lib/card-preview";
import type { RenderContext } from "@/lib/property-render";

/** One line of a preview, resolved once per gallery rather than once per card. */
export type PreviewEntry =
  | { kind: "property"; id: string; label: string; showLabel: boolean; displayConfig: string }
  | { kind: "images"; id: string; label: string; showLabel: boolean };

export type ResolvedPreview = { title: boolean; cover: boolean; entries: PreviewEntry[] };

/**
 * What the hover preview of one card holds. Drawn on the server with the card, so opening
 * it costs nothing but the pictures, which only load once it opens.
 */
export function CardPreviewPanel({
  page,
  title,
  icon,
  coverUrl,
  preview,
  images,
  context,
}: {
  page: PageObjectResponse;
  title: string;
  icon: string | null;
  coverUrl: string | null;
  preview: ResolvedPreview;
  images: Map<string, ItemImageView[]> | undefined;
  context: RenderContext;
}) {
  const rows = preview.entries.flatMap((entry): { entry: PreviewEntry; node: React.ReactNode }[] => {
    if (entry.kind === "images") {
      const list = images?.get(entry.id) ?? [];
      return list.length ? [{ entry, node: <ImageFrame images={list} /> }] : [];
    }
    const value = propertyById(page, entry.id);
    if (!value) return [];
    return [
      { entry, node: <PropertyValue value={value} displayConfig={parseDisplayConfig(entry.displayConfig)} context={context} /> },
    ];
  });

  return (
    <div className="flex flex-col">
      {preview.cover && coverUrl && (
        <div className="h-40 w-full shrink-0 bg-subtle bg-cover bg-center" style={{ backgroundImage: `url(${JSON.stringify(coverUrl)})` }} />
      )}
      <div className="flex flex-col gap-2.5 p-3.5">
        {preview.title && (
          <div className="flex items-center gap-2">
            <CardIcon icon={icon} />
            <p className="display min-w-0 text-[15px] leading-snug break-words text-ink">{title}</p>
          </div>
        )}
        {rows.map(({ entry, node }) =>
          entry.kind === "images" ? (
            <div key={entry.id} className="flex flex-col gap-1">
              {entry.showLabel && <span className="text-[11px] text-muted">{entry.label}</span>}
              {node}
            </div>
          ) : (
            <div key={entry.id} className={entry.showLabel ? "grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2 text-sm" : "text-sm"}>
              {entry.showLabel && <span className="min-w-0 truncate text-[12px] leading-5 text-muted">{entry.label}</span>}
              <span className="min-w-0 break-words text-ink-soft">{node}</span>
            </div>
          ),
        )}
        {!preview.title && rows.length === 0 && <p className="text-xs text-faint">Item này chưa có gì để xem trước.</p>}
      </div>
    </div>
  );
}

/** Up to six pictures, three across: a 3 × 2 frame. */
export function ImageFrame({ images }: { images: ItemImageView[] }) {
  return (
    <div className="grid grid-cols-3 gap-1">
      {images.slice(0, 6).map((image) => (
        // eslint-disable-next-line @next/next/no-img-element -- private files behind /api/files, not for the optimizer
        <img key={image.id} src={image.thumbUrl} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-lg bg-subtle object-cover" />
      ))}
    </div>
  );
}
