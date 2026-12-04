import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isFullDataSource, type PageObjectResponse } from "@notionhq/client";
import { db } from "@/lib/db";
import { currentOwnerId, galleryOf } from "@/lib/auth/access";
import { SNAPSHOT_META_SELECT, getGalleryNotionSnapshot, type GalleryNotionSnapshot } from "@/lib/gallery-notion-cache";
import { isNotionAccessError } from "@/lib/notion-errors";
import { NotionProblemBanner, NotionProblemState } from "@/components/notion-problem";
import { getPageIcon, getPageTitle, getTitlePropertyName } from "@/lib/notion-schema";
import {
  CONTENT_IMAGE,
  PAGE_COVER,
  PROPERTY_PREFIX,
  parseGalleryConfig,
  resolveCardsPerRow,
  resolveCoverRatio,
  resolveCoverUrl,
  resolveFormCoverShape,
} from "@/lib/notion-cover";
import { syncPropertyConfigs, syncResolvedTypes } from "@/lib/property-config-sync";
import { CategoryBar } from "@/components/category-bar";
import { bucketPages, filterPagesByCategory } from "@/lib/category";
import {
  ARRANGEMENTS,
  TITLE_FIELD_ID,
  cardKindOf,
  cardRowShare,
  cardWidthFactor,
  isRoundCover,
  parseCardLayout,
  resolveCardLayout,
} from "@/lib/card-layout";
import { CreateItemPopup, type CreateFormField } from "@/components/create-item-popup";
import { FORM_FIELD_TYPES, parseFormDefaults, parseFormLastValues, resolveDefaultValue } from "@/lib/create-form";
import { GalleryToolbar, type ToolbarProperty } from "@/components/gallery-toolbar";
import { GalleryViewBar } from "@/components/gallery-view-bar";
import {
  RETURN_PARAM,
  applyGalleryQuery,
  distinctValues,
  groupPages,
  isQueryActive,
  parseGalleryQuery,
  returnQueryString,
} from "@/lib/gallery-query";
import { categoryFieldOf, hasCategoryColumns } from "@/lib/item-fields";
import { categoryOptionsOf } from "@/lib/native-store";
import { ensureGalleryViews, parseViewLayoutConfig, parseViewQuery, viewTypeOf } from "@/lib/gallery-view";
import { configTypeOf } from "@/lib/property-kind";
import { parseDisplayConfig } from "@/lib/display-config";
import { RelationGalleryMenu } from "@/components/relation-gallery-menu";
import { listRelationGalleries } from "@/lib/relation-galleries";
import { GallerySyncHeartbeat } from "@/components/gallery-sync-heartbeat";
import { DeferredCards } from "@/components/deferred-cards";
import { AutoHideBar } from "@/components/auto-hide-bar";
import { LoadMore } from "@/components/load-more";
import { GalleryCard, type CardCoverModel } from "@/components/gallery-card";
import { CardPreviewPanel, type PreviewEntry, type ResolvedPreview } from "@/components/card-preview-panel";
import { defaultPreviewConfig, isImageSetId, parseImageSets, parsePreviewConfig, previewHasContent } from "@/lib/card-preview";
import { itemImagesFor } from "@/lib/item-images";
import type { PreviewEditorData } from "@/components/preview-editor-dialog";
import { buildButtonConfigs, buildRelationLinks } from "@/lib/render-context";
import { itemHref, type RenderContext } from "@/lib/property-render";
import { shortHash } from "@/lib/short-hash";
import { hasNotion } from "@/lib/workspace-kind";
import { notionPageUrl } from "@/lib/notion-url";
import { GalleryHeader, type SettingsLink } from "@/components/gallery-header";
import { GalleryTableRow, buildTableCells, type TableThumb } from "@/components/gallery-table";
import { TableFrame, type TableHeaderColumn, type TableLook } from "@/components/table-frame";
import {
  createDefaultTableLayout,
  parseTableLayout,
  parseViewType,
  resolveTableColumns,
  stickyColumnCount,
  thumbBox,
  type ViewType,
} from "@/lib/table-layout";
import { TrashedGalleryState } from "@/components/trashed-gallery";
import { settingsHref } from "@/components/settings-header";
import { Icon } from "@/components/icons";
import { SourceTag } from "@/components/source-tag";
import { requestTime } from "@/lib/relative-time";
import { optionColorsOf } from "@/lib/pill-colors";
import {
  coverSourceFingerprint,
  storedCoverCardUrl,
  storedCoverThumbnailUrl,
  storedCoverUrl,
} from "@/lib/cover-store";

/** Each "Xem thêm" reveals a 50-card batch, but paints its first half before the rest. */
const CARDS_PER_PAGE = 50;
const PRIORITY_CARDS_PER_BATCH = 25;

