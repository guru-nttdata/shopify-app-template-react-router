CREATE TABLE "B2BReportingSnapshot" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "refreshedAt" DATETIME NOT NULL,
    "locationsJson" TEXT NOT NULL,
    "warningsJson" TEXT NOT NULL DEFAULT '[]',
    "isPartial" BOOLEAN NOT NULL DEFAULT false
);
