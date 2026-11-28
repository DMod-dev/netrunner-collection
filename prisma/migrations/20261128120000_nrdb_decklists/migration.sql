-- CreateTable
CREATE TABLE "NrdbDecklist" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "identityCardId" TEXT NOT NULL,
    "sideId" TEXT NOT NULL,
    "factionId" TEXT NOT NULL,
    "cardSlots" TEXT NOT NULL,
    "numCards" INTEGER NOT NULL,
    "influenceSpent" INTEGER,
    "followsBasicRules" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "NrdbDecklist_createdAt_idx" ON "NrdbDecklist"("createdAt");
