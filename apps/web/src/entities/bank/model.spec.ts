import { describe, expect, it } from "vitest";
import {
  BANK_CONFIRM_BATCH_MAX,
  BankMatchKind,
  BankTransactionStatus,
  type BankConfirmBatchResultDto,
  type BankTransactionDto,
  type InvoiceListItemDto,
} from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import {
  apiErrorMessage,
  batchSummaryKey,
  batchIds,
  formatAmount,
  formatGap,
  initialSelection,
  matchLabelKey,
  openInvoiceChoices,
  rowErrorsFrom,
  statusLabelKey,
  toggleSelection,
} from "./model";

// Aides pures de l'écran Banque : sélection pré-cochée, écart, libellés, factures proposées, message d'erreur.

function credit(over: Partial<BankTransactionDto>): BankTransactionDto {
  return {
    id: "t1",
    importId: "i1",
    valueDate: "2026-12-01",
    amount: "120.00",
    currency: "EUR",
    label: "VIR FA-2026-0001",
    payerName: "Acme",
    status: BankTransactionStatus.SUGGESTED,
    matchKind: BankMatchKind.SAFE,
    gap: null,
    invoice: null,
    invoiceSettled: false,
    confirmable: true,
    decidedAt: null,
    ...over,
  };
}

function invoice(over: Partial<InvoiceListItemDto>): InvoiceListItemDto {
  return {
    id: "inv",
    status: "ISSUED",
    docType: "INVOICE",
    invoiceNumber: "FA-2026-0001",
    ttcTotal: "120.00",
    clientName: "Acme",
    hasCreditNote: false,
    ...over,
  } as InvoiceListItemDto;
}

describe("initialSelection", () => {
  it("ne coche que les correspondances sûres validables", () => {
    const items = [
      credit({ id: "safe-ok" }),
      credit({ id: "safe-locked", confirmable: false }),
      credit({ id: "review", matchKind: BankMatchKind.REVIEW }),
      credit({ id: "done", status: BankTransactionStatus.CONFIRMED }),
    ];
    expect([...initialSelection(items)]).toEqual(["safe-ok"]);
  });
});

describe("toggleSelection", () => {
  it("renvoie un nouvel ensemble sans modifier l'original", () => {
    const base = new Set(["a"]);
    const added = toggleSelection(base, "b");
    const removed = toggleSelection(added, "a");
    expect([...base]).toEqual(["a"]);
    expect([...added].sort()).toEqual(["a", "b"]);
    expect([...removed]).toEqual(["b"]);
  });
});

describe("batchIds", () => {
  it("écarte un crédit qui n'est plus sûr ou validable dans la liste rechargée", () => {
    const items = [credit({ id: "a" }), credit({ id: "b", status: BankTransactionStatus.CONFIRMED }), credit({ id: "c" })];
    expect(batchIds(new Set(["a", "b", "c"]), items)).toEqual(["a", "c"]);
  });

  it("plafonne le lot à BANK_CONFIRM_BATCH_MAX", () => {
    const items = Array.from({ length: 60 }, (_, i) => credit({ id: `t${i}` }));
    const ids = batchIds(new Set(items.map((item) => item.id)), items);
    expect(ids).toHaveLength(BANK_CONFIRM_BATCH_MAX);
  });

  it("ignore un identifiant absent de la liste", () => {
    expect(batchIds(new Set(["ghost"]), [credit({ id: "a" })])).toEqual([]);
  });
});

describe("formatGap", () => {
  it("formate l'écart en euros dans la langue active, au moment de l'appel", async () => {
    expect(formatGap("-0.16", "EUR")).toMatch(/^[-\u2212]0,16\s€$/);
    await i18n.changeLanguage("en");
    expect(formatGap("-0.16", "EUR")).toMatch(/^[-\u2212]€0\.16$/);
  });

  it("affiche le signe plus d'un écart positif", () => {
    expect(formatGap("1.50", "EUR")).toMatch(/^\+1,50\s€$/);
  });

  it("renvoie null sans écart", () => {
    expect(formatGap(null, "EUR")).toBeNull();
  });
});

