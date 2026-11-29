import { expect } from "vitest";
import type { OrgExportDto } from "@kessel/shared";
import type { TestApp } from "../test-helpers/time-fixtures";

// Aides des specs de suppression d'organisation (plan 04-19) : Postgres réel, stockage objet en mémoire.
// Nom volontairement hors `.spec.ts` : fichier d'aide, pas une suite.

export const DELETION = "/api/orgs/me/deletion";
const EXPORTS = "/api/orgs/me/exports";
const POLL_INTERVAL_MS = 100;
const POLL_TIMEOUT_MS = 30_000;

export interface DeletionBody {
  password?: unknown;
  orgName?: unknown;
  keepInvoices?: unknown;
}

export function postDeletion(app: TestApp, cookie: string, body: unknown): Promise<Response> {
  return fetch(`${app.baseUrl}${DELETION}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function codeOf(res: Response): Promise<string | undefined> {
  return ((await res.json()) as { code?: string }).code;
}

export async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM "member" WHERE "userId" = ${userId} ORDER BY "createdAt" LIMIT 1`;
  return rows[0].organizationId;
}

export async function orgNameOf(app: TestApp, orgId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ name: string }[]>`SELECT "name" FROM "organization" WHERE "id" = ${orgId}`;
  return rows[0].name;
}

async function poll(what: string, isDone: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await isDone())) {
    if (Date.now() > deadline) throw new Error(`${what} : délai dépassé`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/** Export RGPD demandé, terminé et téléchargé en entier (preuve exigée par la suppression, D-16). */
export async function downloadFreshExport(app: TestApp, cookie: string): Promise<string> {
  const created = await fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST", headers: { cookie } });
  expect(created.status).toBe(202);
  const { id } = (await created.json()) as OrgExportDto;
  await poll("export terminé", async () => {
    const row = await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id } });
    expect(row.status).not.toBe("FAILED");
    return row.status === "DONE";
  });
  const download = await fetch(`${app.baseUrl}${EXPORTS}/${id}/download`, { headers: { cookie } });
  expect(download.status).toBe(200);
  await download.arrayBuffer();
  await poll("downloadedAt", async () => {
    return (await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id } })).downloadedAt !== null;
  });
  return id;
}

export interface DepositFixture {
  contactId: string;
  invoiceAId: string;
  invoiceBId: string;
  proposalId: string;
  signedPdfKey: string;
  portalKey: string;
}

/**
 * Org riche : contact, affaire, proposition signée, projet, facture d'acompte A (liée au paiement), facture finale
 * B qui reprend l'acompte par les DEUX liens (depositInvoiceId et depositPaymentId), lignes insérées dans l'ordre
 * inverse de la dépendance, fichier de portail. Les clés d'objet sont posées dans le stub de stockage.
 */
export async function seedRichOrg(app: TestApp, orgId: string, storeObject: (key: string) => void): Promise<DepositFixture> {
  const prisma = app.basePrisma;
  const contact = await prisma.contact.create({ data: { orgId, name: "Client", email: `client-${orgId}@example.com` } });
  const deal = await prisma.deal.create({ data: { orgId, contactId: contact.id, title: "Affaire" } });
  const proposal = await prisma.proposal.create({ data: { orgId, dealId: deal.id, title: "Proposition", bodyJson: {} } });
  const signedPdfKey = `proposals/${proposal.id}/signed.pdf`;
  await prisma.signature.create({
    data: { proposalId: proposal.id, signerName: "Bob", signerEmail: "bob@client.test", documentHash: "h", signedPdfKey },
  });
  const project = await prisma.project.create({
    data: { orgId, dealId: deal.id, proposalId: proposal.id, title: "Projet", budgetSnapshot: {} },
  });
  const payment = await prisma.payment.create({
    data: { orgId, projectId: project.id, stripePaymentIntentId: `pi_${orgId}`, amountCents: 1000, status: "PAID" },
  });
  const invoiceA = await prisma.invoice.create({
    data: { orgId, projectId: project.id, status: "ISSUED", invoiceNumber: `A-${orgId.slice(0, 8)}`, depositPaymentId: payment.id },
  });
  const invoiceB = await prisma.invoice.create({ data: { orgId, projectId: project.id } });
  await prisma.invoiceLine.create({
    data: { invoiceId: invoiceB.id, description: "Reprise paiement", quantity: 1, unitPrice: -10, position: 1, depositPaymentId: payment.id },
  });
  await prisma.invoiceLine.create({
    data: { invoiceId: invoiceB.id, description: "Reprise acompte", quantity: 1, unitPrice: -10, position: 0, depositInvoiceId: invoiceA.id, vatRate: "0.10" },
  });
  const portalKey = `portal/${orgId}/${contact.id}/file-doc.pdf`;
  await prisma.portalFile.create({
    data: { orgId, contactId: contact.id, filename: "doc.pdf", objectKey: portalKey, contentType: "application/pdf", sizeBytes: 3 },
  });
  for (const key of [signedPdfKey, portalKey, `invoices/${orgId}/${invoiceA.id}/invoice.pdf`, `invoices/${orgId}/${invoiceA.id}/facturx.pdf`]) {
    storeObject(key);
  }
  return { contactId: contact.id, invoiceAId: invoiceA.id, invoiceBId: invoiceB.id, proposalId: proposal.id, signedPdfKey, portalKey };
}

export interface OrgRowCounts {
  organization: number;
  member: number;
  contact: number;
  orgExport: number;
  usageCounter: number;
  invoice: number;
  invoiceLine: number;
  payment: number;
  user: number;
  account: number;
  session: number;
  legalAcceptance: number;
}

const count = (rows: { n: number }[]): number => rows[0].n;

/** Lignes restantes de l'org et du compte `userId` : tout vaut 0 après une suppression réussie. */
export async function rowCounts(app: TestApp, orgId: string, userId: string): Promise<OrgRowCounts> {
  const db = app.basePrisma;
  return {
    organization: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "organization" WHERE "id" = ${orgId}`),
    member: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "member" WHERE "organizationId" = ${orgId}`),
    contact: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "Contact" WHERE "orgId" = ${orgId}`),
    orgExport: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "OrgExport" WHERE "orgId" = ${orgId}`),
    usageCounter: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "UsageCounter" WHERE "orgId" = ${orgId}`),
    invoice: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "Invoice" WHERE "orgId" = ${orgId}`),
    invoiceLine: count(
      await db.$queryRaw`SELECT count(*)::int AS n FROM "InvoiceLine" l JOIN "Invoice" i ON i."id" = l."invoiceId" WHERE i."orgId" = ${orgId}`,
    ),
    payment: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "Payment" WHERE "orgId" = ${orgId}`),
    user: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "user" WHERE "id" = ${userId}`),
    account: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "account" WHERE "userId" = ${userId}`),
    session: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "session" WHERE "userId" = ${userId}`),
    legalAcceptance: count(await db.$queryRaw`SELECT count(*)::int AS n FROM "LegalAcceptance" WHERE "userId" = ${userId}`),
  };
}

export const NO_ROWS: OrgRowCounts = {
  organization: 0,
  member: 0,
  contact: 0,
  orgExport: 0,
  usageCounter: 0,
  invoice: 0,
  invoiceLine: 0,
  payment: 0,
  user: 0,
  account: 0,
  session: 0,
  legalAcceptance: 0,
};
