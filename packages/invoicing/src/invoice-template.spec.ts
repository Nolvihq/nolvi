import { describe, expect, it, vi } from "vitest";
import { computeVatTotals, type InvoiceDto } from "@nolvi/shared";
import { formatLegalId, renderInvoiceHtml } from "./invoice-template";
import { InvoicePdfService, toInvoicePdfInput } from "./invoice-pdf.service";

// invoice-pdf.service importe @nolvi/proposals -> @nolvi/db, qui exige DATABASE_URL à l'import (aucune connexion).
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

const vat = computeVatTotals([{ unitPrice: "100", quantity: "1", vatRate: 0.2 }], "NORMAL");
const delivery = { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "FR" };

function dto(overrides: Partial<InvoiceDto> = {}): InvoiceDto {
  return {
    id: "inv-1",
    docType: "INVOICE",
    invoiceNumber: "FA-2026-0001",
    issuedAt: "2026-07-05T09:30:00.000Z",
    dueDate: "2026-08-04T00:00:00.000Z",
    operationCategory: "SERVICES",
    deliveryAddress: null,
    depositPaymentId: null,
    depositSnapshot: null,
    priorInvoiceRefs: [],
    vatSnapshot: vat,
    sellerSnapshot: {
      name: "Nolvi SAS",
      vatNumber: "FR12912345678",
      country: "FR",
      vatRegime: "NORMAL",
      siret: "55210055400005",
      vatOnDebits: true,
      routingAddress: null,
    },
    buyerSnapshot: { name: "Client SARL", siren: "852147963", isPublicEntity: false, country: "FR" },
    lines: [{ id: "l1", description: "Conseil", quantity: "1", unitPrice: "100", vatRate: "0.2000", position: 0 }],
    ...overrides,
  } as unknown as InvoiceDto;
}

