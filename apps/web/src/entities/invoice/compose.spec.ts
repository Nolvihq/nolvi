import { describe, expect, it } from "vitest";
import type { DepositRef, InvoiceLineDto, InvoiceListItemDto } from "@kessel/shared";
import {
  alignFreeLineVatRates,
  buildCreateInvoiceInput,
  canEditFreeLineVatRate,
  isFreeLineVatRateUnknown,
  canEditLineVatRate,
  changedLineVatRates,
  countIgnoredTimeEntries,
  countZeroAmountEntries,
  findBudgetInvoice,
  depositCheckedByDefault,
  depositRefKey,
  hasDepositDeductionLines,
  hasLegacyDeductionLines,
  isZeroAmount,
  resolveDepositChecked,
  defaultVatRate,
  orgDefaultVatRate,
  estimateLineHt,
  freeLineDraftsFromInvoice,
  freeLinesEqual,
  hasSelection,
  SELECTION_REQUIRED_MESSAGE,
  sumMinutes,
  validateFreeLine,
  type ComposeSelection,
  type FreeLineDraft,
} from "./compose";

let seq = 0;
const line = (over: Partial<FreeLineDraft> = {}): FreeLineDraft => ({
  key: `k${++seq}`,
  description: "Prestation",
  quantity: "1,5",
  unitPrice: "12,50",
  vatRate: 0.2,
  vatTouched: false,
  ...over,
});
const sel = (over: Partial<ComposeSelection> = {}): ComposeSelection => ({
  projectId: "p",
  clientOrgId: "c",
  includeBudget: false,
  timeEntryIds: [],
  freeLines: [],
  depositRefs: [],
  ...over,
});

describe("validateFreeLine", () => {
  it("description vide", () => {
    expect(validateFreeLine({ description: "", quantity: "1", unitPrice: "10" })).toEqual({
      description: "Description requise.",
    });
  });
  it("quantité 0, texte ou plus de 4 décimales invalide", () => {
    for (const quantity of ["0", "abc", "1.23456", ""]) {
      expect(validateFreeLine({ description: "x", quantity, unitPrice: "10" }).quantity).toBe("Quantité invalide.");
    }
  });
  it("quantité avec virgule valide", () => {
    expect(validateFreeLine({ description: "x", quantity: "1,5", unitPrice: "10" })).toEqual({});
  });
  it("prix négatif ou texte invalide, virgule valide", () => {
    expect(validateFreeLine({ description: "x", quantity: "1", unitPrice: "-1" }).unitPrice).toBe("Prix invalide.");
    expect(validateFreeLine({ description: "x", quantity: "1", unitPrice: "x" }).unitPrice).toBe("Prix invalide.");
    expect(validateFreeLine({ description: "x", quantity: "1", unitPrice: "12,50" })).toEqual({});
  });
  it("prix à 0 accepté", () => {
    expect(validateFreeLine({ description: "x", quantity: "1", unitPrice: "0" })).toEqual({});
  });
});

describe("buildCreateInvoiceInput", () => {
  it("envoie exactement la sélection", () => {
    const out = buildCreateInvoiceInput(
      sel({ includeBudget: true, timeEntryIds: ["t1"], freeLines: [line({ description: "Prestation" })] }),
    );
    expect(out).toEqual({
      projectId: "p",
      clientOrgId: "c",
      budgetLines: true,
      timeEntryIds: ["t1"],
      freeLines: [
        { sourceType: "FREE", description: "Prestation", quantity: "1.5", unitPrice: "12.50", vatRate: 0.2, position: 0 },
      ],
    });
  });
  it("sans projet : pas de budgetLines même si includeBudget", () => {
    const out = buildCreateInvoiceInput(sel({ projectId: null, includeBudget: true, freeLines: [line()] }));
    expect(out).not.toHaveProperty("budgetLines");
    expect(out).not.toHaveProperty("projectId");
  });
  it("saisies vides : clé absente", () => {
    expect(buildCreateInvoiceInput(sel({ includeBudget: true }))).not.toHaveProperty("timeEntryIds");
  });
  it("échéance transmise", () => {
    expect(buildCreateInvoiceInput(sel({ dueDate: "2026-11-30" })).dueDate).toBe("2026-11-30");
  });
  it("positions séquentielles", () => {
    const out = buildCreateInvoiceInput(sel({ freeLines: [line(), line(), line()] }));
    expect(out.freeLines?.map((l) => l.position)).toEqual([0, 1, 2]);
  });
});

