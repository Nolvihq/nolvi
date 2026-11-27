import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import Decimal from "decimal.js";
import { parisToday, parisYear } from "@kessel/shared";
import { readSellerLegal } from "./legal-snapshot";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../tests/setup/migrations";

// Test d'INTÉGRATION de l'avoir (CREDIT_NOTE, INV-09) — real Postgres via Testcontainers, AUCUN mock.
// L'avoir est la SEULE correction légale d'une facture émise (jamais d'édition en place). Prouve :
//   - CRÉATION : un avoir contre une facture ISSUED/PAID -> nouvelle Invoice docType=CREDIT_NOTE,
//     series=AV, correctedInvoiceId=original.id, lignes miroir à quantité NÉGATÉE, émis (ISSUED) ;
//   - SÉRIE AV INDÉPENDANTE : le 1er avoir de l'année -> AV-YYYY-0001 même si FA est déjà à 0005 ;
//   - IMMUTABILITÉ : la facture d'origine reste ISSUED, son invoiceNumber intact (jamais touchée) ;
//   - GARDE : un avoir contre un DRAFT -> 403 (seuls les documents émis se corrigent) ;
//   - ISOLATION : un avoir contre la facture d'une AUTRE org -> 404.


type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type InvoicingServiceCtor = typeof import("./invoicing.service").InvoicingService;
type InvoiceIssueServiceCtor = typeof import("./invoice-issue.service").InvoiceIssueService;
type CreditNoteServiceCtor = typeof import("./credit-note.service").CreditNoteService;

function line(unitPrice: string, vatRate = 0.2, description = "Prestation") {
  return { sourceType: "FREE" as const, description, quantity: "1", unitPrice, vatRate, position: 0 };
}

// CR-01 : 0.25 x 33.33 à 20 % et à 5,5 % (HT 16.66 post-correctif, 16.67 avant).
const CR01_LINES = [
  { sourceType: "FREE" as const, description: "Conseil", quantity: "0.25", unitPrice: "33.33", vatRate: 0.2, position: 0 },
  { sourceType: "FREE" as const, description: "Support", quantity: "0.25", unitPrice: "33.33", vatRate: 0.055, position: 1 },
];

