import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { parisToday, parisYear } from "@kessel/shared";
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
      expect(issued.vatSnapshot?.legalMention).toBe("TVA non applicable, art. 293 B du CGI");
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
      expect(issued.vatSnapshot?.legalMention).toBe("Autoliquidation : TVA due par le preneur");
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

  describe("langue du document figée à l'émission (I18N-01, D-23)", () => {
    it("gèle sellerSnapshot.locale depuis defaultLocale, sans le relire ensuite", async () => {
      const orgId = await seedOrg("NORMAL");
      await basePrisma.organization.update({ where: { id: orgId }, data: { defaultLocale: "en" } as never });
      const draftId = await seedDraft(orgId, [line("50.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);
      expect(issued.sellerSnapshot).toMatchObject({ locale: "en" });
      expect(issued.sellerSnapshot).not.toHaveProperty("defaultLocale");

      // L'organisation repasse en français : le document émis garde sa langue.
      await basePrisma.organization.update({ where: { id: orgId }, data: { defaultLocale: "fr" } as never });
      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: draftId } });
      expect(row.sellerSnapshot).toMatchObject({ locale: "en" });
    });

    it("organisation en français (défaut) : locale fr", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("50.00")]);
      const issued = await issue.issueInvoice(orgId, draftId);
      expect(issued.sellerSnapshot).toMatchObject({ locale: "fr" });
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

    it("D-15 : gèle le code service du client ; une édition ultérieure ne change pas la facture émise", async () => {
      const orgId = await seedOrg("NORMAL");
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "Mairie", siren: "552100554", isPublicEntity: true, serviceCode: "SERV-01" } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("50.00")], client.id);

      const issued = await issue.issueInvoice(orgId, draftId);
      expect(issued.buyerSnapshot).toMatchObject({ serviceCode: "SERV-01" });

      await basePrisma.clientOrg.update({ where: { id: client.id }, data: { serviceCode: "SERV-99" } as never });
      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: issued.id } });
      expect(row.buyerSnapshot).toMatchObject({ serviceCode: "SERV-01" });
    });

    it("D-15 : un client sans code service fige serviceCode à null", async () => {
      const orgId = await seedOrg("NORMAL");
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "Client privé", siren: "552100554" } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("50.00")], client.id);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect((issued.buyerSnapshot as { serviceCode: unknown }).serviceCode).toBeNull();
    });

    it("D-15 : le n° d'engagement du brouillon d'un client public est conservé à l'émission et ressort dans le DTO", async () => {
      const orgId = await seedOrg("NORMAL");
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "Mairie", siren: "552100554", isPublicEntity: true } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("50.00")], client.id);
      await invoicing.updateDraft(orgId, draftId, { commitmentNumber: "EJ-2026-0042" });

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.commitmentNumber).toBe("EJ-2026-0042");
    });

    it("CR-01 : un client privé qui garde un code service ne le fige pas, et le n° d'engagement résiduel est effacé", async () => {
      const orgId = await seedOrg("NORMAL");
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "Client privé", siren: "552100554", isPublicEntity: false, serviceCode: "SERV-01" } as never,
      })) as { id: string };
      const draftId = await seedDraft(orgId, [line("50.00")], client.id);
      await invoicing.updateDraft(orgId, draftId, { commitmentNumber: "EJ-2026-0042" });

      const issued = await issue.issueInvoice(orgId, draftId);

      expect((issued.buyerSnapshot as { serviceCode: unknown }).serviceCode).toBeNull();
      expect(issued.commitmentNumber).toBeNull();
      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: issued.id } });
      expect(row.commitmentNumber).toBeNull();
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

  // === Phase 3 (v1.3) : acomptes, net à zéro, références figées (D-06, D-07, D-11, D-22) ===
  describe("acomptes : refus D-22, net à zéro D-11, références D-07 (real Postgres)", () => {
    let seq = 0;

    // Projet minimal (contact, deal, proposition signée, projet) d'une org.
    async function seedProject(orgId: string): Promise<string> {
      const n = ++seq;
      const contact = (await forOrg(orgId).contact.create({
        data: { name: "Client", email: `c${n}@dep.test` } as never,
      })) as { id: string };
      const deal = (await forOrg(orgId).deal.create({
        data: { title: "Deal", contactId: contact.id, status: "WON" } as never,
      })) as { id: string };
      const proposal = (await forOrg(orgId).proposal.create({
        data: { dealId: deal.id, title: "Prop", bodyJson: { type: "doc", content: [] }, status: "SIGNED" } as never,
      })) as { id: string };
      const project = (await forOrg(orgId).project.create({
        data: {
          dealId: deal.id,
          proposalId: proposal.id,
          title: "Projet",
          budgetSnapshot: { total: "1000.00", currency: "EUR", signedAt: "2026-01-01T00:00:00.000Z", lines: [] },
          hourlyRate: "100.00",
        } as never,
      })) as { id: string };
      return project.id;
    }

    // Brouillon de facture d'acompte lié à un Payment PAID (créé comme le fait DepositInvoiceService).
    async function seedDepositDraft(orgId: string, projectId: string | null): Promise<string> {
      const payment = await basePrisma.payment.create({
        data: {
          orgId,
          projectId,
          stripePaymentIntentId: `pi_p5_${++seq}`,
          kind: "DEPOSIT",
          status: "PAID",
          amountCents: 12000,
        },
      });
      const inv = await basePrisma.invoice.create({
        data: {
          orgId,
          projectId,
          docType: "INVOICE",
          series: "FA",
          status: "DRAFT",
          depositPaymentId: payment.id,
          depositSnapshot: { collectedAt: "2026-03-15T10:00:00.000Z", collectedCents: 12000, gapCents: 0 },
          lines: {
            create: [
              { sourceType: "DEPOSIT", description: "Acompte", quantity: "1", unitPrice: "100.00", vatRate: "0.2", position: 0 },
            ],
          },
        } as never,
      });
      return inv.id;
    }

    // Brouillon de solde : une ligne de budget + des reprises (depositInvoiceId / depositPaymentId).
    async function seedBalanceDraft(
      orgId: string,
      projectId: string,
      reprises: { depositInvoiceId?: string; depositPaymentId?: string; unitPrice: string; vatRate: string }[],
      budget: { unitPrice?: string; vatRate?: string } = {},
    ): Promise<string> {
      const inv = await basePrisma.invoice.create({
        data: {
          orgId,
          projectId,
          docType: "INVOICE",
          series: "FA",
          status: "DRAFT",
          lines: {
            create: [
              {
                sourceType: "BUDGET",
                description: "Forfait",
                quantity: "1",
                unitPrice: budget.unitPrice ?? "1000.00",
                vatRate: budget.vatRate ?? "0.2",
                position: 0,
              },
              ...reprises.map((r, i) => ({
                sourceType: "BUDGET",
                description: "Acompte déjà versé",
                quantity: "-1",
                unitPrice: r.unitPrice,
                vatRate: r.vatRate,
                depositInvoiceId: r.depositInvoiceId ?? null,
                depositPaymentId: r.depositPaymentId ?? null,
                position: i + 1,
              })),
            ],
          },
        } as never,
      });
      return inv.id;
    }

    async function counterOf(orgId: string): Promise<number> {
      const row = await basePrisma.invoiceCounter.findFirst({ where: { orgId, series: "FA" } });
      return row?.last ?? 0;
    }

    it("10 émissions parallèles du MÊME brouillon : 1 succès, 9 refus 403, compteur +1 (Pitfall 1)", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("50.00")]);
      const before = await counterOf(orgId);

      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => issue.issueInvoice(orgId, draftId)),
      );

      const ok = results.filter((r) => r.status === "fulfilled");
      const ko = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(ok).toHaveLength(1);
      expect(ko).toHaveLength(9);
      for (const r of ko) expect(r.reason).toBeInstanceOf(ForbiddenException);
      expect(await counterOf(orgId)).toBe(before + 1);
    });

    it("D-22 : un acompte DRAFT du projet bloque l'émission d'une facture du projet (409), sans numéro", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const depositId = await seedDepositDraft(orgId, projectId);
      const invoice = await invoicing.createDraft(orgId, "user", { projectId, freeLines: [line("50.00")] });
      const before = await counterOf(orgId);

      const err = await issue.issueInvoice(orgId, invoice.id).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({
        code: "DEPOSIT_DRAFT_PENDING",
        depositInvoiceId: depositId,
      });
      expect(await counterOf(orgId)).toBe(before);
      const still = await basePrisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
      expect(still.status).toBe("DRAFT");

      // Acompte émis : la même facture s'émet.
      await issue.issueInvoice(orgId, depositId);
      const issued = await issue.issueInvoice(orgId, invoice.id);
      expect(issued.status).toBe("ISSUED");
    });

    it("D-22 : l'acompte lui-même, un autre projet et une facture sans projet ne sont pas bloqués", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const otherProjectId = await seedProject(orgId);
      const depositId = await seedDepositDraft(orgId, projectId);
      const other = await invoicing.createDraft(orgId, "user", { projectId: otherProjectId, freeLines: [line("10.00")] });
      const free = await seedDraft(orgId, [line("10.00")]);

      expect((await issue.issueInvoice(orgId, other.id)).status).toBe("ISSUED");
      expect((await issue.issueInvoice(orgId, free)).status).toBe("ISSUED");
      const deposit = await issue.issueInvoice(orgId, depositId);
      expect(deposit.status).toBe("PAID");
    });

    it("D-22 : un acompte DRAFT d'une autre org ne bloque pas (isolation)", async () => {
      const orgA = await seedOrg("NORMAL");
      const orgB = await seedOrg("NORMAL");
      const projectA = await seedProject(orgA);
      await seedDepositDraft(orgB, null);
      const invoice = await invoicing.createDraft(orgA, "user", { projectId: projectA, freeLines: [line("10.00")] });

      expect((await issue.issueInvoice(orgA, invoice.id)).status).toBe("ISSUED");
    });

    // 03 IN-06 : une autre transaction tient le verrou consultatif par projet (même clé que issueWithinTx) tant que
    // `release` n'est pas appelée ; `acquired` se résout quand le verrou est pris.
    function holdDepositGuardLock(projectId: string) {
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let markAcquired: () => void = () => undefined;
      const acquired = new Promise<void>((resolve) => {
        markAcquired = resolve;
      });
      const done = basePrisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`deposit-guard:${projectId}`}))`;
          markAcquired();
          await released;
        },
        { timeout: 30_000 },
      );
      return { acquired, release, done };
    }

    const settledWithin = async (promise: Promise<unknown>, ms: number): Promise<boolean> => {
      const pending = Symbol("pending");
      const outcome = await Promise.race([
        promise.then(
          () => "settled",
          () => "settled",
        ),
        new Promise<symbol>((resolve) => setTimeout(() => resolve(pending), ms)),
      ]);
      return outcome !== pending;
    };

    it("03 IN-06 : l'émission d'une facture du projet attend le verrou par projet tenu par une autre transaction, puis aboutit", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const invoice = await invoicing.createDraft(orgId, "user", { projectId, freeLines: [line("50.00")] });
      const holder = holdDepositGuardLock(projectId);
      await holder.acquired;

      const issuing = issue.issueInvoice(orgId, invoice.id);
      const settledWhileHeld = await settledWithin(issuing, 300);
      holder.release();
      await holder.done;
      const issued = await issuing;

      expect(settledWhileHeld).toBe(false);
      expect(issued.status).toBe("ISSUED");
    });

    it("03 IN-06 : l'émission d'une facture d'un autre projet n'est pas retardée par ce verrou", async () => {
      const orgId = await seedOrg("NORMAL");
      const heldProjectId = await seedProject(orgId);
      const otherProjectId = await seedProject(orgId);
      const other = await invoicing.createDraft(orgId, "user", { projectId: otherProjectId, freeLines: [line("10.00")] });
      const holder = holdDepositGuardLock(heldProjectId);
      await holder.acquired;

      const issuing = issue.issueInvoice(orgId, other.id);
      const settledWhileHeld = await settledWithin(issuing, 5_000);
      holder.release();
      await holder.done;

      expect(settledWhileHeld).toBe(true);
      expect((await issuing).status).toBe("ISSUED");
    });

    it("D-11 : net 0 avec ligne négative -> PAID, paidAt posé, jamais en retard", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("100.00")]);
      await basePrisma.invoiceLine.create({
        data: {
          invoiceId: draftId,
          sourceType: "BUDGET",
          description: "Acompte déjà versé",
          quantity: "-1",
          unitPrice: "100.00",
          vatRate: "0.2",
          position: 1,
        } as never,
      });
      await basePrisma.invoice.update({ where: { id: draftId }, data: { dueDate: new Date("2020-01-01") } });

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.ttcTotal).toBe("0");
      expect(issued.status).toBe("PAID");
      expect(issued.paidAt).not.toBeNull();
      expect(issued.overdue).toBe(false);
      const gap = new Date(issued.paidAt as string).getTime() - new Date(issued.issuedAt as string).getTime();
      expect(Math.abs(gap)).toBeLessThan(5000);
    });

    it("WR-01 : un préremplissage D-16 périmé suit le jour d'émission ; une échéance saisie passée reste intacte", async () => {
      const orgId = await seedOrg("NORMAL");
      const staleId = await seedDraft(orgId, [line("100.00")]);
      // Brouillon créé le 10 janvier 2026 avec son préremplissage (+30 jours), émis bien plus tard.
      await basePrisma.invoice.update({
        where: { id: staleId },
        data: { createdAt: new Date("2026-01-10T09:00:00.000Z"), dueDate: new Date("2026-02-09T00:00:00.000Z") },
      });
      const typedId = await seedDraft(orgId, [line("100.00")]);
      await basePrisma.invoice.update({
        where: { id: typedId },
        data: { createdAt: new Date("2026-01-10T09:00:00.000Z"), dueDate: new Date("2026-01-20T00:00:00.000Z") },
      });
      const now = new Date("2026-03-20T09:00:00.000Z");

      const refreshed = await issue.issueInvoice(orgId, staleId, now);
      const typed = await issue.issueInvoice(orgId, typedId, now);

      expect(refreshed.dueDate).toBe("2026-04-19T00:00:00.000Z");
      expect(typed.dueDate).toBe("2026-01-20T00:00:00.000Z");
    });

    it("WR-01 : un préremplissage D-16 intact émis 25 jours après la création retrouve ses 30 jours complets", async () => {
      const orgId = await seedOrg("NORMAL");
      const id = await seedDraft(orgId, [line("100.00")]);
      // Créé le 1er mars 2026 (préremplissage 31 mars), émis le 26 mars : sans recalcul, 5 jours d'échéance seulement.
      await basePrisma.invoice.update({
        where: { id },
        data: { createdAt: new Date("2026-03-01T09:00:00.000Z"), dueDate: new Date("2026-03-31T00:00:00.000Z") },
      });
      const sameDayId = await seedDraft(orgId, [line("100.00")]);
      const sameDay = new Date("2026-03-26T09:00:00.000Z");
      await basePrisma.invoice.update({
        where: { id: sameDayId },
        data: { createdAt: sameDay, dueDate: new Date("2026-04-25T00:00:00.000Z") },
      });

      const issued = await issue.issueInvoice(orgId, id, sameDay);
      const unchanged = await issue.issueInvoice(orgId, sameDayId, sameDay);

      expect(issued.dueDate).toBe("2026-04-25T00:00:00.000Z");
      expect(unchanged.dueDate).toBe("2026-04-25T00:00:00.000Z");
    });

    it("D-11 : net 0 SANS ligne négative -> ISSUED (comportement inchangé)", async () => {
      const orgId = await seedOrg("NORMAL");
      const draftId = await seedDraft(orgId, [line("0.00")]);

      const issued = await issue.issueInvoice(orgId, draftId);

      expect(issued.status).toBe("ISSUED");
      expect(issued.paidAt).toBeNull();
    });

    it("isFullyCoveredByDeductions : net 0 + quantité négative seulement", async () => {
      const { isFullyCoveredByDeductions } = await import("./invoice-issue.service");
      const neg = [{ quantity: "1" }, { quantity: "-1" }];
      expect(isFullyCoveredByDeductions(neg, "0.00")).toBe(true);
      expect(isFullyCoveredByDeductions(neg, "0")).toBe(true);
      expect(isFullyCoveredByDeductions(neg, "12.00")).toBe(false);
      expect(isFullyCoveredByDeductions([{ quantity: "1" }], "0.00")).toBe(false);
      expect(isFullyCoveredByDeductions([], "0.00")).toBe(false);
    });

    it("D-07 : le solde fige priorInvoiceRefs, dédoublonné entre taux, trié par date puis numéro", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const depA = await seedDepositDraft(orgId, projectId);
      const depB = await seedDepositDraft(orgId, projectId);
      const issuedA = await issue.issueInvoice(orgId, depA);
      const issuedB = await issue.issueInvoice(orgId, depB);
      // B est antérieure à A : l'ordre suit la date, pas le numéro.
      const dateA = new Date("2026-05-20T10:00:00Z");
      const dateB = new Date("2026-05-10T10:00:00Z");
      await basePrisma.invoice.update({ where: { id: depA }, data: { issuedAt: dateA } });
      await basePrisma.invoice.update({ where: { id: depB }, data: { issuedAt: dateB } });
      const balanceId = await seedBalanceDraft(orgId, projectId, [
        { depositInvoiceId: depA, unitPrice: "100.00", vatRate: "0.2" },
        { depositInvoiceId: depA, unitPrice: "50.00", vatRate: "0.1" },
        { depositInvoiceId: depB, unitPrice: "200.00", vatRate: "0.2" },
      ]);

      const issued = await issue.issueInvoice(orgId, balanceId);

      expect(issued.status).toBe("ISSUED");
      expect(issued.priorInvoiceRefs).toEqual([
        { number: issuedB.invoiceNumber, issuedAt: parisToday(dateB) },
        { number: issuedA.invoiceNumber, issuedAt: parisToday(dateA) },
      ]);
      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: balanceId } });
      expect(row.priorInvoiceRefs).toEqual(issued.priorInvoiceRefs);
    });

    it("D-07 : la reprise d'un acompte historique (paiement sans facture) ne crée aucune entrée", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const payment = await basePrisma.payment.create({
        data: {
          orgId,
          projectId,
          stripePaymentIntentId: `pi_p5_${++seq}`,
          kind: "DEPOSIT",
          status: "PAID",
          amountCents: 12000,
          legacyUninvoiced: true,
        },
      });
      const balanceId = await seedBalanceDraft(orgId, projectId, [
        { depositPaymentId: payment.id, unitPrice: "100.00", vatRate: "0.2" },
      ]);

      const issued = await issue.issueInvoice(orgId, balanceId);

      expect(issued.priorInvoiceRefs).toEqual([]);
    });

    // === CR-01 : garde d'émission d'un solde (DEPOSIT_AVAILABLE_UNSELECTED), D-09 inchangée pour temps et libre ===

    // Acompte du projet émis (numéroté, PAID), prêt à être repris.
    async function seedIssuedDeposit(orgId: string, projectId: string | null): Promise<string> {
      const id = await seedDepositDraft(orgId, projectId);
      await issue.issueInvoice(orgId, id);
      return id;
    }

    async function conflictBody(promise: Promise<unknown>): Promise<Record<string, unknown>> {
      const err = await promise.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      return (err as ConflictException).getResponse() as Record<string, unknown>;
    }

    async function expectStillDraftWithoutNumber(invoiceId: string): Promise<void> {
      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(row.status).toBe("DRAFT");
      expect(row.invoiceNumber).toBeNull();
    }

    it("CR-01 : solde sans reprise d'un acompte émis avant son brouillon : 409 DEPOSIT_AVAILABLE_UNSELECTED, compteur inchangé", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const depositId = await seedIssuedDeposit(orgId, projectId);
      const balanceId = await seedBalanceDraft(orgId, projectId, []);
      const before = await counterOf(orgId);

      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      expect(body).toMatchObject({
        code: "DEPOSIT_AVAILABLE_UNSELECTED",
        undeducted: [{ ref: { kind: "INVOICE", id: depositId } }],
        depositRefs: [{ kind: "INVOICE", id: depositId }],
      });
      expect(await counterOf(orgId)).toBe(before);
      await expectStillDraftWithoutNumber(balanceId);
    });

    it("CR-01 : solde sans reprise posé pendant que l'acompte est en brouillon, acompte émis ensuite : 409, compteur inchangé", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const depositId = await seedDepositDraft(orgId, projectId);
      const balanceId = await seedBalanceDraft(orgId, projectId, []);
      expect((await conflictBody(issue.issueInvoice(orgId, balanceId))).code).toBe("DEPOSIT_DRAFT_PENDING");
      await issue.issueInvoice(orgId, depositId);
      const before = await counterOf(orgId);

      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      expect(body.code).toBe("DEPOSIT_AVAILABLE_UNSELECTED");
      expect(await counterOf(orgId)).toBe(before);
      await expectStillDraftWithoutNumber(balanceId);
    });

    it("CR-01 : le corps du 409 complète la sélection (sélection actuelle, acomptes cités, acomptes manquants) sans doublon", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const cited = await seedIssuedDeposit(orgId, projectId);
      const selected = await seedIssuedDeposit(orgId, projectId);
      const missing = await seedIssuedDeposit(orgId, projectId);
      const balanceId = await seedBalanceDraft(orgId, projectId, [
        { depositInvoiceId: cited, unitPrice: "10.00", vatRate: "0.2" },
      ]);
      await basePrisma.invoice.update({
        where: { id: balanceId },
        data: { depositSelection: [{ kind: "INVOICE", id: selected }, { kind: "INVOICE", id: cited }] },
      });

      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      expect((body.undeducted as { ref: { id: string } }[]).map((u) => u.ref.id)).toEqual([missing]);
      expect(body.depositRefs).toEqual([
        { kind: "INVOICE", id: selected },
        { kind: "INVOICE", id: cited },
        { kind: "INVOICE", id: missing },
      ]);
    });

    it("WR-05 : sélection stockée périmée (acompte avoiré) : le 409 ne renvoie que l'acompte proposable, le PATCH aboutit, le solde s'émet avec la reprise", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const stale = await seedIssuedDeposit(orgId, projectId);
      const open = await seedIssuedDeposit(orgId, projectId);
      await basePrisma.invoice.create({
        data: { orgId, projectId, docType: "CREDIT_NOTE", series: "AV", status: "ISSUED", correctedInvoiceId: stale } as never,
      });
      const balanceId = await seedBalanceDraft(orgId, projectId, []);
      await basePrisma.invoice.update({
        where: { id: balanceId },
        data: { depositSelection: [{ kind: "INVOICE", id: stale }] },
      });

      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      expect(body.depositRefs).toEqual([{ kind: "INVOICE", id: open }]);
      await invoicing.updateDraft(orgId, balanceId, { depositRefs: body.depositRefs as { kind: "INVOICE"; id: string }[] });
      const issued = await issue.issueInvoice(orgId, balanceId);
      expect(["ISSUED", "PAID"]).toContain(issued.status);
      const stored = await basePrisma.invoiceLine.findMany({ where: { invoiceId: balanceId, sourceType: "DEPOSIT" } });
      expect(stored.map((l) => l.depositInvoiceId)).toEqual([open]);
    });

    it("WR-05 : sélection stockée périmée (acompte repris en entier par un autre brouillon) : retirée du corps du 409", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const taken = await seedIssuedDeposit(orgId, projectId);
      const open = await seedIssuedDeposit(orgId, projectId);
      await seedBalanceDraft(orgId, projectId, [{ depositInvoiceId: taken, unitPrice: "100.00", vatRate: "0.2" }]);
      const balanceId = await seedBalanceDraft(orgId, projectId, []);
      await basePrisma.invoice.update({
        where: { id: balanceId },
        data: { depositSelection: [{ kind: "INVOICE", id: taken }] },
      });

      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      expect(body.depositRefs).toEqual([{ kind: "INVOICE", id: open }]);
    });

    it("WR-05 : acompte cité par une reprise de ce brouillon : reste dans le corps du 409 avec l'acompte manquant", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const cited = await seedIssuedDeposit(orgId, projectId);
      const missing = await seedIssuedDeposit(orgId, projectId);
      const balanceId = await seedBalanceDraft(
        orgId,
        projectId,
        [{ depositInvoiceId: cited, unitPrice: "100.00", vatRate: "0.2" }],
        { unitPrice: "200.00" },
      );

      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      expect(body.depositRefs).toEqual([
        { kind: "INVOICE", id: cited },
        { kind: "INVOICE", id: missing },
      ]);
    });

    it("CR-01 : solde créé par createDraft avec les depositRefs de l'acompte : émis, une ligne DEPOSIT liée", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      await basePrisma.project.update({
        where: { id: projectId },
        data: {
          budgetSnapshot: {
            total: "1000.00",
            currency: "EUR",
            signedAt: "2026-01-01T00:00:00.000Z",
            lines: [{ label: "Forfait", qty: "1", unitPrice: "1000.00", lineTotal: "1000.00", vatRate: "0.2" }],
          },
        },
      });
      const depositId = await seedIssuedDeposit(orgId, projectId);
      const draft = await invoicing.createDraft(orgId, "user", {
        projectId,
        budgetLines: true,
        depositRefs: [{ kind: "INVOICE", id: depositId }],
      });

      const issued = await issue.issueInvoice(orgId, draft.id);

      expect(issued.status).toBe("ISSUED");
      expect(issued.lines.filter((l) => l.sourceType === "DEPOSIT")).toHaveLength(1);
      const stored = await basePrisma.invoiceLine.findMany({ where: { invoiceId: draft.id, sourceType: "DEPOSIT" } });
      expect(stored.map((l) => l.depositInvoiceId)).toEqual([depositId]);
    });

    it("CR-01 : reprise liée à l'acompte sans depositSelection : le solde s'émet (acompte cité par une ligne)", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const depositId = await seedIssuedDeposit(orgId, projectId);
      const balanceId = await seedBalanceDraft(orgId, projectId, [
        { depositInvoiceId: depositId, unitPrice: "100.00", vatRate: "0.2" },
      ]);

      expect((await issue.issueInvoice(orgId, balanceId)).status).toBe("ISSUED");
    });

    it("D-09 : facture libre créée APRÈS l'émission de l'acompte, non sélectionné : émise (déduction au choix de l'owner)", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      await seedIssuedDeposit(orgId, projectId);
      const free = await invoicing.createDraft(orgId, "user", { projectId, freeLines: [line("50.00")] });

      expect((await issue.issueInvoice(orgId, free.id)).status).toBe("ISSUED");
    });

    it("D-09 : facture de temps (ligne TIME seule) avec un acompte émis disponible : émise", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      await seedIssuedDeposit(orgId, projectId);
      const timeInvoice = await basePrisma.invoice.create({
        data: {
          orgId,
          projectId,
          docType: "INVOICE",
          series: "FA",
          status: "DRAFT",
          lines: {
            create: [{ sourceType: "TIME", description: "Heures", quantity: "2", unitPrice: "100.00", vatRate: "0.2", position: 0 }],
          },
        } as never,
      });

      expect((await issue.issueInvoice(orgId, timeInvoice.id)).status).toBe("ISSUED");
    });

    it("CR-01 : acompte à 20 % et solde dont la ligne BUDGET est à 10 % : émis (aucun taux ouvert en commun)", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      await seedIssuedDeposit(orgId, projectId);
      const balanceId = await seedBalanceDraft(orgId, projectId, [], { vatRate: "0.1" });

      expect((await issue.issueInvoice(orgId, balanceId)).status).toBe("ISSUED");
    });

    it("CR-01 : HT à 20 % déjà ramené à 0 par un autre acompte sélectionné : émis, l'acompte restant n'a plus de base", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const covering = await seedIssuedDeposit(orgId, projectId);
      await seedIssuedDeposit(orgId, projectId);
      const balanceId = await seedBalanceDraft(
        orgId,
        projectId,
        [{ depositInvoiceId: covering, unitPrice: "100.00", vatRate: "0.2" }],
        { unitPrice: "100.00" },
      );

      const issued = await issue.issueInvoice(orgId, balanceId);

      expect(issued.status).toBe("PAID");
    });

    it("CR-01 : acompte avoiré non sélectionné : solde émis (acompte non disponible)", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const depositId = await seedIssuedDeposit(orgId, projectId);
      await basePrisma.invoice.create({
        data: { orgId, projectId, docType: "CREDIT_NOTE", series: "AV", status: "ISSUED", correctedInvoiceId: depositId } as never,
      });
      const balanceId = await seedBalanceDraft(orgId, projectId, []);

      expect((await issue.issueInvoice(orgId, balanceId)).status).toBe("ISSUED");
    });

    it("CR-01 : acompte entièrement repris par un autre brouillon actif, non sélectionné : solde émis", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const depositId = await seedIssuedDeposit(orgId, projectId);
      await seedBalanceDraft(orgId, projectId, [{ depositInvoiceId: depositId, unitPrice: "100.00", vatRate: "0.2" }]);
      const otherBalance = await seedBalanceDraft(orgId, projectId, []);

      expect((await issue.issueInvoice(orgId, otherBalance)).status).toBe("ISSUED");
    });

    it("A-2 : paiement historique PAID legacyUninvoiced non sélectionné : le solde s'émet", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      await basePrisma.payment.create({
        data: {
          orgId,
          projectId,
          stripePaymentIntentId: `pi_p5_${++seq}`,
          kind: "DEPOSIT",
          status: "PAID",
          amountCents: 12000,
          legacyUninvoiced: true,
        },
      });
      const balanceId = await seedBalanceDraft(orgId, projectId, []);

      expect((await issue.issueInvoice(orgId, balanceId)).status).toBe("ISSUED");
    });

    // G-03-1 : paiement v1.1 rattaché par le balayage du démarrage (legacySweptAt posé), sans facture d'acompte.
    async function seedSweptPayment(orgId: string, projectId: string, kind: "DEPOSIT" | "BALANCE" = "DEPOSIT"): Promise<string> {
      const payment = await basePrisma.payment.create({
        data: {
          orgId,
          projectId,
          stripePaymentIntentId: `pi_p5_${++seq}`,
          kind,
          status: "PAID",
          amountCents: 12000,
          legacyUninvoiced: true,
          paidAt: new Date("2026-03-15T10:00:00.000Z"),
          legacySweptAt: new Date("2026-11-20T08:00:00.000Z"),
        },
      });
      return payment.id;
    }

    it("G-03-1 : acompte DEPOSIT balayé non sélectionné : 409 DEPOSIT_AVAILABLE_UNSELECTED avec la référence PAYMENT, compteur inchangé", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const paymentId = await seedSweptPayment(orgId, projectId);
      const balanceId = await seedBalanceDraft(orgId, projectId, []);
      const before = await counterOf(orgId);

      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      expect(body).toMatchObject({
        code: "DEPOSIT_AVAILABLE_UNSELECTED",
        undeducted: [{ ref: { kind: "PAYMENT", id: paymentId }, invoiceNumber: null }],
        depositRefs: [{ kind: "PAYMENT", id: paymentId }],
      });
      expect(await counterOf(orgId)).toBe(before);
      await expectStillDraftWithoutNumber(balanceId);
    });

    it("G-03-1 : acompte BALANCE balayé non sélectionné : même refus 409", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const paymentId = await seedSweptPayment(orgId, projectId, "BALANCE");
      const balanceId = await seedBalanceDraft(orgId, projectId, []);
      const before = await counterOf(orgId);

      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      expect(body).toMatchObject({
        code: "DEPOSIT_AVAILABLE_UNSELECTED",
        undeducted: [{ ref: { kind: "PAYMENT", id: paymentId } }],
        depositRefs: [{ kind: "PAYMENT", id: paymentId }],
      });
      expect(await counterOf(orgId)).toBe(before);
      await expectStillDraftWithoutNumber(balanceId);
    });

    it("G-03-1 : acompte balayé déjà cité par une ligne de reprise du solde : le solde s'émet", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const paymentId = await seedSweptPayment(orgId, projectId);
      const balanceId = await seedBalanceDraft(orgId, projectId, [
        { depositPaymentId: paymentId, unitPrice: "100.00", vatRate: "0.2" },
      ]);

      expect((await issue.issueInvoice(orgId, balanceId)).status).toBe("ISSUED");
    });

    it("G-03-1 : après PATCH depositRefs avec la référence PAYMENT du 409, le solde s'émet avec une ligne DEPOSIT liée au paiement", async () => {
      const orgId = await seedOrg("NORMAL");
      const projectId = await seedProject(orgId);
      const paymentId = await seedSweptPayment(orgId, projectId);
      const balanceId = await seedBalanceDraft(orgId, projectId, []);
      const body = await conflictBody(issue.issueInvoice(orgId, balanceId));

      await invoicing.updateDraft(orgId, balanceId, { depositRefs: body.depositRefs as { kind: "PAYMENT"; id: string }[] });
      const issued = await issue.issueInvoice(orgId, balanceId);

      expect(["ISSUED", "PAID"]).toContain(issued.status);
      const stored = await basePrisma.invoiceLine.findMany({ where: { invoiceId: balanceId, sourceType: "DEPOSIT" } });
      expect(stored.map((l) => l.depositPaymentId)).toEqual([paymentId]);
    });

    it("G-03-1 : paiement balayé d'une autre organisation rattaché au projet : sans effet sur la garde", async () => {
      const orgA = await seedOrg("NORMAL");
      const orgB = await seedOrg("NORMAL");
      const projectA = await seedProject(orgA);
      await seedSweptPayment(orgB, projectA);
      const balanceId = await seedBalanceDraft(orgA, projectA, []);

      expect((await issue.issueInvoice(orgA, balanceId)).status).toBe("ISSUED");
    });

    it("T-3-44 : facture d'acompte émise d'une autre organisation rattachée au projet : sans effet sur la garde", async () => {
      const orgA = await seedOrg("NORMAL");
      const orgB = await seedOrg("NORMAL");
      const projectA = await seedProject(orgA);
      await seedIssuedDeposit(orgB, projectA);
      const balanceId = await seedBalanceDraft(orgA, projectA, []);

      expect((await issue.issueInvoice(orgA, balanceId)).status).toBe("ISSUED");
    });
  });
});