describe("hasSelection", () => {
  it("faux sans rien", () => {
    expect(hasSelection(sel())).toBe(false);
    expect(SELECTION_REQUIRED_MESSAGE).toBe("Sélectionnez au moins une ligne, une saisie ou ajoutez une ligne libre.");
  });
  it("vrai avec budget, saisie ou ligne libre", () => {
    expect(hasSelection(sel({ includeBudget: true }))).toBe(true);
    expect(hasSelection(sel({ timeEntryIds: ["a"] }))).toBe(true);
    expect(hasSelection(sel({ freeLines: [line()] }))).toBe(true);
  });
  it("budget coché sans projet ne compte pas", () => {
    expect(hasSelection(sel({ projectId: null, includeBudget: true }))).toBe(false);
  });
});

describe("countIgnoredTimeEntries (D-03)", () => {
  it("compte les saisies absentes de la facture créée", () => {
    expect(countIgnoredTimeEntries(["a", "b", "c"], { lines: [{ timeEntryId: "a" }, { timeEntryId: null }] })).toBe(2);
  });
  it("zéro quand tout est facturé", () => {
    expect(countIgnoredTimeEntries(["a"], { lines: [{ timeEntryId: "a" }] })).toBe(0);
  });
});

describe("estimateLineHt", () => {
  it("calcule en centimes entiers", () => {
    expect(estimateLineHt("1,5", "10")).toBe("15.00");
    expect(estimateLineHt("0.0833", "100")).toBe("8.33");
    expect(estimateLineHt("3", "0.1")).toBe("0.30");
  });
  it("arrondit half-up", () => {
    expect(estimateLineHt("0.5", "0.01")).toBe("0.01");
  });
  it("entrée invalide -> null", () => {
    expect(estimateLineHt("abc", "10")).toBeNull();
    expect(estimateLineHt("1", "-2")).toBeNull();
  });
});

describe("defaultVatRate / sumMinutes", () => {
  it("franchise -> 0, sinon 20 %", () => {
    expect(defaultVatRate("FRANCHISE")).toBe(0);
    expect(defaultVatRate("NORMAL")).toBe(0.2);
    expect(defaultVatRate(null)).toBe(0.2);
  });
  it("somme des minutes", () => {
    expect(sumMinutes([{ durationMinutes: 30 }, { durationMinutes: 45 }])).toBe(75);
  });
});

describe("freeLineDraftsFromInvoice", () => {
  const line = (over: Partial<InvoiceLineDto>): InvoiceLineDto => ({
    id: "l",
    sourceType: "FREE",
    timeEntryId: null,
    description: "d",
    quantity: "1.0000",
    unitPrice: "100.0000",
    vatRate: "0.2000",
    position: 0,
    ...over,
  });

  it("ne garde que les lignes FREE, triées, décimales normalisées", () => {
    const drafts = freeLineDraftsFromInvoice([
      line({ id: "b", position: 2, quantity: "1.5000", unitPrice: "9.9000", vatRate: "0.0550" }),
      line({ id: "t", sourceType: "TIME", position: 0 }),
      line({ id: "a", position: 1 }),
    ]);
    expect(drafts).toEqual([
      { key: "a", description: "d", quantity: "1", unitPrice: "100.00", vatRate: 0.2, vatTouched: true },
      { key: "b", description: "d", quantity: "1.5", unitPrice: "9.90", vatRate: 0.055, vatTouched: true },
    ]);
  });

  it("freeLinesEqual ignore les clés et détecte une modification", () => {
    const a = freeLineDraftsFromInvoice([line({ id: "a" })]);
    const b = [{ ...a[0], key: "other" }];
    expect(freeLinesEqual(a, b)).toBe(true);
    expect(freeLinesEqual(a, [{ ...a[0], unitPrice: "101.00" }])).toBe(false);
    expect(freeLinesEqual(a, [])).toBe(false);
  });
});

const dto = (over: Partial<InvoiceLineDto> = {}): InvoiceLineDto => ({
  id: `l${++seq}`,
  sourceType: "TIME",
  timeEntryId: null,
  description: "d",
  quantity: "1",
  unitPrice: "10.00",
  vatRate: "0.2000",
  position: 0,
  ...over,
});

const listItem = (over: Partial<InvoiceListItemDto> = {}): InvoiceListItemDto => ({
  id: `i${++seq}`,
  status: "DRAFT",
  docType: "INVOICE",
  series: "FA",
  invoiceNumber: null,
  issuedAt: null,
  dueDate: null,
  htTotal: null,
  vatTotal: null,
  ttcTotal: null,
  currency: "EUR",
  overdue: false,
  lastReminderAt: null,
  reminderCount: 0,
  facturxStatus: null,
  facturxError: null,
  createdAt: "2026-10-01T08:00:00Z",
  clientOrgId: null,
  clientName: null,
  projectId: "p",
  projectTitle: null,
  correctedInvoiceId: null,
  hasCreditNote: false,
  hasBudgetLines: true,
  isDeposit: false,
  ...over,
});

