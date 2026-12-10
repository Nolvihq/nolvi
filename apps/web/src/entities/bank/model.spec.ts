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
  EMPTY_SELECTION,
  syncSelection,
  choicesForCurrency,
  choiceLabel,
  confirmTarget,
  type BankSelection,
  type InvoiceChoice,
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
    currency: "EUR",
    ...over,
  } as InvoiceListItemDto;
}

describe("syncSelection", () => {
  it("pré-coche seulement les correspondances sûres validables", () => {
    const items = [
      credit({ id: "safe-ok" }),
      credit({ id: "safe-locked", confirmable: false }),
      credit({ id: "review", matchKind: BankMatchKind.REVIEW }),
      credit({ id: "done", status: BankTransactionStatus.CONFIRMED }),
    ];
    expect([...syncSelection(EMPTY_SELECTION, items).checked]).toEqual(["safe-ok"]);
  });

  it("garde une case décochée par le propriétaire après un rechargement", () => {
    const items = [credit({ id: "a" }), credit({ id: "b" })];
    const first = syncSelection(EMPTY_SELECTION, items);
    const unticked = toggleSelection(first, "a");
    const reloaded = syncSelection(unticked, [...items]);
    expect([...reloaded.checked]).toEqual(["b"]);
  });

  it("garde une case cochée à la main sur un crédit à vérifier", () => {
    const items = [credit({ id: "r", matchKind: BankMatchKind.REVIEW })];
    const ticked = toggleSelection(EMPTY_SELECTION, "r");
    expect([...syncSelection(ticked, items).checked]).toEqual(["r"]);
  });

  it("pré-coche un nouveau crédit sûr apparu au rechargement", () => {
    const first = toggleSelection(syncSelection(EMPTY_SELECTION, [credit({ id: "a" })]), "a");
    const reloaded = syncSelection(first, [credit({ id: "a" }), credit({ id: "n" })]);
    expect([...reloaded.checked]).toEqual(["n"]);
  });

  it("retire les identifiants qui ne sont plus dans la liste", () => {
    const first = toggleSelection(syncSelection(EMPTY_SELECTION, [credit({ id: "a" }), credit({ id: "b" })]), "a");
    const reloaded = syncSelection(first, [credit({ id: "b" })]);
    expect([...reloaded.checked]).toEqual(["b"]);
    expect([...reloaded.touched]).toEqual([]);
  });
});

describe("toggleSelection", () => {
  it("renvoie une nouvelle sélection sans modifier l'originale", () => {
    const base: BankSelection = { checked: new Set(["a"]), touched: new Set() };
    const added = toggleSelection(base, "b");
    const removed = toggleSelection(added, "a");
    expect([...base.checked]).toEqual(["a"]);
    expect([...base.touched]).toEqual([]);
    expect([...added.checked].sort()).toEqual(["a", "b"]);
    expect([...removed.checked]).toEqual(["b"]);
    expect([...removed.touched].sort()).toEqual(["a", "b"]);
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

describe("choicesForCurrency", () => {
  it("ne garde que les factures dans la devise du crédit", () => {
    const choices = openInvoiceChoices([
      invoice({ id: "eur" }),
      invoice({ id: "usd", invoiceNumber: "FA-2026-0002", currency: "USD" }),
    ]);
    expect(choicesForCurrency(choices, "EUR").map((choice) => choice.id)).toEqual(["eur"]);
    expect(choicesForCurrency(choices, "GBP")).toEqual([]);
  });
});

describe("choiceLabel", () => {
  const eur: InvoiceChoice = { id: "a", invoiceNumber: "FA-2026-0001", clientName: "Acme", ttcTotal: "1200.00", currency: "EUR" };

  it("formate le total dans la devise de la facture, pas toujours en euros (WR-05)", () => {
    const label = choiceLabel({ ...eur, currency: "USD" });
    expect(label).toContain("FA-2026-0001");
    expect(label).toContain("Acme");
    expect(label).toMatch(/\$|USD/);
    expect(label).not.toContain("€");
  });

  it("garde l'euro pour une facture en euros", () => {
    expect(choiceLabel(eur)).toContain("€");
  });

  it("remplace le client et le total absents par un tiret cadratin", () => {
    const label = choiceLabel({ ...eur, clientName: null, ttcTotal: null });
    expect(label.split(" · ")).toEqual(["FA-2026-0001", "—", "—"]);
  });
});

describe("confirmTarget", () => {
  const proposed = { id: "inv-p", invoiceNumber: "FA-2026-0001", clientName: "Acme", ttcTotal: "120.00", status: "ISSUED", issuedDay: "2026-11-20" } as const;
  const choices: InvoiceChoice[] = [
    { id: "inv-c", invoiceNumber: "FA-2026-0009", clientName: "Beta", ttcTotal: "99.00", currency: "EUR" },
  ];

  it("nomme la facture choisie et la transmet au serveur", () => {
    const target = confirmTarget(credit({ invoice: proposed }), "inv-c", choices);
    expect(target).toMatchObject({ id: "t1", invoiceId: "inv-c", invoiceNumber: "FA-2026-0009" });
    expect(target?.amount).toContain("120");
  });

  it("nomme la facture proposée et transmet son identifiant : le serveur paie celle que l'owner a vue (WR-02)", () => {
    const target = confirmTarget(credit({ invoice: proposed }), undefined, null);
    expect(target?.invoiceNumber).toBe("FA-2026-0001");
    expect(target?.invoiceId).toBe("inv-p");
  });

  it("donne le total de la facture et l'écart signé pour une facture choisie (WR-03)", () => {
    const target = confirmTarget(credit({ amount: "50.00" }), "inv-c", choices);
    expect(target?.total).toContain("99");
    expect(target?.gap).toContain("49");
    expect(target?.gap).toMatch(/^[-−]/);
  });

  it("donne le total et l'écart pour la facture proposée (virement moins facture)", () => {
    const target = confirmTarget(credit({ amount: "119.84", invoice: proposed }), undefined, null);
    expect(target?.total).toContain("120");
    expect(target?.gap).toContain("0,16");
    expect(target?.gap).toMatch(/^[-−]/);
  });

  it("n'annonce aucun écart quand le virement égale le total", () => {
    const target = confirmTarget(credit({ amount: "120.00", invoice: proposed }), undefined, null);
    expect(target?.total).toContain("120");
    expect(target?.gap).toBeNull();
  });

  it("n'invente ni total ni écart quand la facture n'a pas de total", () => {
    const target = confirmTarget(credit({ invoice: { ...proposed, ttcTotal: null } }), undefined, null);
    expect(target?.total).toBeNull();
    expect(target?.gap).toBeNull();
  });

  it("renvoie null sans facture connue", () => {
    expect(confirmTarget(credit({ invoice: null }), undefined, choices)).toBeNull();
    expect(confirmTarget(credit({ invoice: null }), "ghost", choices)).toBeNull();
  });
});
