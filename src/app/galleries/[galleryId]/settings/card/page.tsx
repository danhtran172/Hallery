import type { Metadata } from "next";
import { SettingsHeader } from "@/components/settings-header";
import { notFound } from "next/navigation";
import { isFullDataSource, isFullPage, type PageObjectResponse } from "@notionhq/client";
import { db } from "@/lib/db";
import { currentOwnerId, galleryOf } from "@/lib/auth/access";
import { getGalleryNotionSnapshot, type GalleryNotionSnapshot } from "@/lib/gallery-notion-cache";
import { getPageIcon, getPageTitle, getTitlePropertyName } from "@/lib/notion-schema";
import {
  arrangementsFor,
  cardEligibleProperties,
  createDefaultCardLayout,
  parseCardLayout,
  type CoverOrientation,
} from "@/lib/card-layout";
import {
  COVER_RATIOS,
  PAGE_COVER,
  listImagePropertyNames,
  parseGalleryConfig,
  resolveCoverUrl,
  resolveCardsPerRow,
  resolveDetailCoverShape,
  resolveDetailWidth,
  resolveFormCoverShape,
  listUploadTargetNames,
} from "@/lib/notion-cover";
import { parseFormDefaults } from "@/lib/create-form";
import { buildRelationLinks } from "@/lib/render-context";
import type { RelationLink } from "@/lib/property-render";
import { ensureGalleryViews, parseViewLayoutConfig, viewTypeOf } from "@/lib/gallery-view";
import { isNotionAccessError } from "@/lib/notion-errors";
import { CardLayoutEditor, type PreviewRecord } from "./card-layout-editor";

export const metadata: Metadata = { title: "Bố cục card" };

export default async function CardLayoutSettingsPage({
  params,
  searchParams,
}: PageProps<"/galleries/[galleryId]/settings/card">) {
  const { galleryId } = await params;
  const { view: viewParam, back, mode } = await searchParams;
  const initialMode = mode === "detail" || mode === "form" ? mode : "gallery";
  const gallery = await db.gallery.findFirst({
    where: { id: galleryId, ...galleryOf(await currentOwnerId()) },
    include: { workspace: true, propertyConfigs: { orderBy: { sortOrder: "asc" } }, views: { orderBy: { sortOrder: "asc" } } },
  });
  if (!gallery) notFound();
  const views = await ensureGalleryViews(gallery);
  const requestedViewId = typeof viewParam === "string" ? viewParam : null;
  const view = views.find((entry) => entry.id === requestedViewId) ?? views[0];
  const viewType = viewTypeOf(view);

  const properties = cardEligibleProperties(gallery.propertyConfigs);
  const config = parseGalleryConfig(gallery.displayConfig);
  const viewConfig = parseViewLayoutConfig(view.layoutConfig, config);
  const stored = parseCardLayout(viewConfig.card) ?? createDefaultCardLayout(gallery.propertyConfigs);

  const aspect: CoverOrientation =
    viewConfig.coverAspect === "portrait" || viewConfig.coverAspect === "square" || viewConfig.coverAspect === "circle"
      ? viewConfig.coverAspect
      : "landscape";

  // A stored arrangement this cover shape no longer offers would leave the picker showing
  // nothing selected, so pull it back to one that exists.
  const allowed = arrangementsFor(aspect);
  const layout = allowed.includes(stored.arrangement)
    ? stored
    : { ...stored, arrangement: allowed[0], regions: { main: stored.regions.main ?? stored.regions.below } };
  const ratio = viewConfig.coverRatio && COVER_RATIOS[aspect].includes(viewConfig.coverRatio)
    ? viewConfig.coverRatio
    : COVER_RATIOS[aspect][0];

  // An untouched detail opens on the card's own arrangement — the same thing the Card
  // Detail is already rendering, so the editor shows the truth rather than a blank.
  const detailLayout = parseCardLayout(config.detailCard) ?? layout;
  const detailShape = resolveDetailCoverShape(config);
  const formShape = resolveFormCoverShape(config);

  // A form starts empty rather than borrowing the card: what reads well on a thumbnail is
  // rarely what you want to be asked for when adding an item.
  const formLayout = parseCardLayout(config.formCard) ?? {
    ...createDefaultCardLayout([]),
    arrangement: "no-cover" as const,
  };

  // The editor works without live data — it only loses its preview — so a Notion outage
  // must not lock someone out of arranging their cards.
  const snapshot = await getGalleryNotionSnapshot({
    galleryId,
    dataSourceId: gallery.notionDataSourceId,
    accessToken: gallery.workspace.accessToken,
  }).catch((error: unknown) => {
    if (isNotionAccessError(error)) return null;
    throw error;
  });
  const preview = snapshot ? loadPreviewItems(snapshot) : EMPTY_PREVIEW;
  // Relation names come only from snapshots already cached, as on the Gallery grid — the
  // preview never waits on a linked table being fetched.
  const previewRelations: Record<string, RelationLink> =
    snapshot && preview.pages.length > 0
      ? await buildRelationLinks({
          workspaceId: gallery.workspaceId,
          dataSource: isFullDataSource(snapshot.dataSourceRes) ? snapshot.dataSourceRes : null,
          pages: preview.pages,
          crawl: false,
        }).catch(() => ({}))
      : {};

  return (
    <div className="@container flex w-full flex-1 animate-page-in flex-col px-5 py-6 sm:px-8">
      <SettingsHeader
        galleryId={galleryId}
        galleryName={gallery.name}
        native={gallery.source === "native"}
        viewId={view.id}
        viewType={viewType}
        back={typeof back === "string" ? back : undefined}
        active="card"
        compact
      />

      {properties.length === 0 ? (
        <p className="empty-state">Database này chưa có property nào ngoài tiêu đề để đưa lên card.</p>
      ) : (
        <CardLayoutEditor
          galleryId={galleryId}
          viewId={view.id}
          initialMode={initialMode}
          tableView={viewType === "table"}
          properties={properties.map((p) => ({
            notionPropertyId: p.notionPropertyId,
            notionPropertyName: p.notionPropertyName,
            notionPropertyType: p.notionPropertyType,
            resolvedType: p.resolvedType,
            displayConfig: p.displayConfig,
            detailDisplayConfig: p.detailDisplayConfig,
          }))}
          initialShape={{ aspect, ratio }}
          initialDetailShape={{
            aspect: detailShape.aspect === "none" ? "landscape" : detailShape.aspect,
            ratio: detailShape.ratio,
          }}
          initialLayout={layout}
          initialDetailLayout={detailLayout}
          initialFormLayout={formLayout}
          initialFormShape={{
            aspect: formShape.aspect === "none" ? "landscape" : formShape.aspect,
            ratio: formShape.ratio,
          }}
          initialFormCoverTarget={config.formCoverTarget ?? PAGE_COVER}
          uploadProperties={preview.uploadProperties}
          initialFormDefaults={parseFormDefaults(config.formDefaults)}
          initialDetailWidth={resolveDetailWidth(config)}
          initialCoverSource={viewConfig.coverSource ?? PAGE_COVER}
          imageProperties={preview.imageProperties}
          previewItems={preview.items}
          previewRelations={previewRelations}
          cardsPerRow={resolveCardsPerRow(viewConfig)}
        />
      )}
    </div>
  );
}