// escapeHtml encode l'apostrophe : on la normalise pour comparer le texte lisible.
const html = (d: InvoiceDto): string => renderInvoiceHtml(toInvoicePdfInput(d)).replace(/&#0?39;|&#x27;/g, "'");

describe("formatLegalId", () => {
  it("groupe SIREN et SIRET", () => {
    expect(formatLegalId("552100554")).toBe("552 100 554");
    expect(formatLegalId("55210055400005")).toBe("552 100 554 00005");
    expect(formatLegalId("123")).toBe("123");
  });
});

describe("PDF facture : mentions de la réforme", () => {
  it("facture nouvelle services + débits : identifiants, nature, mention", () => {
    const out = html(dto());
    expect(toInvoicePdfInput(dto()).vatOnDebitsApplies).toBe(true);
    expect(out).toContain("SIREN 552 100 554 · SIRET 552 100 554 00005");
    expect(out).toContain("SIREN 852 147 963");
    expect(out).toContain("Nature de l'opération : Prestation de services");
    expect(out).toContain("Option pour le paiement de la taxe d'après les débits.");
  });

  it("GOODS : pas de mention débits ; MIXED : mention et libellé mixte", () => {
    const goods = dto({ operationCategory: "GOODS" });
    expect(toInvoicePdfInput(goods).vatOnDebitsApplies).toBe(false);
    expect(html(goods)).not.toContain("paiement de la taxe");
    const mixed = html(dto({ operationCategory: "MIXED" }));
    expect(mixed).toContain("Livraison de biens et prestation de services");
    expect(mixed).toContain("paiement de la taxe");
  });

  it("le template n'applique aucune règle : booléen seul", () => {
    const base = toInvoicePdfInput(dto({ operationCategory: "GOODS" }));
    expect(renderInvoiceHtml({ ...base, vatOnDebitsApplies: true })).toContain("paiement de la taxe");
    expect(renderInvoiceHtml({ ...base, vatOnDebitsApplies: false })).not.toContain("paiement de la taxe");
  });

  it("adresse de livraison", () => {
    const out = html(dto({ deliveryAddress: delivery }));
    expect(out).toContain("Adresse de livraison");
    expect(out).toContain("3 rue du Dépôt");
    expect(out).toContain("13001 Marseille");
  });

  it("client public : SIREN et SIRET", () => {
    const out = html(
      dto({ buyerSnapshot: { name: "Mairie", siren: "73282932000009", isPublicEntity: true, country: "FR" } }),
    );
    expect(out).toContain("SIREN 732 829 320");
    expect(out).toContain("SIRET 732 829 320 00009");
  });

  it("facture v1.2 : SIREN seul, aucune mention inventée", () => {
    const out = html(
      dto({
        operationCategory: null,
        sellerSnapshot: { name: "Nolvi SAS", vatNumber: null, country: "FR", siren: "552100554" },
      }),
    );
    expect(out).toContain("SIREN 552 100 554");
    expect(out).not.toContain("Nature de");
    expect(out).not.toContain("paiement de la taxe");
    expect(out).not.toContain("SIRET");
  });

  it("WR-02 : adresses vendeur et acheteur figées, rendues dans le PDF", () => {
    const out = html(
      dto({
        sellerSnapshot: {
          name: "Nolvi SAS",
          vatNumber: "FR12912345678",
          country: "FR",
          siret: "55210055400005",
          legalStreet: "1 rue de la Paix",
          legalPostalCode: "75002",
          legalCity: "Paris",
          legalCountry: "FR",
        },
        buyerSnapshot: {
          name: "Client SARL",
          siren: "852147963",
          country: "BE",
          street: "10 avenue des Champs",
          postalCode: "1000",
          city: "Bruxelles",
        },
      }),
    );
    expect(out).toContain("1 rue de la Paix");
    expect(out).toContain("75002 Paris");
    expect(out).toContain("10 avenue des Champs");
    expect(out).toContain("1000 Bruxelles");
    expect(out).toContain("BE");
  });

  it("WR-02 : snapshots sans adresse (factures v1.2) : aucune ligne d'adresse inventée", () => {
    const input = toInvoicePdfInput(dto());
    expect(input.seller).toMatchObject({ street: null, postalCode: null, city: null });
    expect(input.buyer).toMatchObject({ street: null, postalCode: null, city: null });
    expect(html(dto())).not.toContain("null");
  });

  it("WR-02 : échappe les adresses vendeur et acheteur (XSS)", () => {
    const out = html(
      dto({
        sellerSnapshot: { name: "S", country: "FR", legalStreet: "<img src=x onerror=1>" },
        buyerSnapshot: { name: "B", siren: "852147963", country: "FR", street: "<b>x</b>" },
      }),
    );
    expect(out).toContain("&lt;img src=x onerror=1&gt;");
    expect(out).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(out).not.toContain("<img src=x");
  });

  it("IN-02 : le titre est « Avoir » pour un avoir, « Facture » sinon", () => {
    expect(html(dto({ docType: "CREDIT_NOTE", invoiceNumber: "AV-2026-0001" }))).toContain(
      '<h1 class="doc-title">Avoir</h1>',
    );
    expect(html(dto())).toContain('<h1 class="doc-title">Facture</h1>');
  });

  it("échappe l'adresse de livraison (XSS)", () => {
    const out = html(dto({ deliveryAddress: { ...delivery, street: "<script>alert(1)</script>" } }));
    expect(out).toContain("&lt;script&gt;");
    expect(out).not.toContain("<script>alert");
  });

  it("CSS inline break-inside: avoid", () => {
    expect(html(dto())).toContain("break-inside: avoid");
  });
});

describe("PDF facture : acompte et références (phase 3)", () => {
  const collectedAt = "2026-03-15T10:00:00.000Z";
  const reference = { number: "FA-2026-0001", issuedAt: "2026-03-15" };
  // Intl.NumberFormat fr-FR sépare le montant du symbole par des espaces insécables : on les normalise.
  const text = (d: InvoiceDto): string => html(d).replace(/[\u00a0\u202f]/g, " ");

  const deposit = (gapCents = 0, overrides: Partial<InvoiceDto> = {}): InvoiceDto =>
    dto({
      depositPaymentId: "pay-1",
      depositSnapshot: { collectedAt, collectedCents: 10000, gapCents },
      priorInvoiceRefs: [],
      ...overrides,
    });

  const balance = (refs = [reference]): InvoiceDto =>
    dto({
      depositPaymentId: null,
      depositSnapshot: null,
      priorInvoiceRefs: refs,
      lines: [
        { id: "l1", sourceType: "BUDGET", description: "Projet", quantity: "1", unitPrice: "1000", vatRate: "0.2000", position: 0 },
        { id: "l2", sourceType: "DEPOSIT", description: "Reprise acompte", quantity: "-1", unitPrice: "83.33", vatRate: "0.2000", position: 1 },
      ],
    } as unknown as Partial<InvoiceDto>);

  it("toInvoicePdfInput déduit le rôle, les références et les faits d'encaissement du snapshot", () => {
    const input = toInvoicePdfInput(deposit(1));
    expect(input.billingRole).toBe("DEPOSIT_PAID");
    expect(input.deposit).toEqual({ collectedAt: "2026-03-15", collectedAmount: "100.00", gapAmount: "0.01" });
    expect(input.priorInvoices).toEqual([]);
    const final = toInvoicePdfInput(balance());
    expect(final.billingRole).toBe("FINAL_AFTER_DEPOSIT");
    expect(final.priorInvoices).toEqual([reference]);
    expect(final.deposit).toBeNull();
  });

  it("acompte : titre, date d'encaissement à la place de l'échéance, Net à payer à 0,00 € après les totaux", () => {
    const out = text(deposit());
    expect(out).toContain('<h1 class="doc-title">Facture d\'acompte</h1>');
    expect(out).toContain("Acompte versé le 15 mars 2026");
    expect(out).not.toContain("Échéance");
    expect(out).toContain("Net à payer");
    expect(out).toContain("0,00 €");
    expect(out.indexOf("Net à payer")).toBeGreaterThan(out.indexOf("Total TTC"));
  });

  it("encaissement à 23 h 30 UTC un 31 décembre : affiché au 1er janvier (jour Paris)", () => {
    const out = text(
      deposit(0, { depositSnapshot: { collectedAt: "2026-12-31T23:30:00.000Z", collectedCents: 10000, gapCents: 0 } }),
    );
    expect(out).toContain("Acompte versé le 1 janvier 2027");
  });

  it("écart non nul : note d'arrondi avec l'encaissé ; écart nul : aucune note", () => {
    expect(text(deposit(1))).toContain(
      "Écart de 0,01 € entre le TTC de la facture et le montant encaissé (100,00 €) : arrondi du HT et de la TVA.",
    );
    expect(text(deposit(-2))).toContain("Écart de 0,02 € entre");
    expect(text(deposit(0))).not.toContain("Écart de");
  });

  it("solde : une ligne de références, échéance conservée", () => {
    const out = text(balance([reference, { number: "FA-2026-0002", issuedAt: "2026-04-02" }]));
    expect(out).toContain("Factures d'acompte : FA-2026-0001 du 15 mars 2026, FA-2026-0002 du 2 avril 2026");
    expect(out).toContain("Échéance");
    expect(out).not.toContain("Net à payer");
    expect(out).toContain('<h1 class="doc-title">Facture</h1>');
  });

  it("solde dont les acomptes sont historiques : aucune ligne de références", () => {
    expect(text(balance([]))).not.toContain("Factures d'acompte");
  });

  it("avoir d'acompte : titre Avoir, ni références d'acompte ni Net à payer", () => {
    const creditNote = deposit(0, {
      docType: "CREDIT_NOTE",
      invoiceNumber: "AV-2026-0001",
      depositPaymentId: null,
      priorInvoiceRefs: [reference],
    });
    const out = text(creditNote);
    expect(toInvoicePdfInput(creditNote).billingRole).toBe("DEPOSIT_CREDIT_NOTE");
    expect(out).toContain('<h1 class="doc-title">Avoir</h1>');
    expect(out).not.toContain("Factures d'acompte");
    expect(out).not.toContain("Net à payer");
    expect(out).not.toContain("Acompte versé le");
  });

  it("facture standard : aucun bloc d'acompte, échéance conservée", () => {
    const out = text(dto());
    expect(toInvoicePdfInput(dto()).billingRole).toBe("STANDARD");
    expect(out).toContain("Échéance");
    for (const label of ["Acompte", "acompte", "Net à payer", "Écart de"]) expect(out).not.toContain(label);
  });

  it("échappe un numéro de facture d'acompte contenant du HTML", () => {
    const out = html(balance([{ number: "<img src=x onerror=1>", issuedAt: "2026-03-15" }]));
    expect(out).toContain("&lt;img src=x onerror=1&gt;");
    expect(out).not.toContain("<img src=x");
  });
});

describe("PDF facture : langue figée à l'émission (I18N-01)", () => {
  const franchiseVat = computeVatTotals([{ unitPrice: "1200", quantity: "2", vatRate: 0 }], "FRANCHISE");
  // Intl en-GB sépare parfois par des espaces insécables : on les normalise pour comparer le texte lisible.
  const plain = (d: InvoiceDto): string => html(d).replace(/[\u00a0\u202f]/g, " ");

  const english = (overrides: Partial<InvoiceDto> = {}): InvoiceDto =>
    dto({
      operationCategory: "SERVICES",
      vatSnapshot: franchiseVat,
      sellerSnapshot: {
        name: "Nolvi Ltd",
        vatNumber: "FR12912345678",
        country: "FR",
        siret: "55210055400005",
        locale: "en",
      },
      buyerSnapshot: { name: "Client <b>SARL</b>", siren: "852147963", country: "FR" },
      lines: [
        { id: "l1", sourceType: "FREE", timeEntryId: null, description: "Consulting", quantity: "2", unitPrice: "1200", vatRate: "0.0000", position: 0 },
      ],
      ...overrides,
    });

  describe("références Chorus Pro (D-15)", () => {
    const withRefs = (locale?: "en") =>
      locale
        ? english({ commitmentNumber: "EJ-2026-0042", buyerSnapshot: { name: "Mairie", country: "FR", isPublicEntity: true, serviceCode: "SERV-01" } })
        : dto({ commitmentNumber: "EJ-2026-0042", buyerSnapshot: { name: "Mairie", country: "FR", isPublicEntity: true, serviceCode: "SERV-01" } });

    it("les deux lignes sont imprimées avec leurs libellés français", () => {
      const out = plain(withRefs());
      expect(out).toContain("<div>Numéro d'engagement : EJ-2026-0042</div>");
      expect(out).toContain("<div>Code service : SERV-01</div>");
    });

    it("libellés anglais sur un document anglais", () => {
      const out = plain(withRefs("en"));
      expect(out).toContain("<div>Commitment number: EJ-2026-0042</div>");
      expect(out).toContain("<div>Service code: SERV-01</div>");
    });

    it("absentes quand rien n'est saisi, ou vides, ou snapshot ancien sans serviceCode", () => {
      const none = plain(dto());
      expect(none).not.toContain("Numéro d'engagement");
      expect(none).not.toContain("Code service");
      const blank = plain(dto({ commitmentNumber: "  ", buyerSnapshot: { name: "C", country: "FR", isPublicEntity: true, serviceCode: " " } }));
      expect(blank).not.toContain("Numéro d'engagement");
      expect(blank).not.toContain("Code service");
    });

    it("CR-01 : jamais imprimées pour un acheteur non public, même avec des valeurs résiduelles", () => {
      const out = plain(
        dto({ commitmentNumber: "EJ-2026-0042", buyerSnapshot: { name: "C", country: "FR", isPublicEntity: false, serviceCode: "SERV-01" } }),
      );
      expect(out).not.toContain("Numéro d'engagement");
      expect(out).not.toContain("Code service");
    });

    it("une valeur contenant du HTML est échappée", () => {
      const out = plain(dto({ commitmentNumber: "<b>EJ</b>", buyerSnapshot: { name: "C", country: "FR", isPublicEntity: true, serviceCode: "<i>S</i>" } }));
      expect(out).toContain("&lt;b&gt;EJ&lt;/b&gt;");
      expect(out).toContain("&lt;i&gt;S&lt;/i&gt;");
      expect(out).not.toContain("<b>EJ</b>");
      expect(out).not.toContain("<i>S</i>");
    });
  });

  it("toInvoicePdfInput lit la langue du snapshot : en, et fr par défaut", () => {
    expect(toInvoicePdfInput(english()).locale).toBe("en");
    expect(toInvoicePdfInput(dto()).locale).toBe("fr");
    expect(toInvoicePdfInput(dto({ sellerSnapshot: { name: "S", country: "FR", locale: "de" } })).locale).toBe("fr");
  });

  it("facture anglaise en franchise : titre, en-têtes, dates et montants en-GB, mention anglaise", () => {
    const out = plain(english());
    expect(out).toContain('<html lang="en">');
    expect(out).toContain('<h1 class="doc-title">Invoice</h1>');
    for (const header of ["Description", "Qty", "Unit price", "VAT", "Total excl. VAT"]) {
      expect(out).toContain(`>${header}</th>`);
    }
    expect(out).toContain("Issue date: 5 July 2026");
    expect(out).toContain("Due date: 4 August 2026");
    expect(out).toContain("Nature of the operation: Provision of services");
    expect(out).toContain("€1,200.00");
    expect(out).toContain("€2,400.00");
    expect(out).toContain("Total incl. VAT");
    expect(out).toContain(">Seller<");
    expect(out).toContain(">Buyer<");
    expect(out).toContain("VAT number: FR12912345678");
    expect(out).toContain("Country: FR");
    expect(out).toContain("VAT exempt under article 293B CGI");
  });

  it("facture anglaise : aucun libellé français ni mention stockée en français", () => {
    const out = plain(english());
    for (const french of ["Facture", "Échéance", "Émise", "Qté", "Prix unit.", "Total HT", "Total TTC", "TVA non applicable", "Émetteur", "Pays"]) {
      expect(out).not.toContain(french);
    }
  });

  it("facture anglaise : valeurs stockées échappées (client avec balise)", () => {
    const out = html(english());
    expect(out).toContain("Client &lt;b&gt;SARL&lt;/b&gt;");
    expect(out).not.toContain("<b>SARL");
  });

  it("brouillon anglais : numéro « Draft »", () => {
    expect(plain(english({ invoiceNumber: null }))).toContain(">Draft<");
  });

  it("facture sans langue figée : rendu français inchangé", () => {
    const out = plain(dto({ sellerSnapshot: { name: "Nolvi SAS", country: "FR" }, vatSnapshot: franchiseVat }));
    expect(out).toContain('<html lang="fr">');
    expect(out).toContain("Émise le 5 juillet 2026");
    expect(out).toContain("TVA non applicable, art. 293 B du CGI");
    expect(out).toContain("2 400,00 €");
  });
});

describe("PDF facture : variantes anglaises (avoir, acompte, solde) et PDF absent du stockage", () => {
  const collectedAt = "2026-03-15T10:00:00.000Z";
  const reference = { number: "FA-2026-0001", issuedAt: "2026-03-15" };
  const normalize = (d: InvoiceDto): string => html(d).replace(/[\u00a0\u202f]/g, " ");
  const enSeller = { name: "Nolvi Ltd", vatNumber: "FR12912345678", country: "FR", siret: "55210055400005", locale: "en" };
  const en = (overrides: Partial<InvoiceDto> = {}): InvoiceDto => dto({ sellerSnapshot: enSeller, ...overrides });

  const deposit = (gapCents = 0, overrides: Partial<InvoiceDto> = {}): InvoiceDto =>
    en({
      depositPaymentId: "pay-1",
      depositSnapshot: { collectedAt, collectedCents: 10000, gapCents },
      priorInvoiceRefs: [],
      ...overrides,
    });

  const balance = (refs = [reference]): InvoiceDto =>
    en({
      priorInvoiceRefs: refs,
      lines: [
        { id: "l1", sourceType: "BUDGET", description: "Project", quantity: "1", unitPrice: "1000", vatRate: "0.2000", position: 0 },
        { id: "l2", sourceType: "DEPOSIT", description: "Deposit deduction", quantity: "-1", unitPrice: "83.33", vatRate: "0.2000", position: 1 },
      ],
    } as unknown as Partial<InvoiceDto>);

  it("avoir anglais : titre Credit note, échéance en anglais", () => {
    const out = normalize(en({ docType: "CREDIT_NOTE", invoiceNumber: "AV-2026-0001" }));
    expect(out).toContain('<h1 class="doc-title">Credit note</h1>');
    expect(out).toContain("Due date:");
    expect(out).not.toContain("Avoir");
  });

  it("facture d'acompte anglaise : titre, date d'encaissement, net à payer, note d'arrondi", () => {
    const out = normalize(deposit(1));
    expect(out).toContain('<h1 class="doc-title">Deposit invoice</h1>');
    expect(out).toContain("Deposit paid on 15 March 2026");
    expect(out).not.toContain("Due date");
    expect(out).toContain("Net payable");
    expect(out).toContain("€0.00");
    expect(out.indexOf("Net payable")).toBeGreaterThan(out.indexOf("Total incl. VAT"));
    expect(out).toContain(
      "Difference of €0.01 between the invoice total incl. VAT and the amount received (€100.00): rounding of the total excl. VAT and of VAT.",
    );
    for (const french of ["Acompte", "Net à payer", "Écart", "arrondi du HT"]) expect(out).not.toContain(french);
  });

  it("facture d'acompte anglaise sans écart : aucune note d'arrondi", () => {
    expect(normalize(deposit(0))).not.toContain("Difference of");
  });

  it("encaissement à 23 h 30 UTC un 31 décembre : jour Paris, mois en anglais", () => {
    const out = normalize(
      deposit(0, { depositSnapshot: { collectedAt: "2026-12-31T23:30:00.000Z", collectedCents: 10000, gapCents: 0 } }),
    );
    expect(out).toContain("Deposit paid on 1 January 2027");
  });

  it("solde anglais : références d'acompte datées en anglais, échéance conservée", () => {
    const out = normalize(balance([reference, { number: "FA-2026-0002", issuedAt: "2026-04-02" }]));
    expect(out).toContain("Deposit invoices: FA-2026-0001 dated 15 March 2026, FA-2026-0002 dated 2 April 2026");
    expect(out).toContain("Due date:");
    expect(out).not.toContain("Net payable");
    expect(out).toContain('<h1 class="doc-title">Invoice</h1>');
  });

  it("solde anglais : un numéro d'acompte contenant du HTML reste échappé", () => {
    const out = html(balance([{ number: "<img src=x onerror=1>", issuedAt: "2026-03-15" }]));
    expect(out).toContain("&lt;img src=x onerror=1&gt;");
    expect(out).not.toContain("<img src=x");
  });

  describe("getOrRender", () => {
    const render = async (invoice: InvoiceDto): Promise<string> => {
      let rendered = "";
      const pdf = {
        renderHtmlPdf: vi.fn(async (htmlDoc: string) => {
          rendered = htmlDoc;
          return Buffer.from("%PDF");
        }),
      };
      const storage = {
        getInvoicePdf: vi.fn(async () => {
          throw new Error("NoSuchKey");
        }),
        putInvoicePdf: vi.fn(async () => "key"),
      };
      const service = new InvoicePdfService(pdf as never, storage as never);
      await service.getOrRender("org-1", invoice);
      expect(storage.putInvoicePdf).toHaveBeenCalledOnce();
      return rendered;
    };

    it("objet absent : re-rendu dans la langue figée du snapshot", async () => {
      const out = await render(en());
      expect(out).toContain('<html lang="en">');
      expect(out).toContain('<h1 class="doc-title">Invoice</h1>');
    });

    it("objet absent, snapshot sans langue : re-rendu en français", async () => {
      const out = await render(dto());
      expect(out).toContain('<html lang="fr">');
      expect(out).toContain('<h1 class="doc-title">Facture</h1>');
    });

    it("objet présent : renvoyé tel quel, jamais re-rendu", async () => {
      const stored = Buffer.from("%PDF-stocké");
      const pdf = { renderHtmlPdf: vi.fn() };
      const storage = { getInvoicePdf: vi.fn(async () => stored), putInvoicePdf: vi.fn() };
      const service = new InvoicePdfService(pdf as never, storage as never);
      await expect(service.getOrRender("org-1", en())).resolves.toBe(stored);
      expect(pdf.renderHtmlPdf).not.toHaveBeenCalled();
      expect(storage.putInvoicePdf).not.toHaveBeenCalled();
    });
  });
});

describe("PDF facture : mentions de paiement du Code de commerce (D-17)", () => {
  const normalize = (d: InvoiceDto): string => html(d).replace(/[\u00a0\u202f]/g, " ");
  const FR = [
    "En cas de retard de paiement, pénalités au taux de trois fois le taux d'intérêt légal.",
    "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 €.",
    "Pas d'escompte pour paiement anticipé.",
  ];
  const EN = [
    "In case of late payment, penalties at three times the legal interest rate.",
    "Flat-rate indemnity for recovery costs in case of late payment: €40.",
    "No discount for early payment.",
  ];
  const enSeller = { name: "Nolvi Ltd", vatNumber: "FR12912345678", country: "FR", siret: "55210055400005", locale: "en" };
  const paidDeposit = (overrides: Partial<InvoiceDto> = {}): InvoiceDto =>
    dto({
      depositPaymentId: "pay-1",
      depositSnapshot: { collectedAt: "2026-03-15T10:00:00.000Z", collectedCents: 10000, gapCents: 0 },
      priorInvoiceRefs: [],
      ...overrides,
    });

  it("facture standard française : les trois mentions", () => {
    const out = normalize(dto());
    for (const mention of FR) expect(out).toContain(mention);
  });

  it("facture standard anglaise : les trois mentions en anglais, aucune en français", () => {
    const out = normalize(dto({ sellerSnapshot: enSeller }));
    for (const mention of EN) expect(out).toContain(mention);
    for (const mention of FR) expect(out).not.toContain(mention);
  });

  it.each([
    ["française", {}],
    ["anglaise", { sellerSnapshot: enSeller }],
  ])("facture d'acompte encaissée %s : aucune mention", (_label, overrides) => {
    const out = normalize(paidDeposit(overrides as Partial<InvoiceDto>));
    expect(toInvoicePdfInput(paidDeposit()).billingRole).toBe("DEPOSIT_PAID");
    for (const mention of [...FR, ...EN]) expect(out).not.toContain(mention);
  });

  it.each([
    ["française", {}],
    ["anglaise", { sellerSnapshot: enSeller }],
  ])("avoir %s : aucune mention", (_label, overrides) => {
    const out = normalize(dto({ docType: "CREDIT_NOTE", invoiceNumber: "AV-2026-0001", ...overrides } as Partial<InvoiceDto>));
    for (const mention of [...FR, ...EN]) expect(out).not.toContain(mention);
  });

  it("les mentions passent par escapeHtml : l'apostrophe est encodée dans le HTML brut", () => {
    const raw = renderInvoiceHtml(toInvoicePdfInput(dto()));
    expect(raw).toMatch(/<p class="legal-mention">Pas d(&#0?39;|&#x27;)escompte pour paiement anticipé\.<\/p>/);
    expect(raw).not.toContain("Pas d'escompte");
  });
});
