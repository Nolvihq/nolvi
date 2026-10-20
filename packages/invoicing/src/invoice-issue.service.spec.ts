import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { parisYear } from "@kessel/shared";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../tests/setup/migrations";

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
        siret: "55210055400005",
        legalStreet: "1 rue de la Paix",
        legalPostalCode: "75002",
        legalCity: "Paris",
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

    applyMigrations(pg.uri);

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
      expect(issued.vatSnapshot?.tva[0]).toEqual({ rate: 20, amount: "19.99", base: "99.95" });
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
      const year = parisYear(new Date());

      expect(issued.invoiceNumber).toBe(`FA-${year}-0001`);
      expect(issued.issuedAt).not.toBeNull();
      expect(issued.sellerSnapshot).toMatchObject({
        name: `Org NORMAL`,
        vatNumber: "FR12345678901",
        country: "FR",
        vatRegime: "NORMAL",
        siret: "55210055400005",
        legalStreet: "1 rue de la Paix",
        legalPostalCode: "75002",
        legalCity: "Paris",
        legalCountry: "FR",
      });
      // H1 (revue 02-01) : l'ancien champ siren ne doit plus exister dans le snapshot vendeur.
      expect(issued.sellerSnapshot).not.toHaveProperty("siren");
    });

    it("PROD-07 : émise le 31/12 à 23:30 UTC (1er janvier Paris) -> année N+1", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("50.00")]);

      const issued = await issue.issueInvoice(orgId, draftId, new Date("2026-12-31T23:30:00Z"));

      expect(issued.invoiceNumber).toBe("FA-2027-0001");
    });

    it("PROD-07 : émise le 31/12 à 22:59 UTC (23h59 Paris) -> année N", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("50.00")]);

      const issued = await issue.issueInvoice(orgId, draftId, new Date("2026-12-31T22:59:00Z"));

      expect(issued.invoiceNumber).toBe("FA-2026-0001");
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

    it("gèle l'identité acheteur EN16931 (country/street/postalCode/city) depuis le ClientOrg", async () => {
      const orgId = await seedOrg("NORMAL");
      const client = (await forOrg(orgId).clientOrg.create({
        data: {
          name: "Globex GmbH",
          country: "DE",
          street: "Hauptstr. 1",
          postalCode: "10115",
          city: "Berlin",
        } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("50.00")], client.id);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.buyerSnapshot).toMatchObject({
        name: "Globex GmbH",
        country: "DE",
        street: "Hauptstr. 1",
        postalCode: "10115",
        city: "Berlin",
      });
    });

    it("null-safe : org/client sans champs légaux -> émission OK, défaut FR, champs null", async () => {
      const orgId = `org-issue-bare-${++orgSeq}`;
      await basePrisma.organization.create({
        data: { id: orgId, name: "Bare", slug: orgId, vatRegime: "NORMAL", country: "FR" } as never,
      });
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "Bare client" } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("10.00")], client.id);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.sellerSnapshot).toMatchObject({
        siret: null,
        vatOnDebits: false,
        routingAddress: null,
        legalStreet: null,
        legalCountry: "FR",
      });
      expect(issued.buyerSnapshot).toMatchObject({ country: "FR", street: null, postalCode: null, city: null });
    });

    it("buyerSnapshot null-safe quand la facture n'a pas de clientOrgId", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("50.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.buyerSnapshot ?? null).toBeNull();
    });
  });

  describe("gel des identités de la réforme (D-04, D-08)", () => {
    it("gèle siret, vatOnDebits effectif et routingAddress vendeur", async () => {
      const orgId = await seedOrg("NORMAL");
      await basePrisma.organization.update({
        where: { id: orgId },
        data: { vatOnDebits: true, routingAddress: "552100554_FACT" } as never,
      });
      const draftId = await seedDraft(orgId, [line("50.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.sellerSnapshot).toMatchObject({
        siret: "55210055400005",
        vatOnDebits: true,
        routingAddress: "552100554_FACT",
      });
    });

    it("FRANCHISE avec vatOnDebits true en base -> vatOnDebits effectif false", async () => {
      const orgId = await seedOrg("FRANCHISE");
      await basePrisma.organization.update({ where: { id: orgId }, data: { vatOnDebits: true } as never });
      const draftId = await seedDraft(orgId, [line("50.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.sellerSnapshot).toMatchObject({ vatOnDebits: false });
    });

    it("gèle isPublicEntity et routingAddress acheteur", async () => {
      const orgId = await seedOrg("NORMAL");
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "Mairie", siren: "552100554", isPublicEntity: true } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("50.00")], client.id);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.buyerSnapshot).toMatchObject({
        siren: "552100554",
        isPublicEntity: true,
        routingAddress: null,
      });
    });

    it("un changement ultérieur de l'org ou du client ne modifie pas la facture émise", async () => {
      const orgId = await seedOrg("NORMAL");
      await basePrisma.organization.update({ where: { id: orgId }, data: { vatOnDebits: true } as never });
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "Mairie", siren: "552100554", isPublicEntity: true } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("50.00")], client.id);
      const issued = await issue.issueInvoice(orgId, draftId);

      await basePrisma.organization.update({
        where: { id: orgId },
        data: { vatOnDebits: false, siret: "73282932000074" } as never,
      });
      await basePrisma.clientOrg.update({
        where: { id: client.id },
        data: { isPublicEntity: false } as never,
      });

      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: issued.id } });
      expect(row.sellerSnapshot).toMatchObject({ siret: "55210055400005", vatOnDebits: true });
      expect(row.buyerSnapshot).toMatchObject({ isPublicEntity: true });
    });

    it("toInvoiceDto recopie operationCategory et deliveryAddress ; null -> null", async () => {
      const orgId = await seedOrg("NORMAL");
      const withCat = await seedDraft(orgId, [line("10.00")]);
      const address = { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "FR" };
      await basePrisma.invoice.update({
        where: { id: withCat },
        data: { operationCategory: "GOODS", deliveryAddress: address } as never,
      });
      const legacy = await seedDraft(orgId, [line("10.00")]);
      await basePrisma.invoice.update({
        where: { id: legacy },
        data: { operationCategory: null } as never,
      });

      const a = await issue.issueInvoice(orgId, withCat);
      const b = await issue.issueInvoice(orgId, legacy);

      expect(a.operationCategory).toBe("GOODS");
      expect(a.deliveryAddress).toEqual(address);
      expect(b.operationCategory).toBeNull();
      expect(b.deliveryAddress).toBeNull();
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

  describe("concurrence gapless + rollback-safe (real Postgres)", () => {
    // Extrait le suffixe NNNN d'un numéro "FA-YYYY-NNNN" (entier).
    function suffix(invoiceNumber: string | null): number {
      const parts = (invoiceNumber ?? "").split("-");
      return Number(parts[parts.length - 1]);
    }

    it("10 émissions parallèles -> 10 numéros FA séquentiels distincts [1..10] (T-02-15)", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftIds = await Promise.all(
        Array.from({ length: 10 }, () => seedDraft(orgId, [line("50.00")])),
      );

      // Promise.all : 10 émissions racent sur la MÊME ligne compteur (orgId, year, FA). Le
      // SELECT ... FOR UPDATE dans allocateNextNumber les sérialise -> aucun doublon, aucun trou.
      const issued = await Promise.all(draftIds.map((id) => issue.issueInvoice(orgId, id)));

      const suffixes = issued.map((i) => suffix(i.invoiceNumber)).sort((a, b) => a - b);
      expect(suffixes).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      // @@unique([orgId, invoiceNumber]) : aucun numéro partagé.
      expect(new Set(issued.map((i) => i.invoiceNumber)).size).toBe(10);
    });

    it("rollback relâche le numéro : l'émission suivante est N+1, PAS N+2 (T-02-15)", async () => {
      const orgId = await seedOrg("NORMAL");

      // (a) Émission committée -> FA-YYYY-0001 (compteur last=1).
      const first = await issue.issueInvoice(orgId, await seedDraft(orgId, [line("50.00")]));
      const year = parisYear(new Date());
      expect(first.invoiceNumber).toBe(`FA-${year}-0001`);

      // (b) Émission vouée à l'échec APRÈS allocation : deux lignes à 9 999 999 999,99 € font déborder
      //     htTotal Decimal(12,2) (somme = 11 chiffres entiers) -> l'UPDATE throw APRÈS allocateNextNumber
      //     (qui a réservé le numéro 2 en interne). Le rollback de la tx annule l'avancée du compteur.
      const badDraft = await seedDraft(orgId, [line("9999999999.99"), line("9999999999.99")]);
      await expect(issue.issueInvoice(orgId, badDraft)).rejects.toBeDefined();

      // (c) Émission committée suivante -> DOIT être FA-YYYY-0002 (= N+1), PAS 0003 (N+2). Preuve gapless.
      const third = await issue.issueInvoice(orgId, await seedDraft(orgId, [line("50.00")]));
      expect(third.invoiceNumber).toBe(`FA-${year}-0002`);
    });
  });
});
