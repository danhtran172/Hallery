-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "notionBotId" TEXT,
    "accessToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Gallery" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "notionDatabaseId" TEXT NOT NULL,
    "notionDataSourceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "icon" TEXT,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "displayConfig" TEXT NOT NULL DEFAULT '{}',
    "autoAdded" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "parentGalleryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Gallery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GalleryView" (
    "id" TEXT NOT NULL,
    "galleryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "filterConfig" TEXT NOT NULL DEFAULT '[]',
    "sortConfig" TEXT NOT NULL DEFAULT '[]',
    "groupBy" TEXT,
    "layoutConfig" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GalleryView_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GalleryNotionCache" (
    "galleryId" TEXT NOT NULL,
    "dataSourceJson" TEXT NOT NULL,
    "queryJson" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "freshUntil" TIMESTAMP(3),
    "staleUntil" TIMESTAMP(3),
    "lastDeltaSyncAt" TIMESTAMP(3),
    "lastFullReconcileAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GalleryNotionCache_pkey" PRIMARY KEY ("galleryId")
);

-- CreateTable
CREATE TABLE "PageImageCache" (
    "notionPageId" TEXT NOT NULL,
    "imageUrl" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "storedFile" TEXT,
    "thumbnailFile" TEXT,
    "cardFile" TEXT,
    "detailFile" TEXT,
    "thumbnailSource" TEXT,
    "checkedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PageImageCache_pkey" PRIMARY KEY ("notionPageId")
);

-- CreateTable
CREATE TABLE "CoverPosition" (
    "id" TEXT NOT NULL,
    "galleryId" TEXT NOT NULL,
    "notionPageId" TEXT NOT NULL,
    "posX" DOUBLE PRECISION NOT NULL DEFAULT 50,
    "posY" DOUBLE PRECISION NOT NULL DEFAULT 50,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoverPosition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategoryAxis" (
    "id" TEXT NOT NULL,
    "galleryId" TEXT NOT NULL,
    "notionPropertyId" TEXT NOT NULL,
    "notionPropertyName" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "displayLabel" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CategoryAxis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyConfig" (
    "id" TEXT NOT NULL,
    "galleryId" TEXT NOT NULL,
    "notionPropertyId" TEXT NOT NULL,
    "notionPropertyName" TEXT NOT NULL,
    "notionPropertyType" TEXT NOT NULL,
    "resolvedType" TEXT,
    "displayConfig" TEXT NOT NULL DEFAULT '{}',
    "detailDisplayConfig" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "isMissing" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PropertyConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Gallery_parentGalleryId_idx" ON "Gallery"("parentGalleryId");

-- CreateIndex
CREATE UNIQUE INDEX "Gallery_workspaceId_notionDataSourceId_key" ON "Gallery"("workspaceId", "notionDataSourceId");

-- CreateIndex
CREATE INDEX "GalleryView_galleryId_sortOrder_idx" ON "GalleryView"("galleryId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "CoverPosition_galleryId_notionPageId_key" ON "CoverPosition"("galleryId", "notionPageId");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryAxis_galleryId_notionPropertyId_key" ON "CategoryAxis"("galleryId", "notionPropertyId");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyConfig_galleryId_notionPropertyId_key" ON "PropertyConfig"("galleryId", "notionPropertyId");

-- AddForeignKey
ALTER TABLE "Gallery" ADD CONSTRAINT "Gallery_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gallery" ADD CONSTRAINT "Gallery_parentGalleryId_fkey" FOREIGN KEY ("parentGalleryId") REFERENCES "Gallery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GalleryView" ADD CONSTRAINT "GalleryView_galleryId_fkey" FOREIGN KEY ("galleryId") REFERENCES "Gallery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GalleryNotionCache" ADD CONSTRAINT "GalleryNotionCache_galleryId_fkey" FOREIGN KEY ("galleryId") REFERENCES "Gallery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryAxis" ADD CONSTRAINT "CategoryAxis_galleryId_fkey" FOREIGN KEY ("galleryId") REFERENCES "Gallery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyConfig" ADD CONSTRAINT "PropertyConfig_galleryId_fkey" FOREIGN KEY ("galleryId") REFERENCES "Gallery"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Lock the Data API out.
-- Supabase publishes every table in "public" through its REST/GraphQL Data API to the
-- `anon` and `authenticated` roles. Hallery never uses that API — it talks to Postgres as
-- the owner through Prisma, which RLS does not restrict — so RLS with no policies leaves
-- those roles nothing, Workspace.accessToken (the Notion token) included.
-- Every future migration that creates a table must repeat this for it.
ALTER TABLE "Workspace" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Gallery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "GalleryView" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "GalleryNotionCache" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PageImageCache" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CoverPosition" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CategoryAxis" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PropertyConfig" ENABLE ROW LEVEL SECURITY;
-- Prisma creates its own bookkeeping table before running this file.
ALTER TABLE "_prisma_migrations" ENABLE ROW LEVEL SECURITY;