describe("defaultVatRate suit le taux org (D-07, D-08)", () => {
  it("NORMAL avec taux org", () => {
    expect(defaultVatRate("NORMAL", "0.0550")).toBe(0.055);
  });
  it("FRANCHISE et INTRACOM : 0", () => {
    expect(defaultVatRate("FRANCHISE", "0.2")).toBe(0);
    expect(defaultVatRate("INTRACOM", "0.2")).toBe(0);
  });
  it("NORMAL sans taux org : 0.2", () => {
    expect(defaultVatRate("NORMAL", undefined)).toBe(0.2);
    expect(defaultVatRate(null)).toBe(0.2);
  });
});

describe("orgDefaultVatRate : taux par défaut des lignes libres de la composition (D-07, D-08, CR-02)", () => {
  it("NORMAL avec taux org 10 %", () => {
    expect(orgDefaultVatRate({ vatRegime: "NORMAL", defaultVatRate: "0.1000" })).toBe(0.1);
  });
  it("NORMAL avec taux org 5,5 %", () => {
    expect(orgDefaultVatRate({ vatRegime: "NORMAL", defaultVatRate: "0.0550" })).toBe(0.055);
  });
  it("FRANCHISE et INTRACOM : 0 quel que soit le taux org", () => {
    expect(orgDefaultVatRate({ vatRegime: "FRANCHISE", defaultVatRate: "0.1000" })).toBe(0);
    expect(orgDefaultVatRate({ vatRegime: "INTRACOM", defaultVatRate: "0.1000" })).toBe(0);
  });
  it("régime non renseigné : taux org appliqué", () => {
    expect(orgDefaultVatRate({ vatRegime: null, defaultVatRate: "0.1000" })).toBe(0.1);
  });
  it("identité légale en chargement : sélecteur verrouillé, taux provisoire réaligné à l'arrivée (D-22)", () => {
    expect(canEditFreeLineVatRate(undefined)).toBe(false);
    const provisional = [line({ description: "Conseil", unitPrice: "100", vatRate: orgDefaultVatRate(undefined) })];
    const aligned = alignFreeLineVatRates(
      provisional,
      orgDefaultVatRate({ vatRegime: "NORMAL", defaultVatRate: "0.1000" }),
    );
    expect(aligned[0].vatRate).toBe(0.1);
  });
});

describe("canEditFreeLineVatRate : sélecteur TVA des lignes libres (D-20)", () => {
  it("NORMAL : éditable", () => {
    expect(canEditFreeLineVatRate({ vatRegime: "NORMAL", defaultVatRate: "0.1000" })).toBe(true);
  });
  it("FRANCHISE et INTRACOM : verrouillé", () => {
    expect(canEditFreeLineVatRate({ vatRegime: "FRANCHISE" })).toBe(false);
    expect(canEditFreeLineVatRate({ vatRegime: "INTRACOM" })).toBe(false);
  });
  it("identité en chargement : verrouillé", () => {
    expect(canEditFreeLineVatRate(undefined)).toBe(false);
  });
  it("identité absente ou régime non renseigné : éditable", () => {
    expect(canEditFreeLineVatRate(null)).toBe(true);
    expect(canEditFreeLineVatRate({ vatRegime: null })).toBe(true);
  });
});

describe("alignFreeLineVatRates : le taux suit l'org tant que le champ TVA n'est pas touché (WR-02, D-22)", () => {
  it("ligne non touchée déjà décrite et chiffrée : suit le taux org", () => {
    const out = alignFreeLineVatRates([line({ description: "Conseil", unitPrice: "100", vatRate: 0.2 })], 0.1);
    expect(out[0].vatRate).toBe(0.1);
  });
  it("ligne touchée : taux conservé", () => {
    const out = alignFreeLineVatRates([line({ vatTouched: true, vatRate: 0.055 })], 0.1);
    expect(out[0].vatRate).toBe(0.055);
  });
  it("FRANCHISE : ligne non touchée passe à 0", () => {
    expect(alignFreeLineVatRates([line({ vatRate: 0.2 })], 0)[0].vatRate).toBe(0);
  });
  it("rien à changer : même référence", () => {
    const lines = [line({ vatRate: 0.1 }), line({ vatTouched: true, vatRate: 0.055 })];
    expect(alignFreeLineVatRates(lines, 0.1)).toBe(lines);
  });
  it("sans mutation, ordre et autres champs préservés", () => {
    const a = line({ vatRate: 0.2 });
    const b = line({ vatTouched: true, vatRate: 0.055 });
    const input = [a, b];
    const out = alignFreeLineVatRates(input, 0.1);
    expect(out).not.toBe(input);
    expect(a.vatRate).toBe(0.2);
    expect(out[0]).toEqual({ ...a, vatRate: 0.1 });
    expect(out[1]).toBe(b);
  });
});

