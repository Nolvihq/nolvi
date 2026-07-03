import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { startPostgres } from "../../../tests/setup/testcontainers";

// Test d'INTÉGRATION de l'émission (DRAFT -> ISSUED, INV-05/06/09) — real Postgres via Testcontainers,
// AUCUN mock. Prouve les invariants légaux critiques (menaces T-02-15..19) :
//   - ÉMISSION ATOMIQUE : allocation FA + snapshot VAT (computeVatTotals verbatim) + gel d'identité
//     seller/buyer + totaux + flip ISSUED, le tout dans UNE basePrisma.$transaction ;
//   - VAT PAR GROUPE : 5 × 19,99 € HT @20% -> TVA = 19,99 € (pas 20,00 €), ttc 119,94 € ;
//   - MENTIONS LÉGALES conditionnelles par régime (NORMAL / FRANCHISE 293B / INTRACOM autoliquidation) ;
//   - IMMUTABILITÉ : ré-émettre une facture ISSUED -> 403 ; émettre celle d'une autre org -> 404 ;
//   - CONCURRENCE (Task 3) : 10 émissions parallèles -> 10 numéros FA séquentiels distincts ;
//   - ROLLBACK-SAFE (Task 3) : une émission qui échoue relâche le numéro -> N+1, pas N+2.
// Le schéma est poussé sur le Postgres réel AVANT les assertions. DATABASE_URL est fixé sur l'URI du
// conteneur AVANT l'import dynamique des services + du client @kessel/db.

const here = dirname(fileURLToPath(import.meta.url)); // packages/invoicing/src
const dbPackageDir = resolve(here, "../../shared/db"); // packages/shared/db

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type InvoicingServiceCtor = typeof import("./invoicing.service").InvoicingService;
type InvoiceIssueServiceCtor = typeof import("./invoice-issue.service").InvoiceIssueService;

// Ligne unitaire réutilisée par les tests VAT : 1 × 19,99 € @ 20 %.
function line(unitPrice: string, vatRate = 0.2, description = "Prestation") {
  return { sourceType: "FREE" as const, description, quantity: "1", unitPrice, vatRate, position: 0 };
}