function requestedCardPage(value: string | string[] | undefined, totalCards: number) {
  const parsed = typeof value === "string" ? Number.parseInt(value, 10) : 1;
  const page = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  return Math.min(page, Math.max(1, Math.ceil(totalCards / CARDS_PER_PAGE)));
}

function withCardPage(search: Record<string, string | string[] | undefined>, cardPage: number): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === "string" && key !== "cardPage") params.set(key, value);
  }
  params.set("cardPage", String(cardPage));
  return params.toString();
}

/** Choices for a select-like property, so filters and forms pick rather than type. */
function optionsOf(schema: { type: string; [key: string]: unknown } | undefined): string[] | undefined {
  if (schema?.type === "select" || schema?.type === "status" || schema?.type === "multi_select") {
    return (schema[schema.type] as { options: { name: string }[] }).options.map((option) => option.name);
  }
  return undefined;
}

export async function generateMetadata({ params }: PageProps<"/galleries/[galleryId]">): Promise<Metadata> {
  const { galleryId } = await params;
  const ownerId = await currentOwnerId();
  const gallery = await db.gallery.findFirst({ where: { id: galleryId, ...galleryOf(ownerId) }, select: { name: true } });
  return { title: gallery?.name ?? "Gallery" };
}

export default async function GalleryPage({ params, searchParams }: PageProps<"/galleries/[galleryId]">) {
  const { galleryId } = await params;
  const search = await searchParams;
  const { axis: axisParam, value: valueParam } = search;
  const ownerId = await currentOwnerId();
  // Someone else's gallery is simply not found.
  const gallery = await db.gallery.findFirst({
    where: { id: galleryId, ...galleryOf(ownerId) },
    include: {
      workspace: true,
      propertyConfigs: { orderBy: { sortOrder: "asc" } },
      categoryAxes: { orderBy: { sortOrder: "asc" } },
      views: { orderBy: { sortOrder: "asc" } },
      parentGallery: { select: { id: true, name: true, deletedAt: true } },
      notionCache: { select: { ...SNAPSHOT_META_SELECT, lastDeltaSyncAt: true } },
    },
  });
  if (!gallery) notFound();
  // Trashed: the address still explains itself, but nothing here keeps syncing or writing.
  if (gallery.deletedAt) return <TrashedGalleryState galleryId={galleryId} name={gallery.name} />;
  const parent = gallery.parentGallery && !gallery.parentGallery.deletedAt ? gallery.parentGallery : null;
  const native = gallery.source === "native";

  // Galleries nested together read as one set of tabs: the parent, then siblings in sidebar
  // order around this gallery's own views, then its children. See GalleryViewBar. Started
  // now and awaited at the end, so its round trip overlaps the rest of the page's work; a
  // failure only costs the tabs.
  const groupRowsPending = db.gallery
    .findMany({
      where: {
        workspaceId: gallery.workspaceId,
        deletedAt: null,
        id: { not: galleryId },
        OR: [...(parent ? [{ id: parent.id }, { parentGalleryId: parent.id }] : []), { parentGalleryId: galleryId }],
      },
      select: { id: true, name: true, icon: true, parentGalleryId: true, sortOrder: true },
    })
    .catch((error) => {
      console.error("Linked tabs query failed", error);
      return [];
    });
  const views = await ensureGalleryViews(gallery);
  const problemContext = {
    workspaceId: gallery.workspaceId,
    notionDatabaseId: gallery.notionDatabaseId,
    retryHref: `/galleries/${galleryId}`,
  };

  let snapshot: GalleryNotionSnapshot;
  try {
    snapshot = await getGalleryNotionSnapshot({
      galleryId,
      dataSourceId: gallery.notionDataSourceId,
      accessToken: gallery.workspace.accessToken,
      meta: gallery.notionCache,
    });
  } catch (error) {
    if (!isNotionAccessError(error)) throw error;
    return <NotionProblemState problem={error.problem} title={gallery.name} context={problemContext} />;
  }
  const { dataSourceRes, queryRes } = snapshot;
  const dataSource = isFullDataSource(dataSourceRes) ? dataSourceRes : null;
  const titlePropertyName = dataSource ? getTitlePropertyName(dataSource.properties) : null;
  const allPages = snapshot.pages;

  // Both only write when something changed. What each formula/rollup evaluates to is only
  // visible on a page value, and pages are already here — so it is learnt now rather than
  // with a request in Settings.
  // Bookkeeping: a failure here costs a stale property list, never the page.
  await Promise.all([
    dataSource ? syncPropertyConfigs(galleryId, gallery.propertyConfigs, dataSource) : null,
    syncResolvedTypes(gallery.propertyConfigs, allPages[0]),
  ]).catch((error) => console.error("Property config sync failed", error));

  // Category axes bucket and filter the pages already in hand — no extra Notion request.
  // Relation axes name other tables rather than values inside this one, so they drive the
  // gallery-switching menu instead.
  const axes = gallery.categoryAxes.filter((axis) => axis.sourceType !== "relation");
  const firstAxisParam = typeof axisParam === "string" ? axisParam : undefined;
  const activeAxis = axes.find((axis) => axis.id === firstAxisParam) ?? axes[0];
  const activeValue = typeof valueParam === "string" && valueParam !== "" ? valueParam : null;

  const buckets = activeAxis ? bucketPages(allPages, activeAxis) : [];
  const categoryPages = activeAxis && activeValue ? filterPagesByCategory(allPages, activeAxis, activeValue) : allPages;

  // A property Hallery no longer manages is absent as far as the toolbar is concerned —
  // not shown, not filtered on, and not searched.
  const managed = gallery.propertyConfigs.filter((config) => !config.disabled && !config.isMissing);
  const searchable = new Set(managed.map((config) => config.notionPropertyId));

  const requestedViewId = typeof search.view === "string" ? search.view : null;
  const activeView = views.find((view) => view.id === requestedViewId) ?? views[0];

  // Views persist the structural query. Search intentionally stays in the URL as a one-off
  // lookup, rather than silently changing the saved tab for every reader. The toolbar
  // narrows whatever the category axis left, so the two compose rather than fight.
  const query = { ...parseViewQuery(activeView), search: parseGalleryQuery(search).search };
  const pages = applyGalleryQuery(categoryPages, query, searchable);
  const cardPage = requestedCardPage(search.cardPage, pages.length);
  const visiblePages = pages.slice(0, cardPage * CARDS_PER_PAGE);
  // Existing batches remain mounted; only the newest batch splits into a first paint of
  // 25 cards and a deferred second 25 cards.
  const eagerCardCount = Math.min(
    visiblePages.length,
    Math.max(0, cardPage - 1) * CARDS_PER_PAGE + PRIORITY_CARDS_PER_BATCH,
  );
  const eagerPageIds = new Set(visiblePages.slice(0, eagerCardCount).map((page) => page.id));
  const groups = query.groupBy ? groupPages(pages, query.groupBy) : null;
  const visiblePageIds = new Set(visiblePages.map((page) => page.id));
  const visibleGroups = groups
    ?.map((group) => ({
      ...group,
      total: group.pages.length,
      pages: group.pages.filter((page) => visiblePageIds.has(page.id)),
    }))
    .filter((group) => group.pages.length > 0);

  const galleryConfig = parseGalleryConfig(gallery.displayConfig);
  const viewConfig = parseViewLayoutConfig(activeView.layoutConfig, galleryConfig);
  const cardKindOrientation =
    viewConfig.coverAspect === "portrait" || viewConfig.coverAspect === "square" || viewConfig.coverAspect === "circle"
      ? viewConfig.coverAspect
      : "landscape";
  const cardLayout = resolveCardLayout(parseCardLayout(viewConfig.card), gallery.propertyConfigs, viewConfig.coverAspect);
  const cardsPerRow = resolveCardsPerRow(viewConfig);
  const coverRatio = resolveCoverRatio(viewConfig);
  const cardKind = cardKindOf(cardLayout.arrangement, cardKindOrientation, cardLayout.extended);
  const viewType = parseViewType(viewConfig.viewType);
  const isTable = viewType === "table";
  const tableLayout = isTable
    ? (parseTableLayout(viewConfig.table) ?? createDefaultTableLayout(gallery.propertyConfigs, parseCardLayout(viewConfig.card)))
    : null;
  const tableColumns = tableLayout ? resolveTableColumns(tableLayout, gallery.propertyConfigs) : [];
  // A table's picture has its own shape and size, whatever the cards use.
  const tableThumbBox = tableLayout && tableLayout.cover.placement !== "none" ? thumbBox(tableLayout.cover) : null;
  const coverFrame = tableLayout ? (tableThumbBox?.ratio ?? null) : cardLayout.cover !== "none" ? coverRatio : null;
  const coverRound = tableLayout ? tableLayout.cover.shape === "circle" : isRoundCover(viewConfig.coverAspect);
  const showCover = Boolean(coverFrame);
  const visibleIds = visiblePages.map((page) => page.id);

  // The hover preview of this view, resolved once for every card. Image properties are the
  // gallery's; their pictures are read below only when the preview shows one.
  const imageSets = parseImageSets(galleryConfig.imageSets);
  const imageSetNames = new Map(imageSets.map((set) => [set.id, set.name]));
  const managedPreviewIds = new Map(managed.map((config) => [config.notionPropertyId, config]));
  const previewConfig =
    parsePreviewConfig(viewConfig.preview) ??
    defaultPreviewConfig(
      managed
        .filter((config) => config.notionPropertyType !== "title" && config.notionPropertyType !== "button")
        .map((config) => config.notionPropertyId),
      imageSets,
    );
  const resolvedPreview: ResolvedPreview | null =
    !isTable && previewConfig.enabled && previewHasContent(previewConfig)
      ? {
          title: previewConfig.title,
          cover: previewConfig.cover,
          entries: previewConfig.fields.flatMap((field): PreviewEntry[] => {
            if (isImageSetId(field.id)) {
              const name = imageSetNames.get(field.id);
              return name ? [{ kind: "images", id: field.id, label: name, showLabel: field.showLabel }] : [];
            }
            const config = managedPreviewIds.get(field.id);
            if (!config) return [];
            return [
              {
                kind: "property",
                id: field.id,
                label: parseDisplayConfig(config.displayConfig).nameOverride?.trim() || config.notionPropertyName,
                showLabel: field.showLabel,
                displayConfig: config.displayConfig,
              },
            ];
          }),
        }
      : null;
  const previewImagesPending =
    resolvedPreview?.entries.some((entry) => entry.kind === "images")
      ? itemImagesFor(galleryId, visibleIds).catch((error) => {
          console.error("Preview images query failed", error);
          return new Map<string, Map<string, never[]>>();
        })
      : null;

  // Everything per-card the grid needs, in one round of parallel local reads. The cover
  // manifest covers page/property sources without a request per card; content-image
  // sources stay lazy, looked up only once a card nears the viewport.
  const [cachedCoverPreviews, positionRows, relationGalleries, relationLinks] = await Promise.all([
    showCover ? db.pageImageCache.findMany({ where: { notionPageId: { in: visibleIds } } }) : [],
    showCover ? db.coverPosition.findMany({ where: { galleryId, notionPageId: { in: visibleIds } } }) : [],
    dataSource ? listRelationGalleries(gallery.workspaceId, dataSource.properties) : [],
    buildRelationLinks({ workspaceId: gallery.workspaceId, dataSource, pages: visiblePages, crawl: false }),
  ]);
  const previewImages = previewImagesPending ? await previewImagesPending : null;
  const cachedCoversByPageId = new Map(cachedCoverPreviews.map((cached) => [cached.notionPageId, cached]));
  const positions = new Map(positionRows.map((position) => [position.notionPageId, position]));

  // undefined: a content image nobody has looked for yet.
  // A native record carries its body picture itself; only a Notion page's is looked up.
  const coverSourceOf = (page: PageObjectResponse): string | null | undefined => {
    const cached = cachedCoversByPageId.get(page.id);
    return viewConfig.coverSource === CONTENT_IMAGE && !native
      ? cached?.storedFile
        ? storedCoverUrl(page.id)
        : (cached?.imageUrl ?? undefined)
      : resolveCoverUrl(page, viewConfig.coverSource);
  };

  const coverModelOf = (page: PageObjectResponse): CardCoverModel | null => {
    if (!coverFrame) return null;
    const cached = cachedCoversByPageId.get(page.id);
    const sourceUrl = coverSourceOf(page);
    const sourceKey = cached?.storedFile ? `stored:${cached.storedFile}` : sourceUrl ? coverSourceFingerprint(sourceUrl) : null;
    const variants =
      cached?.thumbnailFile && cached.cardFile && cached.detailFile && sourceKey && cached.thumbnailSource === sourceKey
        ? {
            previewUrl: storedCoverThumbnailUrl(page.id, cached.checkedAt.getTime(), cached.thumbnailFile),
            imageUrl: storedCoverCardUrl(page.id, cached.checkedAt.getTime(), cached.cardFile),
          }
        : null;
    return {
      ratio: coverFrame,
      round: coverRound,
      key: variants ? `v${shortHash(variants.imageUrl)}` : sourceKey ? `s${shortHash(sourceKey)}` : "none",
      hasSource: sourceUrl === undefined && viewConfig.coverSource === CONTENT_IMAGE ? undefined : Boolean(sourceUrl),
      previewUrl: variants?.previewUrl,
      imageUrl: variants?.imageUrl,
      posX: positions.get(page.id)?.posX ?? 50,
      posY: positions.get(page.id)?.posY ?? 50,
    };
  };

  // The quick-entry form: whatever the form layout names, in the order it arranged them,
  // each starting on its configured default.
  const formLayout = parseCardLayout(galleryConfig.formCard);
  const formDefaults = parseFormDefaults(galleryConfig.formDefaults);
  const lastValues = parseFormLastValues(galleryConfig.formLastValues);
  const managedById = new Map(managed.map((config) => [config.notionPropertyId, config]));

  const formFieldIds = formLayout
    ? Object.values(formLayout.regions).flatMap((grid) => grid.boxes.flatMap((box) => box.fields))
    : [];
  // A Category field in the form lists its whole Category table; read only when one is there.
  const formHasCategory = formFieldIds.some((field) => managedById.get(field.id)?.notionPropertyType === "category");
  const categoryOptions = native && formHasCategory && hasCategoryColumns(dataSource) ? await categoryOptionsOf(galleryId) : {};
  const formFields: CreateFormField[] = formFieldIds.flatMap((field) => {
    const isTitle = field.id === TITLE_FIELD_ID;
    const config = managedById.get(field.id);
    if (!isTitle && !config) return [];

    const name = isTitle ? (titlePropertyName ?? "Name") : config!.notionPropertyName;
    const type = isTitle ? "title" : config!.notionPropertyType;
    if (!FORM_FIELD_TYPES.has(type)) return [];
    const label = isTitle ? name : parseDisplayConfig(config!.displayConfig).nameOverride?.trim() || name;

    return [
      {
        propertyId: field.id,
        name,
        label,
        type,
        options: optionsOf(dataSource?.properties[name]),
        optionColors: optionColorsOf(dataSource?.properties[name]),
        category: categoryFieldOf(dataSource?.properties[name] as { type: string } | undefined, categoryOptions[field.id]),
        required: formDefaults[field.id]?.required === true,
        initialValue: resolveDefaultValue(formDefaults[field.id], type, lastValues, field.id),
      },
    ];
  });
  const formColumns = formLayout?.regions.main?.cols === 2 ? 2 : 1;

  // The form only asks for an image when its layout has somewhere to put one.
  const formCoverShape = resolveFormCoverShape(galleryConfig);
  const formCoverTarget = galleryConfig.formCoverTarget ?? PAGE_COVER;
  const formCover =
    formLayout && ARRANGEMENTS[formLayout.arrangement].cover !== "none"
      ? {
          ratio: formCoverShape.ratio.replace(":", " / "),
          round: isRoundCover(formCoverShape.aspect),
          target: formCoverTarget,
          targetLabel: formCoverTarget.startsWith(PROPERTY_PREFIX)
            ? `prop "${formCoverTarget.slice(PROPERTY_PREFIX.length)}"`
            : formCoverTarget === CONTENT_IMAGE
              ? "nội dung page"
              : "ảnh bìa của page",
        }
      : null;

  // Every card carries the current view, so the item it opens knows what to go back to.
  const returnQuery = returnQueryString(search);
  const itemSuffix = returnQuery ? `?${RETURN_PARAM}=${encodeURIComponent(returnQuery)}` : "";

  const toolbarProperties: ToolbarProperty[] = managed.map((config) => ({
    notionPropertyId: config.notionPropertyId,
    name: parseDisplayConfig(config.displayConfig).nameOverride?.trim() || config.notionPropertyName,
    configType: configTypeOf(config.notionPropertyType, config.resolvedType),
    // Categories and colours have no option list of their own: filter by what the rows hold.
    options:
      config.notionPropertyType === "category" || config.notionPropertyType === "color"
        ? distinctValues(allPages, config.notionPropertyId)
        : optionsOf(dataSource?.properties[config.notionPropertyName]),
  }));

  const buttons = buildButtonConfigs(gallery.propertyConfigs);
  const renderCards = (list: PageObjectResponse[]) =>
    list.map((page) => {
      const context: RenderContext = { galleryId, pageId: page.id, surface: "card", relations: relationLinks, buttons };
      const title = getPageTitle(page, titlePropertyName);
      const icon = getPageIcon(page);
      const coverModel = resolvedPreview?.cover ? coverModelOf(page) : null;
      return (
        <GalleryCard
          key={page.id}
          page={page}
          title={title}
          icon={icon}
          preview={
            resolvedPreview && (
              <CardPreviewPanel
                page={page}
                title={title}
                icon={icon}
                coverUrl={resolvedPreview.cover ? (coverModel?.imageUrl ?? coverSourceOf(page) ?? null) : null}
                preview={resolvedPreview}
                images={previewImages?.get(page.id)}
                context={context}
              />
            )
          }
          href={`${itemHref(galleryId, page.id)}${itemSuffix}`}
          layout={cardLayout}
          kind={cardKind}
          cover={coverModelOf(page)}
          galleryId={galleryId}
          viewId={activeView.id}
          context={context}
        />
      );
    });

  // How wide a card is for its picture's shape; the grid fits rows of about that width.
  const cardFactor = cardWidthFactor(
    cardLayout.arrangement,
    cardKindOrientation,
    coverRatio ?? "16:9",
    cardLayout.extended,
  );
  const gridStyle = {
    "--cards-per-row": cardsPerRow,
    "--card-factor": cardFactor,
    "--card-cap": cardRowShare(cardFactor),
  } as React.CSSProperties;
  const renderPrioritizedGrid = (list: PageObjectResponse[]) => {
    const eager = list.filter((page) => eagerPageIds.has(page.id));
    const deferred = list.filter((page) => !eagerPageIds.has(page.id));
    return (
      <div className="gallery-grid" style={gridStyle}>
        {renderCards(eager)}
        {deferred.length > 0 && <DeferredCards>{renderCards(deferred)}</DeferredCards>}
      </div>
    );
  };

  const titleConfig = managed.find((config) => config.notionPropertyType === "title");
  const stickyCount = tableLayout ? stickyColumnCount(tableLayout, tableColumns) : 0;
  const tableCells = tableLayout ? buildTableCells(tableColumns, tableLayout, stickyCount) : [];
  const tableHeader: TableHeaderColumn[] = tableColumns.map((column, index) => {
    const config = column.isTitle ? titleConfig : column.property;
    const name = column.isCover
      ? "Ảnh"
      : (config && parseDisplayConfig(config.displayConfig).nameOverride?.trim()) ||
        (config?.notionPropertyName ?? titlePropertyName ?? "Tên");
    return {
      id: column.id,
      label: column.label || name,
      width: column.width,
      sortId: column.isCover ? null : (config?.notionPropertyId ?? null),
      resizable: !column.isCover,
      align: tableCells[index].align,
      left: tableCells[index].left,
    };
  });
  const tableLook: TableLook = {
    density: tableLayout?.density ?? "normal",
    stripes: tableLayout?.stripes === true,
    rowNumbers: tableLayout?.rowNumbers === true,
    numberSticky: stickyCount > 0,
  };
  const tableThumb: TableThumb | null =
    tableLayout && tableThumbBox
      ? { ...tableThumbBox, round: coverRound, inTitle: tableLayout.cover.placement === "title" }
      : null;
  const renderTable = (list: PageObjectResponse[]) => (
    <TableFrame
      galleryId={galleryId}
      viewId={activeView.id}
      columns={tableHeader}
      query={{ filters: query.filters, sorts: query.sorts, groupBy: query.groupBy }}
      look={tableLook}
    >
      {list.map((page, index) => (
        <GalleryTableRow
          key={page.id}
          page={page}
          title={getPageTitle(page, titlePropertyName)}
          icon={getPageIcon(page)}
          href={`${itemHref(galleryId, page.id)}${itemSuffix}`}
          cells={tableCells}
          cover={coverModelOf(page)}
          thumb={tableThumb}
          rowNumber={tableLook.rowNumbers ? index + 1 : null}
          numberSticky={tableLook.numberSticky}
          galleryId={galleryId}
          viewId={activeView.id}
          context={{ galleryId, pageId: page.id, surface: "card", relations: relationLinks, buttons }}
        />
      ))}
    </TableFrame>
  );
  const renderItems = isTable ? renderTable : renderPrioritizedGrid;

  const narrowed = isQueryActive(query) || Boolean(activeValue);
  const displayLink = (hint: string): SettingsLink => ({
    href: settingsHref(galleryId, "display", activeView.id, returnQuery),
    label: "Hiển thị",
    icon: "eye",
    hint,
  });
  // A native gallery's columns are Hallery's to change, from one more settings screen.
  const structureLinks: SettingsLink[] = native
    ? [
        {
          href: settingsHref(galleryId, "structure", activeView.id, returnQuery),
          label: "Cấu trúc",
          icon: "database",
          hint: "Thêm, đổi tên, xoá cột của database",
        },
      ]
    : [];
  const categoryLink: SettingsLink = {
    href: settingsHref(galleryId, "category", activeView.id, returnQuery),
    label: "Phân loại",
    icon: "tag",
    hint: "Thanh lọc nhanh theo select, tag, checkbox",
  };
  // What the Tuỳ chỉnh menu offers depends on the view's type; both lists travel so the menu
  // can switch them the moment the type is picked, before the server answers.
  const settingsByType: Record<ViewType, SettingsLink[]> = {
    gallery: [
      displayLink("Định dạng từng property, số card mỗi hàng"),
      {
        href: settingsHref(galleryId, "card", activeView.id, returnQuery),
        label: "Bố cục card",
        icon: "layout",
        hint: "Ảnh bìa, khung card, Card Detail và form thêm",
      },
      categoryLink,
      ...structureLinks,
    ],
    table: [
      displayLink("Định dạng giá trị trong từng ô"),
      {
        href: settingsHref(galleryId, "table", activeView.id, returnQuery),
        label: "Cột bảng",
        icon: "table",
        hint: "Chọn cột, thứ tự, độ rộng, ảnh nhỏ, ngắt dòng",
      },
      {
        href: settingsHref(galleryId, "card", activeView.id, returnQuery, { mode: "detail" }),
        label: "Card Detail & form",
        icon: "layout",
        hint: "Bố cục khi mở một dòng, và form thêm item",
      },
      categoryLink,
      ...structureLinks,
    ],
  };

  // What the preview editor offers: every managed property but the title (its own switch)
  // and buttons (nothing to glance at), then the gallery's image properties.
  const previewEditor: PreviewEditorData = {
    config: previewConfig,
    properties: managed
      .filter((config) => config.notionPropertyType !== "title" && config.notionPropertyType !== "button")
      .map((config) => ({
        id: config.notionPropertyId,
        name: parseDisplayConfig(config.displayConfig).nameOverride?.trim() || config.notionPropertyName,
        type: configTypeOf(config.notionPropertyType, config.resolvedType),
      })),
    imageSets,
  };

  /** The current Gallery address minus some state — for "clear this" links in empty states. */
  const hrefWithout = (...keys: string[]) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(search)) {
      if (typeof value === "string" && value !== "" && key !== "cardPage" && !keys.includes(key)) params.set(key, value);
    }
    const qs = params.toString();
    return `/galleries/${galleryId}${qs ? `?${qs}` : ""}`;
  };
  const groupRows = await groupRowsPending;
  const bySidebarOrder = (a: { sortOrder: number; name: string }, b: { sortOrder: number; name: string }) =>
    a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "vi");
  const siblings = parent ? groupRows.filter((row) => row.parentGalleryId === parent.id).sort(bySidebarOrder) : [];
  const parentTab = groupRows.filter((row) => row.id === parent?.id);
  const linkedBefore = [...parentTab, ...siblings.filter((row) => bySidebarOrder(row, gallery) < 0)];
  const linkedAfter = [
    ...siblings.filter((row) => bySidebarOrder(row, gallery) >= 0),
    ...groupRows.filter((row) => row.parentGalleryId === galleryId).sort(bySidebarOrder),
  ];
  const linkedTab = (row: { id: string; name: string; icon: string | null }) => ({ id: row.id, name: row.name, icon: row.icon });
  const syncedAt = gallery.notionCache ? (gallery.notionCache.lastDeltaSyncAt ?? gallery.notionCache.updatedAt) : null;

  return (
    <div className="gallery-area w-full flex-1 animate-page-in px-5 py-6 sm:px-8 sm:py-8">
      {snapshot.syncProblem && <NotionProblemBanner problem={snapshot.syncProblem} context={problemContext} />}

      <GalleryHeader
        galleryId={galleryId}
        name={gallery.name}
        notionUrl={native ? null : notionPageUrl(gallery.notionDatabaseId)}
        native={native}
        viewId={activeView.id}
        viewType={viewType}
        settingsByType={settingsByType}
        preview={previewEditor}
        crumbs={
          <nav aria-label="Vị trí" className="flex min-w-0 items-center gap-1 text-[13px] text-muted">
            <Link href="/" className="rounded-md hover:text-ink">
              Trang chủ
            </Link>
            {parent && (
              <>
                <Icon name="chevron-right" className="size-3.5 shrink-0 text-faint" />
                <Link href={`/galleries/${parent.id}`} className="truncate rounded-md hover:text-ink">
                  {parent.name}
                </Link>
              </>
            )}
            <Icon name="chevron-right" className="size-3.5 shrink-0 text-faint" />
            <span className="truncate text-ink-soft">{gallery.workspace.name}</span>
          </nav>
        }
        meta={
          <>
            <span className="tabular-nums">
              <b className="font-semibold text-ink-soft">{pages.length.toLocaleString("vi-VN")}</b> item
              {narrowed && pages.length !== allPages.length && ` / ${allPages.length.toLocaleString("vi-VN")}`}
            </span>
            <span aria-hidden className="px-1 text-faint">
              ·
            </span>
            {native ? (
              <>
                {/* Nothing to sync with: every save lands in Hallery's own tables directly. */}
                <span
                  className="inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-xs text-muted"
                  title="Dữ liệu nằm trong database của Hallery"
                >
                  <Icon name="database" className="size-3.5" />
                  Lưu trên Hallery
                </span>
                {galleryConfig.categoryTable && (
                  <span
                    className="inline-flex h-6 items-center gap-1.5 rounded-full bg-brand-soft px-2.5 text-xs font-medium text-brand-ink"
                    title="Các bảng khác chọn từ bảng này qua cột Category"
                  >
                    <Icon name="tag" className="size-3.5" />
                    Bảng Category
                  </span>
                )}
              </>
            ) : (
              <>
                <SourceTag source="notion" />
                <GallerySyncHeartbeat
                  galleryId={galleryId}
                  syncedAt={syncedAt ? syncedAt.getTime() : null}
                  renderedAt={requestTime()}
                />
              </>
            )}
          </>
        }
        actions={
          <>
            <RelationGalleryMenu galleryId={galleryId} entries={relationGalleries} />
            <CreateItemPopup galleryId={galleryId} fields={formFields} columns={formColumns} cover={formCover} native={native} />
          </>
        }
      />

      {/* Sticky on wider screens so search and filters stay in reach down a long grid; on a
          phone it would eat a fifth of the screen. It slides away while the reader scrolls
          down and returns on the first scroll up (AutoHideBar). */}
      <AutoHideBar className="relative z-20 -mx-5 mb-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-y border-line bg-surface/85 px-5 py-2.5 backdrop-blur-md sm:-mx-8 sm:px-8 md:sticky md:top-0">
        <GalleryViewBar
          workspaceId={gallery.workspaceId}
          galleryId={galleryId}
          galleryName={gallery.name}
          views={views.map((view) => ({ id: view.id, name: view.name, type: viewTypeOf(view) }))}
          activeViewId={activeView.id}
          linkedBefore={linkedBefore.map(linkedTab)}
          linkedAfter={linkedAfter.map(linkedTab)}
          notion={hasNotion(gallery.workspace)}
        />
        <GalleryToolbar
          galleryId={galleryId}
          viewId={activeView.id}
          properties={toolbarProperties}
          query={query}
          matchCount={pages.length}
          totalCount={categoryPages.length}
          pickTargets={pages.map((page) => page.id)}
          randomPickEnabled={galleryConfig.randomPick !== false}
        />
      </AutoHideBar>

      {activeAxis && buckets.length > 0 && (
        <CategoryBar
          galleryId={galleryId}
          axes={axes}
          activeAxis={activeAxis}
          buckets={buckets}
          activeValue={activeValue}
          partialCounts={queryRes.has_more}
          preserved={Object.fromEntries(
            ["view", "q"].flatMap((key) => (typeof search[key] === "string" && search[key] ? [[key, search[key]]] : [])),
          )}
        />
      )}

      {pages.length === 0 ? (
        <div className="empty-state flex flex-col items-center gap-4">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-surface text-faint ring-1 ring-line">
            <Icon name={allPages.length === 0 ? "image" : "search"} className="size-5" />
          </span>
          {allPages.length === 0 ? (
            <p>Database này chưa có item nào — bấm “Thêm item” ở góc trên để tạo item đầu tiên.</p>
          ) : query.search ? (
            <>
              <p>
                Không có item nào khớp “<b className="text-ink-soft">{query.search}</b>”
                {activeValue ? " trong phân loại này" : ""}.
              </p>
              <Link href={hrefWithout("q", "value")} scroll={false} className="btn btn-secondary btn-sm">
                Xoá tìm kiếm{activeValue ? " và phân loại" : ""}
              </Link>
            </>
          ) : activeValue && categoryPages.length === 0 ? (
            <>
              <p>Không có item nào trong phân loại này.</p>
              <Link href={hrefWithout("value")} scroll={false} className="btn btn-secondary btn-sm">
                Xem tất cả
              </Link>
            </>
          ) : (
            <p>Bộ lọc của view “{activeView.name}” không khớp item nào — chỉnh hoặc xoá điều kiện trong nút Lọc ở trên.</p>
          )}
        </div>
      ) : visibleGroups ? (
        <div className="flex flex-col gap-10">
          {visibleGroups.map((group) => (
            <section key={group.key}>
              <h2 className="mb-4 flex items-baseline gap-2">
                <span className="display text-lg text-ink">{group.label}</span>
                <span className="rounded-full bg-subtle px-2 py-0.5 text-xs text-muted tabular-nums">
                  {group.pages.length === group.total ? group.total : `${group.pages.length} / ${group.total}`}
                </span>
              </h2>
              {renderItems(group.pages)}
            </section>
          ))}
        </div>
      ) : (
        renderItems(visiblePages)
      )}

      {visiblePages.length < pages.length && (
        <LoadMore
          href={`/galleries/${galleryId}?${withCardPage(search, cardPage + 1)}`}
          remaining={Math.min(CARDS_PER_PAGE, pages.length - visiblePages.length)}
        />
      )}
    </div>
  );
}