describe("isZeroAmount / countZeroAmountEntries (D-05)", () => {
  it.each(["0.00", "0", "-0.00"])("%s est zéro", (v) => {
    expect(isZeroAmount(v)).toBe(true);
  });
  it("12.50 n'est pas zéro", () => {
    expect(isZeroAmount("12.50")).toBe(false);
  });
  it("compte les saisies à 0", () => {
    expect(countZeroAmountEntries([{ amountHt: "0.00" }, { amountHt: "5.00" }])).toBe(1);
  });
});

describe("findBudgetInvoice (D-09)", () => {
  it.each(["DRAFT", "ISSUED", "PAID"] as const)("trouve une facture %s", (status) => {
    const i = listItem({ status });
    expect(findBudgetInvoice([listItem({ hasBudgetLines: false }), i])).toBe(i);
  });
  it("ignore un avoir", () => {
    expect(findBudgetInvoice([listItem({ docType: "CREDIT_NOTE", status: "ISSUED" })])).toBeNull();
  });
  it("ignore une facture avoirée", () => {
    expect(findBudgetInvoice([listItem({ status: "ISSUED", hasCreditNote: true })])).toBeNull();
  });
  it("null si aucune", () => {
    expect(findBudgetInvoice([])).toBeNull();
  });
});

describe("lignes de déduction et taux par ligne (D-07, D-11)", () => {
  const deduction = dto({ sourceType: "BUDGET", quantity: "-1" });
  const budget = dto({ sourceType: "BUDGET", quantity: "1" });

  it("hasDepositDeductionLines", () => {
    expect(hasDepositDeductionLines([budget, deduction], "INVOICE")).toBe(true);
    expect(hasDepositDeductionLines([budget], "INVOICE")).toBe(false);
    expect(hasDepositDeductionLines([budget, deduction], "CREDIT_NOTE")).toBe(false);
  });

  it("canEditLineVatRate : TIME éditable en DRAFT NORMAL", () => {
    expect(canEditLineVatRate(dto(), "INVOICE", "DRAFT", "NORMAL", false)).toBe(true);
  });
  it("canEditLineVatRate : refus déduction, FREE, hors DRAFT, hors NORMAL", () => {
    expect(canEditLineVatRate(deduction, "INVOICE", "DRAFT", "NORMAL", true)).toBe(false);
    expect(canEditLineVatRate(dto({ sourceType: "FREE" }), "INVOICE", "DRAFT", "NORMAL", false)).toBe(false);
    expect(canEditLineVatRate(dto(), "INVOICE", "ISSUED", "NORMAL", false)).toBe(false);
    expect(canEditLineVatRate(dto(), "INVOICE", "DRAFT", "FRANCHISE", false)).toBe(false);
  });
  it("canEditLineVatRate : BUDGET verrouillé quand le brouillon porte une déduction", () => {
    expect(canEditLineVatRate(budget, "INVOICE", "DRAFT", "NORMAL", true)).toBe(false);
    expect(canEditLineVatRate(budget, "INVOICE", "DRAFT", "NORMAL", false)).toBe(true);
    expect(canEditLineVatRate(dto(), "INVOICE", "DRAFT", "NORMAL", true)).toBe(true);
  });

  it("changedLineVatRates : uniquement les taux modifiés", () => {
    const a = dto({ vatRate: "0.2000" });
    const b = dto({ vatRate: "0.1000" });
    expect(changedLineVatRates([a, b], { [a.id]: 0.1, [b.id]: 0.1 })).toEqual([{ lineId: a.id, vatRate: 0.1 }]);
    expect(changedLineVatRates([a, b], {})).toEqual([]);
  });
});

describe("isFreeLineVatRateUnknown : pas de taux 20 % implicite si l'identité légale est absente (WR-02)", () => {
  it("identité absente (chargement ou erreur) avec lignes libres : taux inconnu, envoi à bloquer", () => {
    expect(isFreeLineVatRateUnknown(undefined, [line()])).toBe(true);
  });
  it("identité absente sans ligne libre : rien à bloquer", () => {
    expect(isFreeLineVatRateUnknown(undefined, [])).toBe(false);
  });
  it("identité chargée (y compris null ou régime non renseigné) : taux connu", () => {
    expect(isFreeLineVatRateUnknown({ vatRegime: "NORMAL", defaultVatRate: "0.1000" }, [line()])).toBe(false);
    expect(isFreeLineVatRateUnknown(null, [line()])).toBe(false);
  });
});

