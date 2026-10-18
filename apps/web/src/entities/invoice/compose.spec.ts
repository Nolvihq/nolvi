import { describe, expect, it } from "vitest";
import type { InvoiceLineDto } from "@kessel/shared";
import {
  buildCreateInvoiceInput,
  countIgnoredTimeEntries,
  defaultVatRate,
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
  ...over,
});
const sel = (over: Partial<ComposeSelection> = {}): ComposeSelection => ({
  projectId: "p",
  clientOrgId: "c",
  includeBudget: false,
  timeEntryIds: [],
  freeLines: [],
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
      { key: "a", description: "d", quantity: "1", unitPrice: "100.00", vatRate: 0.2 },
      { key: "b", description: "d", quantity: "1.5", unitPrice: "9.90", vatRate: 0.055 },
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
