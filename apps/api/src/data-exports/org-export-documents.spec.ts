import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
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
const SIGNED_MARKER = "%PDF-signed-marker";
const OTHER_SIGNED_MARKER = "%PDF-other-org-signed-marker";
const PORTAL_MARKER = "contenu-portail-marker";
const OTHER_PORTAL_MARKER = "contenu-portail-autre-org";
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };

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
  let storage: {
    store: Map<string, Buffer>;
    putFacturxPdf: (orgId: string, invoiceId: string, pdf: Buffer) => Promise<string>;
    putSignedPdf: (proposalId: string, pdf: Buffer) => Promise<string>;
    putPortalFile: (
      orgId: string,
      contactId: string,
      fileId: string,
      filename: string,
      data: Buffer,
      contentType: string,
    ) => Promise<string>;
  };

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

  describe("propositions et fichiers du portail", () => {
    let files: Archive;
    let usageBefore: number;
    let previousQuota: string | undefined;
    let signedTitle: string;
    let signedMissingId: string;
    let tamperedId: string;
    let portalContactName: string;

    const createProposal = async (
      targetOrgId: string,
      dealId: string,
      title: string,
      status: "SENT" | "SIGNED",
    ): Promise<string> => {
      const proposal = await app.basePrisma.proposal.create({
        data: { orgId: targetOrgId, dealId, title, bodyJson: DOC, status },
      });
      return proposal.id;
    };
    const sign = (proposalId: string, signedPdfKey: string): Promise<unknown> =>
      app.basePrisma.signature.create({
        data: {
          proposalId,
          signerName: "Signataire",
          signerEmail: "signataire@example.com",
          documentHash: "0".repeat(64),
          signedPdfKey,
        },
      });
    const seedContactAndDeal = async (
      targetOrgId: string,
      name: string,
    ): Promise<{ contactId: string; dealId: string }> => {
      const contact = await app.basePrisma.contact.create({
        data: { orgId: targetOrgId, name, email: `${Date.now()}-${Math.random().toString(36).slice(2)}@example.com` },
      });
      const deal = await app.basePrisma.deal.create({
        data: { orgId: targetOrgId, contactId: contact.id, title: "Deal" },
      });
      return { contactId: contact.id, dealId: deal.id };
    };
    const addPortalFile = async (
      targetOrgId: string,
      contactId: string,
      filename: string,
      content: string,
    ): Promise<void> => {
      const fileId = randomUUID();
      const objectKey = await storage.putPortalFile(
        targetOrgId,
        contactId,
        fileId,
        filename,
        Buffer.from(content),
        "application/pdf",
      );
      await app.basePrisma.portalFile.create({
        data: {
          id: fileId,
          orgId: targetOrgId,
          contactId,
          filename,
          objectKey,
          contentType: "application/pdf",
          sizeBytes: content.length,
        },
      });
    };
    const usageCount = async (): Promise<number> =>
      (await app.basePrisma.usageCounter.findMany({ where: { orgId, kind: "PDF" } })).reduce(
        (sum, row) => sum + row.count,
        0,
      );

    beforeAll(async () => {
      previousQuota = process.env.QUOTA_PDF_PER_MONTH;
      process.env.QUOTA_PDF_PER_MONTH = "0";
      const { contactId, dealId } = await seedContactAndDeal(orgId, "Client Documents");
      const other = await seedContactAndDeal(otherOrgId, "Client Autre Org");

      // Signée : PDF signé déposé, clé non préfixée par l'org.
      signedTitle = "Proposition signée";
      const signedId = await createProposal(orgId, dealId, signedTitle, "SIGNED");
      await sign(signedId, await storage.putSignedPdf(signedId, Buffer.from(SIGNED_MARKER)));
      // Signée mais objet absent du stockage.
      signedMissingId = await createProposal(orgId, dealId, "Signée sans objet", "SIGNED");
      await sign(signedMissingId, `proposals/${signedMissingId}/signed.pdf`);
      // Envoyées, non signées : rendu par le service. Titres hostiles et doublons : tout reste sous propositions/.
      await createProposal(orgId, dealId, "Proposition envoyée", "SENT");
      await createProposal(orgId, dealId, "../../etc/passwd", "SENT");
      await createProposal(orgId, dealId, 'a/b:c*?"<>|', "SENT");
      await createProposal(orgId, dealId, "Doublon", "SENT");
      await createProposal(orgId, dealId, "doublon", "SENT");

      // Autre org : une signée (son PDF ne doit jamais sortir) et un fichier du portail.
      const otherSignedId = await createProposal(otherOrgId, other.dealId, "Signée autre org", "SIGNED");
      const otherKey = await storage.putSignedPdf(otherSignedId, Buffer.from(OTHER_SIGNED_MARKER));
      await sign(otherSignedId, otherKey);
      await addPortalFile(otherOrgId, other.contactId, "secret-autre-org.pdf", OTHER_PORTAL_MARKER);
      // Signature de l'org dont la clé vise le PDF signé d'une autre org (ligne altérée) : refusée.
      tamperedId = await createProposal(orgId, dealId, "Clé altérée", "SIGNED");
      await sign(tamperedId, otherKey);

      portalContactName = "Contact Portail";
      const portal = await seedContactAndDeal(orgId, portalContactName);
      await addPortalFile(orgId, portal.contactId, "contrat.pdf", PORTAL_MARKER);
      const hostile = await seedContactAndDeal(orgId, "../..");
      await addPortalFile(orgId, hostile.contactId, "../../evil.pdf", "x");

      usageBefore = await usageCount();
      files = await requestArchive(owner.cookie);
    }, BOOT_TIMEOUT_MS);

    afterAll(() => {
      if (previousQuota === undefined) delete process.env.QUOTA_PDF_PER_MONTH;
      else process.env.QUOTA_PDF_PER_MONTH = previousQuota;
    });

    it("contient le PDF signé d'une proposition signée, octet pour octet", () => {
      expect(strFromU8(files[`propositions/${signedTitle}-signee.pdf`])).toBe(SIGNED_MARKER);
    });

    it("rend le PDF des autres propositions, sans consommer le quota PDF (D-09)", async () => {
      const rendered = namesIn(files, "propositions").filter((name) => !name.endsWith("-signee.pdf"));
      expect(rendered.length).toBeGreaterThan(0);
      for (const name of rendered) expect(startsWithPdf(files[name]), name).toBe(true);
      expect(files["propositions/Proposition envoyée.pdf"]).toBeDefined();
      expect(await usageCount()).toBe(usageBefore);
    });

    it("contient le fichier du portail sous portail/{contact}/{nom}", () => {
      expect(strFromU8(files[`portail/${portalContactName}/contrat.pdf`])).toBe(PORTAL_MARKER);
    });

    it("liste dans missing un PDF signé absent du stockage et termine l'export", () => {
      expect(manifestOf(files).missing).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: "proposal-signed-pdf", id: signedMissingId })]),
      );
    });

    it("ne lit jamais le PDF signé d'une autre org, même via une ligne de signature altérée", () => {
      expect(manifestOf(files).missing).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: "proposal-signed-pdf", id: tamperedId })]),
      );
      for (const [name, content] of Object.entries(files)) {
        expect(strFromU8(content), name).not.toContain(OTHER_SIGNED_MARKER);
        expect(strFromU8(content), name).not.toContain(OTHER_PORTAL_MARKER);
      }
      expect(Object.keys(files).join("\n")).not.toContain("autre org");
    });

    it("assainit les noms (zip slip) et dédoublonne sans tenir compte de la casse", () => {
      const names = Object.keys(files);
      for (const name of names) {
        expect(name.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")).toBe(true);
        expect(name).not.toMatch(/[\\:*?"<>|]/);
      }
      const lower = names.map((name) => name.toLowerCase());
      expect(new Set(lower).size).toBe(lower.length);
      const doublons = namesIn(files, "propositions").filter((name) => name.toLowerCase().startsWith("propositions/doublon"));
      expect(doublons).toHaveLength(2);
      expect(namesIn(files, "portail").some((name) => name.endsWith("evil.pdf"))).toBe(true);
      const folders = ["factures", "avoirs", "factur-x", "propositions", "portail"];
      expect(names.every((name) => !name.includes("/") || folders.some((folder) => name.startsWith(`${folder}/`)))).toBe(true);
    });
  });

  // addOrgDocuments appelée directement avec des dépendances factices : l'org « autre » n'a qu'une facture émise,
  // ni proposition ni fichier de portail (voir beforeAll). Les flux sont drainés pour ne pas bloquer l'écriture.
  describe("garde-fous de l'archive (W9-25, W9-26, W9-27)", () => {
    const FAKE_PDF_BYTES = 400;
    const fakeDeps = (overrides: Record<string, unknown> = {}) => ({
      storage: {
        getInvoicePdf: async () => Buffer.alloc(0),
        getFacturxPdf: async () => Buffer.alloc(FAKE_PDF_BYTES, 1),
        getSignedPdf: async () => Buffer.alloc(FAKE_PDF_BYTES, 2),
        getPortalFileStream: async () => Readable.from([Buffer.alloc(FAKE_PDF_BYTES, 3)]),
      },
      invoicesRead: { getForOrg: async () => ({}) },
      invoicePdf: { getOrRender: async () => Buffer.alloc(FAKE_PDF_BYTES, 4) },
      proposals: { renderPdf: async () => Buffer.alloc(FAKE_PDF_BYTES, 5) },
      ...overrides,
    });
    const openZip = async () => {
      const { createZipStream } = await import("./export-zip");
      const zip = createZipStream();
      zip.output.resume();
      return zip;
    };

    it("W9-26 : un flux fermé pendant la lecture d'un document interrompt aussitôt, sans le lister comme manquant", async () => {
      const { addOrgDocuments } = await import("./export-documents");
      const zip = await openZip();
      let renders = 0;
      const deps = fakeDeps({
        invoicePdf: {
          getOrRender: async () => {
            renders += 1;
            zip.output.destroy(new Error("délai global"));
            throw new Error("rendu interrompu");
          },
        },
      });

      await expect(addOrgDocuments(zip, otherOrgId, deps as never)).rejects.toThrow("export output closed");
      expect(renders).toBe(1);
    });

    it("W9-27 : un nom réservé Windows (con, prn, aux, nul, com0-9, lpt0-9, avec ou sans extension) est préfixé par _", async () => {
      const { sanitizeSegment, EntryNames } = await import("./export-documents");

      for (const reserved of ["con", "CON", "Prn", "aux", "NUL", "com1", "COM9", "com0", "lpt1", "LPT9"]) {
        expect(sanitizeSegment(reserved, "fallback"), reserved).toBe(`_${reserved}`);
      }
      expect(sanitizeSegment("Aux.tar", "fallback")).toBe("_Aux.tar");
      expect(sanitizeSegment("con.", "fallback")).toBe("_con");
      for (const harmless of ["console", "com10", "lpt", "conf", "acon", "auxiliaire"]) {
        expect(sanitizeSegment(harmless, "fallback"), harmless).toBe(harmless);
      }
      const names = new EntryNames();
      expect(names.claim("portail/dossier", "CON.txt", "id-1")).toBe("portail/dossier/_CON.txt");
      expect(names.claim("propositions", "nul.pdf", "id-2")).toBe("propositions/_nul.pdf");
    });

    it("W10-42 : COM et LPT suivis d'un exposant (¹²³) et espaces avant l'extension restent réservés", async () => {
      const { sanitizeSegment } = await import("./export-documents");

      for (const reserved of ["com¹", "COM²", "lpt³", "com¹.txt", "con .txt", "NUL  .tar", "aux ", "lpt1 .pdf"]) {
        expect(sanitizeSegment(reserved, "fallback"), reserved).toMatch(/^_/);
      }
      expect(sanitizeSegment("con .txt", "fallback")).toBe("_con .txt");
      expect(sanitizeSegment("com¹", "fallback")).toBe("_com¹");
      for (const harmless of ["com¹⁰", "lpt¹²", "con x.txt", "comx", "console .txt"]) {
        expect(sanitizeSegment(harmless, "fallback"), harmless).toBe(harmless);
      }
    });

    it("W11-51 : CONIN$ et CONOUT$ (périphériques console) restent réservés, avec ou sans extension", async () => {
      const { sanitizeSegment } = await import("./export-documents");

      for (const reserved of ["CONIN$", "conout$", "CONIN$.txt", "ConOut$ .log"]) {
        expect(sanitizeSegment(reserved, "fallback"), reserved).toMatch(/^_/);
      }
      expect(sanitizeSegment("CONIN$", "fallback")).toBe("_CONIN$");
      for (const harmless of ["conin", "conin$x", "conout$$", "xconin$"]) {
        expect(sanitizeSegment(harmless, "fallback"), harmless).toBe(harmless);
      }
    });

    it("W9-27 : points et espaces finaux retirés (jamais en fin de nom, y compris après la troncature)", async () => {
      const { sanitizeSegment } = await import("./export-documents");

      expect(sanitizeSegment("rapport. ", "fallback")).toBe("rapport");
      expect(sanitizeSegment("nom...", "fallback")).toBe("nom");
      expect(sanitizeSegment("a b. . ", "fallback")).toBe("a b");
      expect(sanitizeSegment(". .", "fallback")).toBe("fallback");
      const longName = `${"x".repeat(79)}.suite`;
      expect(sanitizeSegment(longName, "fallback")).toBe("x".repeat(79));
      expect(sanitizeSegment(`${"y".repeat(78)} . tail`, "fallback")).toBe("y".repeat(78));
    });

    it("W9-25 : au-delà du plafond cumulé, les documents restants sont listés archive_size_limit sans être lus ni rendus", async () => {
      const { addOrgDocuments } = await import("./export-documents");
      const counts = { reads: 0 };
      const counting = <T,>(value: T) => async (): Promise<T> => {
        counts.reads += 1;
        return value;
      };
      const countedDeps = (maxArchiveBytes?: number) => ({
        ...fakeDeps({
          storage: {
            getInvoicePdf: async () => Buffer.alloc(0),
            getFacturxPdf: counting(Buffer.alloc(FAKE_PDF_BYTES, 1)),
            getSignedPdf: counting(Buffer.alloc(FAKE_PDF_BYTES, 2)),
            getPortalFileStream: async () => {
              counts.reads += 1;
              return Readable.from([Buffer.alloc(FAKE_PDF_BYTES, 3)]);
            },
          },
          invoicePdf: { getOrRender: counting(Buffer.alloc(FAKE_PDF_BYTES, 4)) },
          proposals: { renderPdf: counting(Buffer.alloc(FAKE_PDF_BYTES, 5)) },
        }),
        maxArchiveBytes,
      });
      const unlimited = await addOrgDocuments(await openZip(), orgId, countedDeps() as never);
      // Un document déjà indisponible (ligne de signature altérée, fichier hors préfixe) est compté comme les autres :
      // une fois le plafond atteint, il n'est plus lu et sa raison devient archive_size_limit.
      const total = unlimited.files.length + unlimited.missing.length;
      expect(unlimited.files.length).toBeGreaterThanOrEqual(5);
      expect(unlimited.missing.filter((entry) => entry.reason === "archive_size_limit")).toEqual([]);

      counts.reads = 0;
      // Deux documents tiennent exactement (800 octets) ; le troisième dépasse.
      const capped = await addOrgDocuments(await openZip(), orgId, countedDeps(2 * FAKE_PDF_BYTES) as never);

      expect(capped.files).toHaveLength(2);
      const overflow = capped.missing.filter((entry) => entry.reason === "archive_size_limit");
      expect(overflow).toHaveLength(total - 2);
      expect(overflow.map((entry) => entry.kind)).toContain("facturx");
      // Deux documents ajoutés plus celui qui a fait dépasser le plafond : aucune lecture après.
      expect(counts.reads).toBe(3);
    });
  });
});