/**
 * How many sample items the preview carries. Each one ships its raw Notion values to the
 * browser so the preview renders exactly as a card does, so this stays small.
 */
const PREVIEW_ITEM_LIMIT = 24;

type PreviewData = {
  items: PreviewRecord[];
  /** The sampled pages themselves, for resolving their relations on the server. */
  pages: PageObjectResponse[];
  /** Files/URL properties that could serve as a cover — the source picker's options. */
  imageProperties: string[];
  /** Files properties, the only ones an upload can be written into. */
  uploadProperties: string[];
};
const EMPTY_PREVIEW: PreviewData = {
  items: [],
  pages: [],
  imageProperties: [],
  uploadProperties: [],
};

function loadPreviewItems(snapshot: GalleryNotionSnapshot): PreviewData {
  try {
    const { dataSourceRes: dataSource, queryRes: query } = snapshot;
    const titleProperty = "properties" in dataSource ? getTitlePropertyName(dataSource.properties) : null;
    const imageProperties = isFullDataSource(dataSource) ? listImagePropertyNames(dataSource) : [];
    const coverSources = [PAGE_COVER, ...imageProperties.map((name) => `property:${name}`)];
    const pages = query.results
      .filter(isFullPage)
      .sort(() => Math.random() - 0.5)
      .slice(0, PREVIEW_ITEM_LIMIT);
    const items = pages.map((page) => ({
      pageId: page.id,
      title: getPageTitle(page, titleProperty),
      icon: getPageIcon(page),
      values: Object.fromEntries(Object.values(page.properties).map((value) => [value.id, value])),
      coverUrls: Object.fromEntries(coverSources.map((source) => [source, resolveCoverUrl(page, source)])),
    }));

    return {
      items,
      pages,
      imageProperties,
      uploadProperties: isFullDataSource(dataSource) ? listUploadTargetNames(dataSource) : [],
    };
  } catch {
    return EMPTY_PREVIEW;
  }
}
