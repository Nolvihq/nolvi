-- v1.3 Phase 5, MCP-01..04 / AIP-02 : connexions d'assistants, interrupteur MCP, marqueur à vérifier
-- Aucune reprise de données : les orgs existantes reçoivent mcpEnabled = true par le défaut (D-05), les clés API existantes restent sans utilisateur (lecture seule sur MCP).
-- Aucune clé étrangère vers "user" : la table n'existe pas encore sur une installation neuve.

-- CreateEnum
CREATE TYPE "McpToolOutcome" AS ENUM ('OK', 'REFUSED_SCOPE', 'REFUSED_ROLE', 'VALIDATION_ERROR', 'NOT_FOUND', 'ERROR');

-- AlterTable
ALTER TABLE "ApiKey" ADD COLUMN     "userId" TEXT;

-- AlterTable
ALTER TABLE "QuoteLine" ADD COLUMN     "needsReview" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "organization" ADD COLUMN     "mcpEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "McpConnection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "readOnly" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "McpConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpAudit" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT,
    "connectionId" TEXT,
    "apiKeyId" TEXT,
    "tool" TEXT NOT NULL,
    "outcome" "McpToolOutcome" NOT NULL,
    "targetId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpConnection_userId_idx" ON "McpConnection"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "McpConnection_orgId_userId_clientId_key" ON "McpConnection"("orgId", "userId", "clientId");

-- CreateIndex
CREATE INDEX "McpAudit_orgId_createdAt_idx" ON "McpAudit"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "ApiKey_userId_idx" ON "ApiKey"("userId");

-- AddForeignKey
ALTER TABLE "McpConnection" ADD CONSTRAINT "McpConnection_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpAudit" ADD CONSTRAINT "McpAudit_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
