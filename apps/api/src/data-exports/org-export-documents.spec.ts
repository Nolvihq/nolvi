import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e documents de l'export RGPD (RGPD-01, D-19) : factures, avoirs, Factur-X (puis propositions et portail).
// Postgres réel, Chromium réel, stockage objet en mémoire (StorageStub). Un seul boot.

const BOOT_TIMEOUT_MS = 180_000;
const EXPORTS = "/api/orgs/me/exports";
const POLL_INTERVAL_MS = 200;
const POLL_TIMEOUT_MS = 60_000;
const PDF_MAGIC = "%PDF";
const FACTURX_MARKER = "%PDF-facturx-marker";

interface ManifestMissing {
  kind: string;
  id: string;
  reason: string;
}
interface Manifest {
  files: string[];
  missing: ManifestMissing[];
}
type Archive = Record<string, Uint8Array>;

describe("e2e documents de l'export RGPD (RGPD-01 — real PG + Chromium)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let otherOwner: SignedUp;
  let orgId: string;
  let otherOrgId: string;
  // Doublure mémoire du stockage (test-app.ts) : `store` expose les objets.
  let storage: { store: Map<string, Buffer>; putFacturxPdf: (o: string, i: string, b: Buffer) => Promise<string> };

  let invoiceA: { id: string; number: string };
  let invoiceB: { id: string; number: string };
  let creditNote: { id: string; number: string };
  let draftId: string;
  let otherInvoice: { id: string; number: string };

  const orgIdOf = async (userId: string): Promise<string> => {
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${userId} LIMIT 1`;
    return rows[0].organizationId;
  };

  const waitForDone = async (cookie: string, exportId: string): Promise<OrgExportDto> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const res = await fetch(`${app.baseUrl}${EXPORTS}`, { headers: { cookie } });
      const list = (await res.json()) as OrgExportListDto;
      const found = list.rgpd.find((item) => item.id === exportId);
      if (found && (found.status === "DONE" || found.status === "FAILED")) return found;
      if (Date.now() > deadline) throw new Error(`export ${exportId} non terminé en ${POLL_TIMEOUT_MS} ms`);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };

  const requestArchive = async (cookie: string): Promise<Archive> => {
    const res = await fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST", headers: { cookie } });
    expect(res.status).toBe(202);
    const created = (await res.json()) as OrgExportDto;
    expect((await waitForDone(cookie, created.id)).status).toBe("DONE");
    const download = await fetch(`${app.baseUrl}${EXPORTS}/${created.id}/download`, { headers: { cookie } });
    expect(download.status).toBe(200);
    return unzipSync(new Uint8Array(await download.arrayBuffer()));
  };

  const manifestOf = (files: Archive): Manifest => JSON.parse(strFromU8(files["manifest.json"])) as Manifest;
  const startsWithPdf = (bytes: Uint8Array): boolean => Buffer.from(bytes.subarray(0, 4)).toString("latin1") === PDF_MAGIC;
  const namesIn = (files: Archive, folder: string): string[] =>
    Object.keys(files).filter((name) => name.startsWith(`${folder}/`));

  const createDraft = async (cookie: string, clientOrgId: string): Promise<string> => {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        clientOrgId,
        dueDate: "2035-01-01T00:00:00.000Z",
        freeLines: [
          { sourceType: "FREE", description: "Prestation", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
        ],
      }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const issueInvoice = async (cookie: string, clientOrgId: string): Promise<{ id: string; number: string }> => {
    const id = await createDraft(cookie, clientOrgId);
    const res = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers: { cookie } });
    expect(res.status).toBe(201);
    return { id, number: ((await res.json()) as { invoiceNumber: string }).invoiceNumber };
  };
  const setFacturxStatus = (id: string, status: "DONE" | "FAILED" | "PENDING"): Promise<number> =>
    app.basePrisma.$executeRaw`UPDATE "Invoice" SET "facturxStatus" = ${status}::"FacturxStatus" WHERE "id" = ${id}`;

  beforeAll(async () => {
    app = await bootTestApp();
    // Import dynamique : @kessel/db lit DATABASE_URL à l'import, posée par bootTestApp.
    const { StorageService } = await import("@kessel/proposals");
    storage = app._nestApp.get(StorageService);
    owner = await signup(app, "doc-owner");
    otherOwner = await signup(app, "doc-other");
    orgId = await orgIdOf(owner.userId);
    otherOrgId = await orgIdOf(otherOwner.userId);

    await seedIssuableIdentity(app, orgId);
    const clientId = await createIssuableClient(app, orgId);
    await seedIssuableIdentity(app, otherOrgId);
    const otherClientId = await createIssuableClient(app, otherOrgId);

    invoiceA = await issueInvoice(owner.cookie, clientId);
    invoiceB = await issueInvoice(owner.cookie, clientId);
    draftId = await createDraft(owner.cookie, clientId);
    otherInvoice = await issueInvoice(otherOwner.cookie, otherClientId);

    const creditRes = await fetch(`${app.baseUrl}/api/invoices/${invoiceA.id}/credit-note`, {
      method: "POST",
      headers: { cookie: owner.cookie },
    });
    expect(creditRes.status).toBe(201);
    const credit = (await creditRes.json()) as { id: string; invoiceNumber: string };
    creditNote = { id: credit.id, number: credit.invoiceNumber };

    // A : Factur-X prêt, objet déposé. B : Factur-X annoncé prêt mais objet absent, et PDF retiré du stockage
    // (repli par rendu à la demande). La base n'est plus modifiable par l'API ; l'état est posé en SQL.
    await setFacturxStatus(invoiceA.id, "DONE");
    await storage.putFacturxPdf(orgId, invoiceA.id, Buffer.from(`${FACTURX_MARKER}-A`));
    await setFacturxStatus(invoiceB.id, "DONE");
    storage.store.delete(`invoices/${orgId}/${invoiceB.id}/invoice.pdf`);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  describe("factures, avoirs et Factur-X", () => {
    let files: Archive;

    beforeAll(async () => {
      files = await requestArchive(owner.cookie);
    }, BOOT_TIMEOUT_MS);

    it("contient le PDF de chaque facture émise sous factures/{numéro}.pdf", () => {
      expect(startsWithPdf(files[`factures/${invoiceA.number}.pdf`])).toBe(true);
    });

    it("rend à la demande le PDF d'une facture dont l'objet manque du stockage", () => {
      expect(startsWithPdf(files[`factures/${invoiceB.number}.pdf`])).toBe(true);
    });

    it("contient l'avoir sous avoirs/{numéro}.pdf, hors du dossier des factures", () => {
      expect(startsWithPdf(files[`avoirs/${creditNote.number}.pdf`])).toBe(true);
      expect(namesIn(files, "factures").sort()).toEqual([
        `factures/${invoiceA.number}.pdf`,
        `factures/${invoiceB.number}.pdf`,
      ]);
    });

    it("contient le Factur-X quand facturxStatus vaut DONE et que l'objet existe", () => {
      expect(strFromU8(files[`factur-x/${invoiceA.number}.pdf`])).toBe(`${FACTURX_MARKER}-A`);
    });

    it("liste dans missing un Factur-X annoncé prêt mais absent, sans faire échouer l'export", () => {
      expect(files[`factur-x/${invoiceB.number}.pdf`]).toBeUndefined();
      expect(manifestOf(files).missing).toEqual([
        expect.objectContaining({ kind: "facturx", id: invoiceB.id, reason: expect.any(String) }),
      ]);
    });

    it("ne contient ni brouillon ni document d'une autre org", () => {
      const everything = Object.keys(files).join("\n");
      expect(everything).not.toContain(draftId);
      // Les numéros sont séquentiels par org : l'autre org a aussi un FA-…-0001. Ce qui la distingue, c'est son id.
      expect(JSON.stringify(manifestOf(files))).not.toContain(otherInvoice.id);
      expect(namesIn(files, "factures")).toHaveLength(2);
      const manifest = manifestOf(files);
      expect(manifest.files).toEqual(expect.arrayContaining([`factures/${invoiceA.number}.pdf`, "manifest.json"]));
    });

    it("ne dépose aucun nom de dossier ou de fichier hors des dossiers attendus", () => {
      for (const name of Object.keys(files)) {
        expect(name).not.toContain("..");
        expect(name).not.toMatch(/^\//);
      }
    });
  });
});
