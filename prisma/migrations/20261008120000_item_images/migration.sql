-- Hallery-only image properties: up to six pictures per item, shown by the hover preview.
-- Additive only.
CREATE TABLE "ItemImage" (
    "id" TEXT NOT NULL,
    "galleryId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "thumbKey" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ItemImage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ItemImage_galleryId_pageId_idx" ON "ItemImage"("galleryId", "pageId");

ALTER TABLE "ItemImage" ADD CONSTRAINT "ItemImage_galleryId_fkey" FOREIGN KEY ("galleryId") REFERENCES "Gallery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Supabase's Data API would otherwise expose it; Hallery only reaches it through Prisma.
ALTER TABLE "ItemImage" ENABLE ROW LEVEL SECURITY;
