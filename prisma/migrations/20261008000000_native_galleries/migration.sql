-- Native galleries: data kept in Hallery's own tables instead of a Notion database.
-- Additive only — every existing gallery stays "notion" and nothing about it changes.
ALTER TABLE "Gallery" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'notion', ADD COLUMN "convertedAt" TIMESTAMP(3);

CREATE TABLE "NativeProperty" (
    "galleryId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "NativeProperty_pkey" PRIMARY KEY ("galleryId","id")
);

CREATE TABLE "NativeItem" (
    "galleryId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "properties" JSONB NOT NULL DEFAULT '{}',
    "icon" JSONB,
    "cover" JSONB,
    "contentImage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "NativeItem_pkey" PRIMARY KEY ("galleryId","id")
);

CREATE UNIQUE INDEX "NativeProperty_galleryId_name_key" ON "NativeProperty"("galleryId", "name");
CREATE INDEX "NativeItem_galleryId_updatedAt_idx" ON "NativeItem"("galleryId", "updatedAt");

ALTER TABLE "NativeProperty" ADD CONSTRAINT "NativeProperty_galleryId_fkey" FOREIGN KEY ("galleryId") REFERENCES "Gallery"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NativeItem" ADD CONSTRAINT "NativeItem_galleryId_fkey" FOREIGN KEY ("galleryId") REFERENCES "Gallery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Supabase's Data API would otherwise expose these; Hallery only reaches them through Prisma.
ALTER TABLE "NativeProperty" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NativeItem" ENABLE ROW LEVEL SECURITY;