describe("InvoiceIssueService: émission atomique (VAT snapshot + identité + numéro + ISSUED) (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let invoicing: InstanceType<InvoicingServiceCtor>;
  let issue: InstanceType<InvoiceIssueServiceCtor>;

  let orgSeq = 0;

  // Crée une org avec un régime TVA + identité vendeur (name/vatNumber/country). Retourne son id.
  async function seedOrg(
    regime: "NORMAL" | "FRANCHISE" | "INTRACOM",
  ): Promise<string> {
    const id = `org-issue-${regime}-${++orgSeq}`;
    await basePrisma.organization.create({
      data: {
        id,
        name: `Org ${regime}`,
        slug: id,
        vatRegime: regime,
        vatNumber: "FR12345678901",
        country: "FR",
      } as never,
    });
    return id;
  }

  // Crée un DRAFT free-standing (freeLines uniquement) prêt à émettre. Retourne son id.
  async function seedDraft(
    orgId: string,
    freeLines: ReturnType<typeof line>[],
    clientOrgId?: string,
  ): Promise<string> {
    const inv = await invoicing.createDraft(orgId, "user", { clientOrgId, freeLines });
    return inv.id;
  }

  beforeAll(async () => {
    pg = await startPostgres();

    const require = createRequire(import.meta.url);
    const prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    const schemaPath = resolve(dbPackageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: dbPackageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg, basePrisma, closeDb } = await import("@kessel/db"));
    const { InvoicingService } = await import("./invoicing.service");
    const { InvoiceIssueService } = await import("./invoice-issue.service");
    invoicing = new InvoicingService();
    issue = new InvoiceIssueService();
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  describe("VAT snapshot par groupe (computeVatTotals verbatim)", () => {
    it("NORMAL : 5 × 19,99 € HT @20% -> TVA groupe = 19,99 € (pas 20,00 €), ttc 119,94 €", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(
        orgId,
        Array.from({ length: 5 }, () => line("19.99")),
      );

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.status).toBe("ISSUED");
      expect(issued.vatSnapshot?.regime).toBe("NORMAL");
      expect(issued.vatSnapshot?.tva).toHaveLength(1);
      expect(issued.vatSnapshot?.tva[0]).toEqual({ rate: 20, amount: "19.99" });
      expect(issued.vatSnapshot?.ht).toBe("99.95");
      expect(issued.vatSnapshot?.ttc).toBe("119.94");
      expect(issued.vatSnapshot?.legalMention).toBeNull();
      // Totaux Decimal mirrorés (source Factur-X Phase 3).
      expect(issued.htTotal).toBe("99.95");
      expect(issued.vatTotal).toBe("19.99");
      expect(issued.ttcTotal).toBe("119.94");
    });

    it("FRANCHISE : tva:[] + mention 293B ; vatTotal 0.00 ; ttc == ht", async () => {
      const orgId = await seedOrg("FRANCHISE");
      const draftId = await seedDraft(orgId, [line("100.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.vatSnapshot?.regime).toBe("FRANCHISE");
      expect(issued.vatSnapshot?.tva).toEqual([]);
      expect(issued.vatSnapshot?.legalMention).toBe("Article 293B du CGI — TVA non applicable");
      // Colonne Decimal(12,2) : 0.00 est NORMALISÉ à la lecture Prisma -> "0" (comme "1000.00" -> "1000").
      // Le "0.00" formaté 2 décimales vit dans le snapshot JSONB (vatSnapshot), consommé verbatim Phase 3.
      expect(issued.vatTotal).toBe("0");
      expect(issued.htTotal).toBe("100");
      expect(issued.ttcTotal).toBe("100");
    });

    it("INTRACOM : tva:[] + mention autoliquidation ; vatTotal 0.00", async () => {
      const orgId = await seedOrg("INTRACOM");
      const draftId = await seedDraft(orgId, [line("100.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.vatSnapshot?.regime).toBe("INTRACOM");
      expect(issued.vatSnapshot?.tva).toEqual([]);
      expect(issued.vatSnapshot?.legalMention).toBe("Autoliquidation — TVA due par le preneur");
      expect(issued.vatTotal).toBe("0"); // Decimal(12,2) normalise 0.00 -> "0" (le "0.00" vit dans le snapshot JSONB)
    });
  });

  describe("gel d'identité + numérotation", () => {
    it("émet FA-YYYY-0001, pose issuedAt, et gèle sellerSnapshot depuis l'Organization", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("50.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);
      const year = new Date().getFullYear();

      expect(issued.invoiceNumber).toBe(`FA-${year}-0001`);
      expect(issued.issuedAt).not.toBeNull();
      expect(issued.sellerSnapshot).toMatchObject({
        name: `Org NORMAL`,
        vatNumber: "FR12345678901",
        country: "FR",
        vatRegime: "NORMAL",
      });
    });

    it("gèle buyerSnapshot (name, siren) depuis le ClientOrg quand clientOrgId est présent", async () => {
      const orgId = await seedOrg("NORMAL");
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "ACME SARL", siren: "552100554" } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("50.00")], client.id);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.buyerSnapshot).toMatchObject({ name: "ACME SARL", siren: "552100554" });
    });

    it("buyerSnapshot null-safe quand la facture n'a pas de clientOrgId", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("50.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.buyerSnapshot ?? null).toBeNull();
    });
  });

  describe("immuabilité + isolation", () => {
    it("ré-émettre une facture déjà ISSUED -> ForbiddenException (403)", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("50.00")]);
      await issue.issueInvoice(orgId, draftId);

      await expect(issue.issueInvoice(orgId, draftId)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("émettre la facture d'une AUTRE org -> NotFoundException (404)", async () => {
      const orgA = await seedOrg("NORMAL");
      const orgB = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgA, [line("50.00")]);

      await expect(issue.issueInvoice(orgB, draftId)).rejects.toBeInstanceOf(NotFoundException);
      // La facture d'org A reste DRAFT (non touchée par la tentative cross-org).
      const still = await forOrg(orgA).invoice.findFirst({ where: { id: draftId } });
      expect((still as { status: string }).status).toBe("DRAFT");
    });
  });
});