describe("CreditNoteService: avoir série AV contre facture émise (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let invoicing: InstanceType<InvoicingServiceCtor>;
  let issue: InstanceType<InvoiceIssueServiceCtor>;
  let credit: InstanceType<CreditNoteServiceCtor>;

  let orgSeq = 0;
  const clientOf = new Map<string, string>(); // orgId -> client complet rattaché aux originaux

  async function seedOrg(regime: "NORMAL" | "FRANCHISE" | "INTRACOM" = "NORMAL"): Promise<string> {
    const id = `org-credit-${regime}-${++orgSeq}`;
    await basePrisma.organization.create({
      data: {
        id,
        name: `Org ${regime}`,
        slug: id,
        vatRegime: regime,
        vatNumber: "FR12345678901",
        country: "FR",
        // Identité légale complète : la garde de l'avoir applique la checklist d'émission (LEGAL-04).
        siret: "55210055400005",
        legalStreet: "1 rue de la Paix",
        legalPostalCode: "75002",
        legalCity: "Paris",
      } as never,
    });
    const client = (await forOrg(id).clientOrg.create({
      data: {
        name: "ACME SARL",
        siren: "552100554",
        country: "FR",
        street: "10 avenue des Champs",
        postalCode: "69001",
        city: "Lyon",
      } as never,
    })) as { id: string };
    clientOf.set(id, client.id);
    return id;
  }

  // Crée un DRAFT puis l'émet -> renvoie la facture ISSUED.
  async function seedIssued(orgId: string, lines = [line("50.00")]) {
    const draft = await invoicing.createDraft(orgId, "user", { freeLines: lines, clientOrgId: clientOf.get(orgId) });
    return issue.issueInvoice(orgId, draft.id);
  }

  beforeAll(async () => {
    pg = await startPostgres();

    applyMigrations(pg.uri);

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg, basePrisma, closeDb } = await import("@kessel/db"));
    const { InvoicingService } = await import("./invoicing.service");
    const { InvoiceIssueService } = await import("./invoice-issue.service");
    const { CreditNoteService } = await import("./credit-note.service");
    invoicing = new InvoicingService();
    issue = new InvoiceIssueService();
    credit = new CreditNoteService();
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("crée un avoir CREDIT_NOTE série AV, correctedInvoiceId=original, lignes négatées, émis (ISSUED)", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId, [line("50.00")]); // ht 50, tva 10, ttc 60

    const cn = await credit.createCreditNote(orgId, original.id);
    const year = parisYear(new Date());

    expect(cn.docType).toBe("CREDIT_NOTE");
    expect(cn.series).toBe("AV");
    expect(cn.status).toBe("ISSUED");
    expect(cn.correctedInvoiceId).toBe(original.id);
    expect(cn.invoiceNumber).toBe(`AV-${year}-0001`);
    // Lignes miroir à quantité négatée (même description/unitPrice).
    expect(cn.lines).toHaveLength(1);
    expect(cn.lines[0]).toMatchObject({ description: "Prestation", unitPrice: "50", quantity: "-1" });
    // Totaux négatifs (l'avoir crédite le client).
    expect(cn.htTotal).toBe("-50");
    expect(cn.vatTotal).toBe("-10");
    expect(cn.ttcTotal).toBe("-60");
    expect(cn.vatSnapshot?.ht).toBe("-50.00");
    expect(cn.vatSnapshot?.tva[0]).toEqual({ rate: 20, amount: "-10.00", base: "-50.00" });
  });

  it("G-07-15 : surcharges de routage périmées sur l'org et le client, l'avoir est émis et ne fige aucune surcharge", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId);
    // Test seulement : écriture directe (hors validation de sauvegarde) d'un état hérité d'avant la validation,
    // des surcharges qui ne commencent plus par le SIREN de leur porteur.
    await basePrisma.organization.update({ where: { id: orgId }, data: { routingAddress: "999999999_OLD" } as never });
    await basePrisma.clientOrg.update({
      where: { id: clientOf.get(orgId)!, orgId } as never,
      data: { routingAddress: "111111111_OLD" } as never,
    });

    const cn = await credit.createCreditNote(orgId, original.id);

    expect(cn.status).toBe("ISSUED");
    expect(cn.invoiceNumber).toMatch(/^AV-\d{4}-\d{4}$/);
    const row = (await basePrisma.invoice.findUniqueOrThrow({ where: { id: cn.id } })) as unknown as {
      sellerSnapshot: { routingAddress: string | null; siret: string };
      buyerSnapshot: { routingAddress: string | null };
    };
    expect(row.sellerSnapshot.routingAddress).toBeNull();
    expect(row.buyerSnapshot.routingAddress).toBeNull();
    expect(readSellerLegal(row.sellerSnapshot).routingAddress).toBe(row.sellerSnapshot.siret.slice(0, 9));
  });

  it("PROD-07 : avoir émis le 31/12 à 23:30 UTC (1er janvier Paris) -> AV-N+1", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId);

    const cn = await credit.createCreditNote(orgId, original.id, new Date("2026-12-31T23:30:00Z"));

    expect(cn.invoiceNumber).toBe("AV-2027-0001");
  });

  it("PROD-07 : avoir émis le 31/12 à 22:59 UTC (23h59 Paris) -> AV-N", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId);

    const cn = await credit.createCreditNote(orgId, original.id, new Date("2026-12-31T22:59:00Z"));

    expect(cn.invoiceNumber).toBe("AV-2026-0001");
  });

  it("série AV indépendante de FA : 1er avoir -> AV-YYYY-0001 même si FA est déjà à 0005", async () => {
    const orgId = await seedOrg("NORMAL");
    // Émettre 5 factures -> FA-YYYY-0001..0005.
    let fifth = await seedIssued(orgId);
    for (let i = 1; i < 5; i++) {
      fifth = await seedIssued(orgId);
    }
    const year = parisYear(new Date());
    expect(fifth.invoiceNumber).toBe(`FA-${year}-0005`);

    // Le compteur AV est vierge -> le 1er avoir est AV-YYYY-0001 (n'hérite PAS de l'avancement FA).
    const cn = await credit.createCreditNote(orgId, fifth.id);
    expect(cn.invoiceNumber).toBe(`AV-${year}-0001`);
  });

  it("post-correctif CR-01 : avoir sur facture multi-taux à fractions -> ht -16.66, annule l'originale au centime", async () => {
    const orgId = await seedOrg("NORMAL");
    // 0.25 x 33.33 à 20 % et à 5,5 % : chaque base vaut 8.3325 -> 8.33, ht = Σ bases = 16.66 (D-GAP-01).
    const original = await seedIssued(orgId, CR01_LINES);
    expect(original.vatSnapshot?.ht).toBe("16.66");

    const cn = await credit.createCreditNote(orgId, original.id);

    expect(cn.vatSnapshot?.ht).toBe("-16.66");
    expect(cn.vatSnapshot?.ttc).toBe("-18.79");
    expect(cn.htTotal).toBe("-16.66");
    // Annulation au centime : facture + avoir = 0 sur HT, TVA et TTC.
    expect(new Decimal(cn.htTotal ?? 0).plus(original.htTotal ?? 0).toFixed(2)).toBe("0.00");
    expect(new Decimal(cn.vatTotal ?? 0).plus(original.vatTotal ?? 0).toFixed(2)).toBe("0.00");
    expect(new Decimal(cn.ttcTotal ?? 0).plus(original.ttcTotal ?? 0).toFixed(2)).toBe("0.00");
  });

  it("snapshot antérieur au correctif CR-01 (HT 16.67 / TTC 18.80) : l'avoir est la négation exacte du snapshot figé", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId, CR01_LINES);

    // Simule une facture émise AVANT le correctif : HT/TTC arrondis sur la somme exacte (16.67 / 18.80),
    // bases par taux inchangées (8.33 + 8.33) — même forçage que invoices-facturx.spec.ts.
    const row = (await basePrisma.invoice.findUnique({ where: { id: original.id } })) as {
      vatSnapshot: Record<string, unknown>;
    };
    await basePrisma.invoice.update({
      where: { id: original.id },
      data: {
        vatSnapshot: { ...row.vatSnapshot, ht: "16.67", ttc: "18.80" },
        htTotal: "16.67",
        ttcTotal: "18.80",
      } as never,
    });

    const cn = await credit.createCreditNote(orgId, original.id);

    expect(cn.vatSnapshot?.ht).toBe("-16.67");
    expect(cn.vatSnapshot?.ttc).toBe("-18.80");
    expect(cn.htTotal).toBe("-16.67");
    // Colonnes Decimal Prisma : toString() sans zéro final (convention existante, cf. "-60" plus haut).
    expect(cn.ttcTotal).toBe("-18.8");
    expect(cn.vatTotal).toBe("-2.13");
    // tva[] négaté par taux, ordre croissant conservé (5.5 puis 20), bases et montants exacts.
    expect(cn.vatSnapshot?.tva).toEqual([
      { rate: 5.5, amount: "-0.46", base: "-8.33" },
      { rate: 20, amount: "-1.67", base: "-8.33" },
    ]);
    expect(cn.vatSnapshot?.regime).toBe("NORMAL");
    expect(cn.vatSnapshot?.legalMention).toBeNull();
    // Le snapshot de l'original n'est jamais touché par l'émission de l'avoir.
    const still = (await basePrisma.invoice.findUnique({ where: { id: original.id } })) as {
      htTotal: { toString(): string } | null;
    };
    expect(still.htTotal?.toString()).toBe("16.67");
  });

  it("la facture d'origine reste ISSUED et son invoiceNumber intact (immuable après avoir)", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId);
    const originalNumber = original.invoiceNumber;

    await credit.createCreditNote(orgId, original.id);

    const still = (await forOrg(orgId).invoice.findFirst({ where: { id: original.id } })) as {
      status: string;
      invoiceNumber: string | null;
    };
    expect(still.status).toBe("ISSUED");
    expect(still.invoiceNumber).toBe(originalNumber);
  });

  it("avoir contre un DRAFT (non émis) -> ForbiddenException (403)", async () => {
    const orgId = await seedOrg("NORMAL");
    const draft = await invoicing.createDraft(orgId, "user", { freeLines: [line("50.00")] });

    await expect(credit.createCreditNote(orgId, draft.id)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("avoir contre la facture d'une AUTRE org -> NotFoundException (404)", async () => {
    const orgA = await seedOrg("NORMAL");
    const orgB = await seedOrg("NORMAL");
    const original = await seedIssued(orgA);

    await expect(credit.createCreditNote(orgB, original.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  const avCounter = async (orgId: string): Promise<number> => {
    const row = await basePrisma.invoiceCounter.findFirst({ where: { orgId, series: "AV" } });
    return row?.last ?? 0;
  };

  it("avoir sur un avoir -> ConflictException, aucun numéro AV consommé (D-17)", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId);
    const cn = await credit.createCreditNote(orgId, original.id);
    const before = await avCounter(orgId);

    await expect(credit.createCreditNote(orgId, cn.id)).rejects.toBeInstanceOf(ConflictException);
    expect(await avCounter(orgId)).toBe(before);
  });

  it("second avoir pour la même facture -> ConflictException, compteur AV inchangé (D-17)", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId);
    await credit.createCreditNote(orgId, original.id);
    const before = await avCounter(orgId);

    await expect(credit.createCreditNote(orgId, original.id)).rejects.toBeInstanceOf(ConflictException);
    expect(await avCounter(orgId)).toBe(before);
    expect(await basePrisma.invoice.count({ where: { orgId, correctedInvoiceId: original.id } })).toBe(1);
  });

  it("deux avoirs concurrents sur la même facture -> un seul gagne, un seul numéro AV (T-6-08)", async () => {
    const orgId = await seedOrg("NORMAL");
    const original = await seedIssued(orgId);

    const results = await Promise.allSettled([
      credit.createCreditNote(orgId, original.id),
      credit.createCreditNote(orgId, original.id),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(await basePrisma.invoice.count({ where: { orgId, correctedInvoiceId: original.id } })).toBe(1);
    expect(await avCounter(orgId)).toBe(1);
  });

  describe("v1.3 P2 : héritage catégorie/livraison et garde légale (D-06, D-14, LEGAL-04)", () => {
    const DELIVERY = { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "FR" };

    const creditNoteCount = (orgId: string): Promise<number> =>
      basePrisma.invoice.count({ where: { orgId, docType: "CREDIT_NOTE" } });

    async function catchBody(promise: Promise<unknown>): Promise<Record<string, unknown>> {
      const err = await promise.then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(BadRequestException);
      return (err as BadRequestException).getResponse() as Record<string, unknown>;
    }

    it("l'avoir hérite de la catégorie et de l'adresse de livraison de l'original (D-06)", async () => {
      const orgId = await seedOrg("NORMAL");
      const draft = await invoicing.createDraft(orgId, "user", { freeLines: [line("50.00")], clientOrgId: clientOf.get(orgId) });
      await invoicing.updateDraft(orgId, draft.id, { operationCategory: "GOODS", deliveryAddress: DELIVERY });
      const original = await issue.issueInvoice(orgId, draft.id);

      const cn = await credit.createCreditNote(orgId, original.id);

      expect(cn.operationCategory).toBe("GOODS");
      expect(cn.deliveryAddress).toEqual(DELIVERY);
    });

    it("original émis avant la phase (catégorie null) : avoir créé avec catégorie null, sans 400", async () => {
      const orgId = await seedOrg("NORMAL");
      const original = await seedIssued(orgId);
      await basePrisma.invoice.update({ where: { id: original.id }, data: { operationCategory: null } as never });

      const cn = await credit.createCreditNote(orgId, original.id);

      expect(cn.operationCategory).toBeNull();
      expect(cn.deliveryAddress).toBeNull();
    });

    it("SIRET vendeur invalide -> 400 LEGAL_IDENTITY_INCOMPLETE, aucun avoir ni numéro AV consommé", async () => {
      const orgId = await seedOrg("NORMAL");
      const original = await seedIssued(orgId);
      await basePrisma.organization.update({ where: { id: orgId }, data: { siret: "552100554" } as never });

      const body = await catchBody(credit.createCreditNote(orgId, original.id));

      expect(body).toMatchObject({
        statusCode: 400,
        code: "LEGAL_IDENTITY_INCOMPLETE",
        missing: [{ scope: "seller", field: "siret" }],
      });
      expect(await creditNoteCount(orgId)).toBe(0);
      expect(await avCounter(orgId)).toBe(0);

      // Après correction, l'avoir reçoit AV-YYYY-0001 : aucun trou dans la série.
      await basePrisma.organization.update({ where: { id: orgId }, data: { siret: "55210055400005" } as never });
      const cn = await credit.createCreditNote(orgId, original.id);
      expect(cn.invoiceNumber).toBe(`AV-${parisYear(new Date())}-0001`);
    });

    it("client public avec SIREN à 9 chiffres -> 400, missing [{buyer, siret}]", async () => {
      const orgId = await seedOrg("NORMAL");
      const original = await seedIssued(orgId);
      await forOrg(orgId).clientOrg.update({
        where: { id: clientOf.get(orgId)! },
        data: { isPublicEntity: true } as never,
      });

      const body = await catchBody(credit.createCreditNote(orgId, original.id));

      expect(body).toMatchObject({ code: "LEGAL_IDENTITY_INCOMPLETE", missing: [{ scope: "buyer", field: "siret" }] });
      expect(await creditNoteCount(orgId)).toBe(0);
    });

    // La mention imprimée sur l'avoir suit celle de l'original (même règle D-09 que le PDF).
    async function expectSameDebitsMention(
      original: Awaited<ReturnType<typeof seedIssued>>,
      cn: Awaited<ReturnType<typeof credit.createCreditNote>>,
    ): Promise<void> {
      const { toInvoicePdfInput } = await import("./invoice-pdf.service");
      expect(toInvoicePdfInput(cn).vatOnDebitsApplies).toBe(toInvoicePdfInput(original).vatOnDebitsApplies);
    }

    it("CR-01 : option débits activée APRÈS l'original -> l'avoir garde l'absence de l'option de l'original", async () => {
      const orgId = await seedOrg("NORMAL");
      const original = await seedIssued(orgId);
      expect((original.sellerSnapshot as { vatOnDebits?: boolean }).vatOnDebits).toBe(false);
      await basePrisma.organization.update({ where: { id: orgId }, data: { vatOnDebits: true } as never });

      const cn = await credit.createCreditNote(orgId, original.id);

      expect((cn.sellerSnapshot as { vatOnDebits?: boolean }).vatOnDebits).toBe(false);
      await expectSameDebitsMention(original, cn);
    });

    it("CR-01 : option débits désactivée APRÈS l'original -> l'avoir garde l'option de l'original", async () => {
      const orgId = await seedOrg("NORMAL");
      await basePrisma.organization.update({ where: { id: orgId }, data: { vatOnDebits: true } as never });
      const original = await seedIssued(orgId);
      expect((original.sellerSnapshot as { vatOnDebits?: boolean }).vatOnDebits).toBe(true);
      await basePrisma.organization.update({ where: { id: orgId }, data: { vatOnDebits: false } as never });

      const cn = await credit.createCreditNote(orgId, original.id);

      expect((cn.sellerSnapshot as { vatOnDebits?: boolean }).vatOnDebits).toBe(true);
      await expectSameDebitsMention(original, cn);
    });

    it("les contrôles existants gardent la priorité sur l'identité incomplète (403, 404, 409)", async () => {
      const orgId = await seedOrg("NORMAL");
      const draft = await invoicing.createDraft(orgId, "user", { freeLines: [line("50.00")] });
      const original = await seedIssued(orgId);
      const cn = await credit.createCreditNote(orgId, original.id);
      const other = await seedIssued(orgId);
      const otherOrg = await seedOrg("NORMAL");
      await basePrisma.organization.update({ where: { id: orgId }, data: { siret: null } as never });

      await expect(credit.createCreditNote(orgId, draft.id)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(credit.createCreditNote(orgId, cn.id)).rejects.toBeInstanceOf(ConflictException);
      await expect(credit.createCreditNote(orgId, original.id)).rejects.toBeInstanceOf(ConflictException);
      await expect(credit.createCreditNote(otherOrg, other.id)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("D-12 — l'avoir libère le temps", () => {
    // Projet signé minimal + saisies APPROVED billables (le claim exige un projet, D-10).
    async function seedProjectWithEntries(count: number): Promise<{ orgId: string; projectId: string; entryIds: string[] }> {
      const orgId = await seedOrg("NORMAL");
      const contact = await forOrg(orgId).contact.create({ data: { name: "Client", email: `${orgId}@d12.test` } as never });
      const deal = await forOrg(orgId).deal.create({
        data: { title: "Deal", contactId: (contact as { id: string }).id, status: "WON" } as never,
      });
      const proposal = await forOrg(orgId).proposal.create({
        data: {
          dealId: (deal as { id: string }).id,
          title: "Prop",
          bodyJson: { type: "doc", content: [] },
          status: "SIGNED",
        } as never,
      });
      const project = await forOrg(orgId).project.create({
        data: {
          dealId: (deal as { id: string }).id,
          proposalId: (proposal as { id: string }).id,
          title: "Projet D-12",
          budgetSnapshot: { total: "0.00", currency: "EUR", signedAt: "2026-01-01T00:00:00.000Z", lines: [] },
          hourlyRate: "100.00",
        } as never,
      });
      const projectId = (project as { id: string }).id;
      const entryIds: string[] = [];
      for (let i = 0; i < count; i++) {
        entryIds.push(await seedEntry(orgId, projectId));
      }
      return { orgId, projectId, entryIds };
    }

    async function seedEntry(orgId: string, projectId: string): Promise<string> {
      const e = await forOrg(orgId).timeEntry.create({
        data: {
          projectId,
          userId: "user-D12",
          date: new Date("2026-07-01"),
          durationMinutes: 60,
          description: "Travail",
          billable: true,
          hourlyRate: "100.00",
          status: "APPROVED",
        } as never,
      });
      return (e as { id: string }).id;
    }

    async function lockOf(entryId: string): Promise<{ invoiceId: string | null; invoicedAt: Date | null }> {
      return (await basePrisma.timeEntry.findUniqueOrThrow({
        where: { id: entryId },
        select: { invoiceId: true, invoicedAt: true },
      })) as { invoiceId: string | null; invoicedAt: Date | null };
    }

    it("libère invoicedAt/invoiceId des saisies de la facture d'origine, lignes miroir timeEntryId=null", async () => {
      const { orgId, projectId, entryIds } = await seedProjectWithEntries(2);
      const draft = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: entryIds, clientOrgId: clientOf.get(orgId) });
      const original = await issue.issueInvoice(orgId, draft.id);
      for (const id of entryIds) {
        expect((await lockOf(id)).invoiceId).toBe(original.id);
      }

      const cn = await credit.createCreditNote(orgId, original.id);

      for (const id of entryIds) {
        expect(await lockOf(id)).toEqual({ invoiceId: null, invoicedAt: null });
      }
      expect(cn.lines.length).toBeGreaterThan(0);
      expect(cn.lines.every((l) => l.timeEntryId === null)).toBe(true);
    });

    it("après l'avoir, les saisies sont refacturables (nouveau brouillon les réclame)", async () => {
      const { orgId, projectId, entryIds } = await seedProjectWithEntries(2);
      const draft = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: entryIds, clientOrgId: clientOf.get(orgId) });
      const original = await issue.issueInvoice(orgId, draft.id);
      await credit.createCreditNote(orgId, original.id);

      const redraft = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: entryIds, clientOrgId: clientOf.get(orgId) });

      expect(redraft.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(2);
      for (const id of entryIds) {
        expect((await lockOf(id)).invoiceId).toBe(redraft.id);
      }
    });

    it("une saisie réclamée par une AUTRE facture de la même org n'est pas touchée", async () => {
      const { orgId, projectId, entryIds } = await seedProjectWithEntries(2);
      const [s1, s3] = entryIds;
      const draft1 = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: [s1], clientOrgId: clientOf.get(orgId) });
      const original = await issue.issueInvoice(orgId, draft1.id);
      const other = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: [s3] });
      expect((await lockOf(s3)).invoiceId).toBe(other.id);

      await credit.createCreditNote(orgId, original.id);

      expect(await lockOf(s1)).toEqual({ invoiceId: null, invoicedAt: null });
      const untouched = await lockOf(s3);
      expect(untouched.invoiceId).toBe(other.id);
      expect(untouched.invoicedAt).not.toBeNull();
    });

    it("avoir refusé (double avoir) : les saisies reréclamées ailleurs ne bougent pas (rollback)", async () => {
      const { orgId, projectId, entryIds } = await seedProjectWithEntries(1);
      const draft = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: entryIds, clientOrgId: clientOf.get(orgId) });
      const original = await issue.issueInvoice(orgId, draft.id);
      await credit.createCreditNote(orgId, original.id);
      const redraft = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: entryIds, clientOrgId: clientOf.get(orgId) });

      await expect(credit.createCreditNote(orgId, original.id)).rejects.toBeInstanceOf(ConflictException);

      expect((await lockOf(entryIds[0])).invoiceId).toBe(redraft.id);
    });

    it("avoir refusé (DRAFT) : les saisies du brouillon restent réclamées", async () => {
      const { orgId, projectId, entryIds } = await seedProjectWithEntries(1);
      const draft = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: entryIds, clientOrgId: clientOf.get(orgId) });

      await expect(credit.createCreditNote(orgId, draft.id)).rejects.toBeInstanceOf(ForbiddenException);

      expect((await lockOf(entryIds[0])).invoiceId).toBe(draft.id);
    });

    it("avoir refusé (cross-org) : les saisies de l'autre org restent réclamées", async () => {
      const { orgId, projectId, entryIds } = await seedProjectWithEntries(1);
      const draft = await invoicing.createDraft(orgId, "user", { projectId, timeEntryIds: entryIds, clientOrgId: clientOf.get(orgId) });
      const original = await issue.issueInvoice(orgId, draft.id);
      const otherOrg = await seedOrg("NORMAL");

      await expect(credit.createCreditNote(otherOrg, original.id)).rejects.toBeInstanceOf(NotFoundException);

      expect((await lockOf(entryIds[0])).invoiceId).toBe(original.id);
    });
  });

  // === Phase 3 (v1.3) : avoirs sur acompte et sur solde (D-20, D-21, BG-3) ===
  describe("avoirs d'acompte et de solde (D-20, D-21)", () => {
    let seq = 0;

    // Facture d'acompte ÉMISE (PAID) rattachée à un Payment, client complet pour passer la garde légale.
    async function seedIssuedDeposit(orgId: string) {
      const payment = await basePrisma.payment.create({
        data: {
          orgId,
          stripePaymentIntentId: `pi_p5cn_${++seq}`,
          kind: "DEPOSIT",
          status: "PAID",
          amountCents: 12000,
        },
      });
      const draft = await basePrisma.invoice.create({
        data: {
          orgId,
          clientOrgId: clientOf.get(orgId),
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
      return issue.issueInvoice(orgId, draft.id);
    }

    // Brouillon de solde qui reprend l'acompte sur deux taux.
    async function seedBalanceDraft(orgId: string, depositId: string): Promise<string> {
      const draft = await basePrisma.invoice.create({
        data: {
          orgId,
          clientOrgId: clientOf.get(orgId),
          docType: "INVOICE",
          series: "FA",
          status: "DRAFT",
          lines: {
            create: [
              { sourceType: "BUDGET", description: "Forfait", quantity: "1", unitPrice: "1000.00", vatRate: "0.2", position: 0 },
              { sourceType: "BUDGET", description: "Acompte déjà versé", quantity: "-1", unitPrice: "60.00", vatRate: "0.2", depositInvoiceId: depositId, position: 1 },
              { sourceType: "BUDGET", description: "Acompte déjà versé", quantity: "-1", unitPrice: "20.00", vatRate: "0.1", depositInvoiceId: depositId, position: 2 },
            ],
          },
        } as never,
      });
      return draft.id;
    }

    async function seedBalance(orgId: string, depositId: string) {
      return issue.issueInvoice(orgId, await seedBalanceDraft(orgId, depositId));
    }

    async function conflictBody(promise: Promise<unknown>): Promise<Record<string, unknown>> {
      const err = await promise.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      return (err as ConflictException).getResponse() as Record<string, unknown>;
    }

    it("D-20 : acompte cité par un solde émis -> 409 DEPOSIT_CITED + citedBy, aucun numéro AV", async () => {
      const orgId = await seedOrg("NORMAL");
      const deposit = await seedIssuedDeposit(orgId);
      const balance = await seedBalance(orgId, deposit.id);
      const before = await avCounter(orgId);

      const body = await conflictBody(credit.createCreditNote(orgId, deposit.id));

      expect(body).toMatchObject({
        code: "DEPOSIT_CITED",
        citedBy: [{ id: balance.id, invoiceNumber: balance.invoiceNumber }],
      });
      expect(await avCounter(orgId)).toBe(before);
      expect(await basePrisma.invoice.count({ where: { orgId, correctedInvoiceId: deposit.id } })).toBe(0);
    });

    it("D-20 (durcissement) : acompte cité par un brouillon -> 409, entrée à invoiceNumber null", async () => {
      const orgId = await seedOrg("NORMAL");
      const deposit = await seedIssuedDeposit(orgId);
      const balanceId = await seedBalanceDraft(orgId, deposit.id);

      const body = await conflictBody(credit.createCreditNote(orgId, deposit.id));

      expect(body).toMatchObject({ code: "DEPOSIT_CITED", citedBy: [{ id: balanceId, invoiceNumber: null }] });
    });

    it("D-20 : acompte cité par un solde lui-même avoiré -> l'avoir de l'acompte passe", async () => {
      const orgId = await seedOrg("NORMAL");
      const deposit = await seedIssuedDeposit(orgId);
      const balance = await seedBalance(orgId, deposit.id);
      await credit.createCreditNote(orgId, balance.id);

      const cn = await credit.createCreditNote(orgId, deposit.id);

      expect(cn.docType).toBe("CREDIT_NOTE");
      expect(cn.correctedInvoiceId).toBe(deposit.id);
    });

    it("avoir sur acompte libre : depositSnapshot recopié, aucun lien de paiement, référence à l'acompte", async () => {
      const orgId = await seedOrg("NORMAL");
      const deposit = await seedIssuedDeposit(orgId);

      const cn = await credit.createCreditNote(orgId, deposit.id);

      expect(cn.status).toBe("ISSUED");
      expect(cn.depositSnapshot).toEqual(deposit.depositSnapshot);
      expect(cn.depositPaymentId).toBeNull();
      expect(cn.priorInvoiceRefs).toEqual([
        { number: deposit.invoiceNumber, issuedAt: parisToday(new Date(deposit.issuedAt as string)) },
      ]);
    });

    it("D-21 : avoir sur solde -> lignes miroir sans colonne de lien, référence au solde, TVA = négation du snapshot", async () => {
      const orgId = await seedOrg("NORMAL");
      const deposit = await seedIssuedDeposit(orgId);
      const balance = await seedBalance(orgId, deposit.id);

      const cn = await credit.createCreditNote(orgId, balance.id);

      const rows = await basePrisma.invoiceLine.findMany({ where: { invoiceId: cn.id } });
      expect(rows).toHaveLength(3);
      for (const r of rows) {
        expect(r.depositInvoiceId).toBeNull();
        expect(r.depositPaymentId).toBeNull();
      }
      expect(cn.priorInvoiceRefs).toEqual([
        { number: balance.invoiceNumber, issuedAt: parisToday(new Date(balance.issuedAt as string)) },
      ]);
      const original = balance.vatSnapshot as { ht: string; ttc: string };
      expect(new Decimal(cn.vatSnapshot?.ht ?? 0).plus(original.ht).isZero()).toBe(true);
      expect(new Decimal(cn.vatSnapshot?.ttc ?? 0).plus(original.ttc).isZero()).toBe(true);
      // Le solde d'origine garde ses reprises : l'acompte redevient disponible par dérivation, sans écriture.
      const kept = await basePrisma.invoiceLine.count({ where: { invoiceId: balance.id, depositInvoiceId: deposit.id } });
      expect(kept).toBe(2);
    });

    it("tout avoir référence sa facture d'origine (BG-3), y compris hors acompte", async () => {
      const orgId = await seedOrg("NORMAL");
      const original = await seedIssued(orgId);

      const cn = await credit.createCreditNote(orgId, original.id);

      expect(cn.priorInvoiceRefs).toEqual([
        { number: original.invoiceNumber, issuedAt: parisToday(new Date(original.issuedAt as string)) },
      ]);
    });

    it("second avoir -> 409 CREDIT_NOTE_EXISTS, distinct de DEPOSIT_CITED", async () => {
      const orgId = await seedOrg("NORMAL");
      const deposit = await seedIssuedDeposit(orgId);
      await credit.createCreditNote(orgId, deposit.id);
      const before = await avCounter(orgId);

      const body = await conflictBody(credit.createCreditNote(orgId, deposit.id));

      expect(body).toMatchObject({ code: "CREDIT_NOTE_EXISTS" });
      expect(body.code).not.toBe("DEPOSIT_CITED");
      expect(await avCounter(orgId)).toBe(before);
    });

    it("T-3-15 : une reprise d'une AUTRE org n'est ni comptée ni divulguée dans citedBy", async () => {
      const orgA = await seedOrg("NORMAL");
      const orgB = await seedOrg("NORMAL");
      const deposit = await seedIssuedDeposit(orgA);
      // Donnée incohérente forcée : le solde de l'org B pointe vers l'acompte de l'org A.
      await seedBalanceDraft(orgB, deposit.id);

      const cn = await credit.createCreditNote(orgA, deposit.id);

      expect(cn.correctedInvoiceId).toBe(deposit.id);
    });
  });
});