describe("libellés", () => {
  const statuses = Object.values(BankTransactionStatus);
  const kinds = Object.values(BankMatchKind);

  it.each(["fr", "en"])("chaque clé de statut et de correspondance existe en %s", async (lang) => {
    await i18n.changeLanguage(lang);
    for (const status of statuses) expect(i18n.exists(statusLabelKey(status)), status).toBe(true);
    for (const kind of kinds) expect(i18n.exists(matchLabelKey(kind)), kind).toBe(true);
  });

  it("distingue sûre et à vérifier", () => {
    expect(i18n.t(matchLabelKey(BankMatchKind.SAFE))).toBe("Sûre");
    expect(i18n.t(matchLabelKey(BankMatchKind.REVIEW))).toBe("À vérifier");
  });
});

describe("openInvoiceChoices", () => {
  it("ne garde que les factures émises, sans avoir, triées par numéro", () => {
    const list = [
      invoice({ id: "z", invoiceNumber: "FA-2026-0010" }),
      invoice({ id: "draft", status: "DRAFT", invoiceNumber: null }),
      invoice({ id: "paid", status: "PAID" }),
      invoice({ id: "noted", hasCreditNote: true }),
      invoice({ id: "cn", docType: "CREDIT_NOTE", invoiceNumber: "AV-2026-0001" }),
      invoice({ id: "a", invoiceNumber: "FA-2026-0002" }),
    ];
    expect(openInvoiceChoices(list).map((choice) => choice.id)).toEqual(["a", "z"]);
  });
});

describe("apiErrorMessage", () => {
  it("lit le message traduit du corps d'une erreur d'API", () => {
    expect(apiErrorMessage(new ApiError(400, { message: "Ligne 4 : montant ambigu" }))).toBe("Ligne 4 : montant ambigu");
  });

  it("renvoie null sans message texte ou hors ApiError", () => {
    expect(apiErrorMessage(new ApiError(500, { message: ["a", "b"] }))).toBeNull();
    expect(apiErrorMessage(new ApiError(500))).toBeNull();
    expect(apiErrorMessage(new ApiError(500, { message: "" }))).toBeNull();
    expect(apiErrorMessage(new Error("boom"))).toBeNull();
  });
});

describe("formatAmount", () => {
  it("formate le crédit dans sa devise et la langue active", async () => {
    expect(formatAmount("1200.00", "EUR")).toMatch(/^1\s?200,00\s€$/);
    await i18n.changeLanguage("en");
    expect(formatAmount("1200.00", "EUR")).toBe("€1,200.00");
  });
});

const MIXED: BankConfirmBatchResultDto = {
  confirmed: 2,
  failed: 1,
  results: [
    { id: "a", ok: true, invoiceId: "inv-a" },
    { id: "b", ok: false, errorKey: "api.banking.already_paid", message: "Facture déjà payée" },
    { id: "c", ok: true, invoiceId: "inv-c" },
  ],
};

describe("batchSummaryKey", () => {
  it("annonce un lot complet quand rien n'a échoué", () => {
    expect(batchSummaryKey({ confirmed: 3, failed: 0, results: [] })).toBe("banking:batch.done");
  });

  it("annonce un lot partiel dès qu'un crédit est refusé", () => {
    expect(batchSummaryKey(MIXED)).toBe("banking:batch.partial");
  });

  it.each(["fr", "en"])("les deux clés existent en %s", async (lang) => {
    await i18n.changeLanguage(lang);
    expect(i18n.exists("banking:batch.done", { count: 2 })).toBe(true);
    expect(i18n.exists("banking:batch.partial")).toBe(true);
  });
});

describe("rowErrorsFrom", () => {
  it("associe chaque refus à son crédit et omet les succès", () => {
    expect(rowErrorsFrom(MIXED)).toEqual({ b: "Facture déjà payée" });
  });

  it("renvoie un objet vide sans refus", () => {
    expect(rowErrorsFrom({ confirmed: 1, failed: 0, results: [{ id: "a", ok: true, invoiceId: "x" }] })).toEqual({});
  });
});