describe("acomptes à la composition (D-09)", () => {
  const invoiceRef: DepositRef = { kind: "INVOICE", id: "inv-1" };
  const paymentRef: DepositRef = { kind: "PAYMENT", id: "pay-1" };

  it("buildCreateInvoiceInput : depositRefs absent si vide, présent sinon", () => {
    expect(buildCreateInvoiceInput(sel({ includeBudget: true }))).not.toHaveProperty("depositRefs");
    expect(buildCreateInvoiceInput(sel({ includeBudget: true, depositRefs: [invoiceRef, paymentRef] })).depositRefs).toEqual([
      invoiceRef,
      paymentRef,
    ]);
  });
  it("hasSelection : une sélection d'acompte seule ne compte pas", () => {
    expect(hasSelection(sel({ depositRefs: [invoiceRef] }))).toBe(false);
    expect(hasSelection(sel({ includeBudget: true, depositRefs: [invoiceRef] }))).toBe(true);
  });
  it("depositRefKey distingue le type et l'identifiant", () => {
    expect(depositRefKey(invoiceRef)).not.toBe(depositRefKey({ kind: "PAYMENT", id: "inv-1" }));
    expect(depositRefKey(invoiceRef)).toBe(depositRefKey({ kind: "INVOICE", id: "inv-1" }));
  });
  it("depositCheckedByDefault suit l'inclusion du budget", () => {
    expect(depositCheckedByDefault(true)).toBe(true);
    expect(depositCheckedByDefault(false)).toBe(false);
  });
  it("resolveDepositChecked : non touchée, suit includeBudget", () => {
    const touched = new Map<string, boolean>();
    expect(resolveDepositChecked(invoiceRef, true, touched)).toBe(true);
    expect(resolveDepositChecked(invoiceRef, false, touched)).toBe(false);
  });
  it("resolveDepositChecked : touchée, garde sa valeur quel que soit includeBudget", () => {
    const touched = new Map([
      [depositRefKey(invoiceRef), false],
      [depositRefKey(paymentRef), true],
    ]);
    expect(resolveDepositChecked(invoiceRef, true, touched)).toBe(false);
    expect(resolveDepositChecked(paymentRef, false, touched)).toBe(true);
  });
});

describe("reprises DEPOSIT et verrou de taux (D-07, D-18)", () => {
  const depositReprise = dto({ sourceType: "DEPOSIT", quantity: "-1" });
  const legacyReprise = dto({ sourceType: "BUDGET", quantity: "-1" });
  const budget = dto({ sourceType: "BUDGET", quantity: "1" });

  it("hasDepositDeductionLines reconnaît DEPOSIT et BUDGET négatifs", () => {
    expect(hasDepositDeductionLines([budget, depositReprise], "INVOICE")).toBe(true);
    expect(hasDepositDeductionLines([budget, legacyReprise], "INVOICE")).toBe(true);
    expect(hasDepositDeductionLines([budget], "INVOICE")).toBe(false);
  });
  it("hasLegacyDeductionLines ne reconnaît que les BUDGET négatifs", () => {
    expect(hasLegacyDeductionLines([budget, legacyReprise], "INVOICE")).toBe(true);
    expect(hasLegacyDeductionLines([budget, depositReprise], "INVOICE")).toBe(false);
    expect(hasLegacyDeductionLines([budget, legacyReprise], "CREDIT_NOTE")).toBe(false);
  });
  it("ligne BUDGET éditable avec reprises DEPOSIT, verrouillée avec lignes BUDGET négatives", () => {
    const withDeposit = [budget, depositReprise];
    const withLegacy = [budget, legacyReprise];
    expect(
      canEditLineVatRate(budget, "INVOICE", "DRAFT", "NORMAL", hasLegacyDeductionLines(withDeposit, "INVOICE")),
    ).toBe(true);
    expect(
      canEditLineVatRate(budget, "INVOICE", "DRAFT", "NORMAL", hasLegacyDeductionLines(withLegacy, "INVOICE")),
    ).toBe(false);
  });
  it("une ligne de reprise n'est jamais éditable", () => {
    expect(canEditLineVatRate(depositReprise, "INVOICE", "DRAFT", "NORMAL", false)).toBe(false);
    expect(canEditLineVatRate(legacyReprise, "INVOICE", "DRAFT", "NORMAL", false)).toBe(false);
  });
});
