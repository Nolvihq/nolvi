import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import type { InvoiceDetailDto, InvoiceListItemDto } from "@kessel/shared";
import {
  apiErrorCode,
  autoEmailNotice,
  canCorrectDepositRate,
  canIssue,
  citedByFromError,
  conflictInvoiceId,
  depositDraftBanner,
  depositDraftIdFromError,
  isFullyCoveredByDeposits,
  isNothingDue,
  roundingGapNote,
  daysOverdue,
  deliveryAddressErrors,
  EMPTY_DELIVERY_ADDRESS,
  isDeliverySectionVisible,
  focusTargetFor,
  focusTargetId,
  legalMissingFromError,
  toDeliveryAddressPayload,
  undeductedDepositCopy,
  undeductedDepositLabel,
  undeductedDepositsFromError,
  deriveInvoiceDisplayStatus,
  formatQuantity,
  invoiceActionFlags,
  formatDateParis,
  formatVatRate,
  invoiceTitle,
  isBalanceInvoice,
  isDepositDeductionLine,
  lineOriginLabel,
  lineTotalHt,
  isOverdue,
  mutationErrorMessage,
  type MissingLegalField,
} from "./model";
import { legalItemLabel } from "./status";

const NOW = new Date("2026-10-18T10:00:00Z");
const MISSING: MissingLegalField[] = [{ scope: "seller", field: "siret" }];

type Inv = Parameters<typeof invoiceActionFlags>[0];
const inv = (over: Partial<Inv> = {}): Inv => ({
  status: "ISSUED",
  docType: "INVOICE",
  dueDate: "2026-11-18T00:00:00Z",
  hasCreditNote: false,
  ...over,
});

describe("deriveInvoiceDisplayStatus", () => {
  it("DRAFT reste DRAFT", () => {
    expect(deriveInvoiceDisplayStatus({ status: "DRAFT", docType: "INVOICE", dueDate: null }, NOW)).toBe("DRAFT");
  });
  it("ISSUED échéance future -> ISSUED", () => {
    expect(deriveInvoiceDisplayStatus(inv({ dueDate: "2026-10-25T00:00:00Z" }), NOW)).toBe("ISSUED");
  });
  it("ISSUED échéance hier -> OVERDUE", () => {
    expect(deriveInvoiceDisplayStatus(inv({ dueDate: "2026-10-17T10:00:00Z" }), NOW)).toBe("OVERDUE");
  });
  it("ISSUED échéance aujourd'hui -> ISSUED", () => {
    expect(deriveInvoiceDisplayStatus(inv({ dueDate: "2026-10-18T08:00:00Z" }), NOW)).toBe("ISSUED");
  });
  it("PAID échéance passée -> PAID", () => {
    expect(deriveInvoiceDisplayStatus(inv({ status: "PAID", dueDate: "2026-01-01T00:00:00Z" }), NOW)).toBe("PAID");
  });
  it("avoir ISSUED -> CREDIT_NOTE, même échu", () => {
    expect(
      deriveInvoiceDisplayStatus(inv({ docType: "CREDIT_NOTE", dueDate: "2026-01-01T00:00:00Z" }), NOW),
    ).toBe("CREDIT_NOTE");
  });
  it("ISSUED sans échéance -> ISSUED", () => {
    expect(deriveInvoiceDisplayStatus(inv({ dueDate: null }), NOW)).toBe("ISSUED");
  });
});

describe("isOverdue / daysOverdue (Europe/Paris)", () => {
  it("23h30 UTC le 18 = déjà le 19 à Paris : échéance du 18 est en retard", () => {
    const now = new Date("2026-10-18T23:30:00Z");
    expect(isOverdue({ status: "ISSUED", dueDate: "2026-10-18T12:00:00Z" }, now)).toBe(true);
  });
  it("compte des jours calendaires", () => {
    expect(daysOverdue("2026-10-15T10:00:00Z", NOW)).toBe(3);
  });
  it("jamais négatif", () => {
    expect(daysOverdue("2026-11-15T10:00:00Z", NOW)).toBe(0);
  });
});

describe("canIssue (fail-closed)", () => {
  it("owner + checklist vide -> autorisé", () => {
    expect(canIssue("owner", [])).toEqual({ allowed: true, reason: null });
  });
  it("member -> role", () => {
    expect(canIssue("member", [])).toEqual({ allowed: false, reason: "role" });
  });
  it("rôle null ou inconnu -> role", () => {
    expect(canIssue(null, []).reason).toBe("role");
    expect(canIssue("superadmin", []).reason).toBe("role");
  });
  it("owner + manquants -> legal", () => {
    expect(canIssue("owner", MISSING)).toEqual({ allowed: false, reason: "legal" });
  });
  it("le rôle prime sur la checklist", () => {
    expect(canIssue("member", MISSING).reason).toBe("role");
  });
});

describe("invoiceActionFlags", () => {
  const draft = inv({ status: "DRAFT", dueDate: null });

  it("DRAFT member : édition, Émettre visible mais désactivé", () => {
    const f = invoiceActionFlags(draft, "member", [], NOW);
    expect(f.canEditDraft).toBe(true);
    expect(f.showIssue).toBe(true);
    expect(f.issueEnabled).toBe(false);
    expect(f.issueDisabledReason).toBe("role");
    expect(f.showDelete).toBe(true);
  });
  it("DRAFT owner checklist vide : émission activée", () => {
    const f = invoiceActionFlags(draft, "owner", [], NOW);
    expect(f.issueEnabled).toBe(true);
  });
  it("DRAFT owner checklist incomplète : désactivé pour raison legal", () => {
    const f = invoiceActionFlags(draft, "owner", MISSING, NOW);
    expect(f.issueEnabled).toBe(false);
    expect(f.issueDisabledReason).toBe("legal");
  });
  it("viewer : aucune action d'écriture", () => {
    const f = invoiceActionFlags(draft, "viewer", [], NOW);
    expect(f.canEditDraft).toBe(false);
    expect(f.showIssue).toBe(false);
    expect(f.showDelete).toBe(false);
    const issued = invoiceActionFlags(inv({ dueDate: "2026-10-01T00:00:00Z" }), "viewer", [], NOW);
    expect(issued.showPayLink).toBe(false);
    expect(issued.showReminder).toBe(false);
    expect(issued.showCreditNote).toBe(false);
    expect(issued.showDownloads).toBe(true);
  });
  it("ISSUED non échue : pas de relance, lien de paiement", () => {
    const f = invoiceActionFlags(inv(), "member", [], NOW);
    expect(f.showReminder).toBe(false);
    expect(f.showPayLink).toBe(true);
    expect(f.showDownloads).toBe(true);
  });
  it("OVERDUE : relance visible", () => {
    const f = invoiceActionFlags(inv({ dueDate: "2026-10-01T00:00:00Z" }), "member", [], NOW);
    expect(f.showReminder).toBe(true);
  });
  it("WR-02 : OVERDUE mais avoirée -> pas de relance", () => {
    const f = invoiceActionFlags(
      inv({ dueDate: "2026-10-01T00:00:00Z", hasCreditNote: true }),
      "member",
      [],
      NOW,
    );
    expect(f.showReminder).toBe(false);
  });
  it("canSendEmail : ISSUED, OVERDUE et PAID, non-viewer", () => {
    expect(invoiceActionFlags(inv(), "member", [], NOW).canSendEmail).toBe(true);
    expect(invoiceActionFlags(inv({ dueDate: "2026-10-01T00:00:00Z" }), "member", [], NOW).canSendEmail).toBe(true);
    expect(invoiceActionFlags(inv({ status: "PAID" }), "owner", [], NOW).canSendEmail).toBe(true);
  });
  it("canSendEmail : faux pour brouillon, avoir et viewer", () => {
    expect(invoiceActionFlags(inv({ status: "DRAFT" }), "owner", [], NOW).canSendEmail).toBe(false);
    expect(invoiceActionFlags(inv({ docType: "CREDIT_NOTE" }), "owner", [], NOW).canSendEmail).toBe(false);
    expect(invoiceActionFlags(inv(), "viewer", [], NOW).canSendEmail).toBe(false);
  });
  it("canSendReminderEmail : suit la relance (échue, non avoirée, non-viewer)", () => {
    const overdue = inv({ dueDate: "2026-10-01T00:00:00Z" });
    expect(invoiceActionFlags(overdue, "member", [], NOW).canSendReminderEmail).toBe(true);
    expect(invoiceActionFlags(overdue, "viewer", [], NOW).canSendReminderEmail).toBe(false);
    expect(invoiceActionFlags(inv({ status: "PAID" }), "owner", [], NOW).canSendReminderEmail).toBe(false);
    expect(invoiceActionFlags(inv(), "member", [], NOW).canSendReminderEmail).toBe(false);
  });
  it("PAID : pas de lien de paiement, mention payée", () => {
    const f = invoiceActionFlags(inv({ status: "PAID" }), "owner", [], NOW);
    expect(f.showPayLink).toBe(false);
    expect(f.paidNotice).toBe(true);
  });
  it("PAID au TTC nul (solde couvert, D-11) : pas de « Facture déjà payée. »", () => {
    const f = invoiceActionFlags(inv({ status: "PAID", ttcTotal: "0.00" }), "owner", [], NOW);
    expect(f.paidNotice).toBe(false);
  });
  it("PAID au TTC positif : « Facture déjà payée. » conservée", () => {
    const f = invoiceActionFlags(inv({ status: "PAID", ttcTotal: "120.00" }), "owner", [], NOW);
    expect(f.paidNotice).toBe(true);
  });
  it("ISSUED : pas de « Facture déjà payée. »", () => {
    const f = invoiceActionFlags(inv({ ttcTotal: "120.00" }), "owner", [], NOW);
    expect(f.paidNotice).toBe(false);
  });
  it("avoir : ni avoir, ni lien de paiement", () => {
    const f = invoiceActionFlags(inv({ docType: "CREDIT_NOTE" }), "owner", [], NOW);
    expect(f.showCreditNote).toBe(false);
    expect(f.showPayLink).toBe(false);
  });
  it("facture déjà avoirée : avoir désactivé (exists), non payable (D-17)", () => {
    const f = invoiceActionFlags(inv({ hasCreditNote: true }), "owner", [], NOW);
    expect(f.creditNoteEnabled).toBe(false);
    expect(f.creditNoteDisabledReason).toBe("exists");
    expect(f.showPayLink).toBe(false);
  });
  it("member : avoir visible mais désactivé (role)", () => {
    const f = invoiceActionFlags(inv(), "member", [], NOW);
    expect(f.showCreditNote).toBe(true);
    expect(f.creditNoteEnabled).toBe(false);
    expect(f.creditNoteDisabledReason).toBe("role");
  });
  it("owner : avoir activé", () => {
    const f = invoiceActionFlags(inv(), "owner", [], NOW);
    expect(f.creditNoteEnabled).toBe(true);
  });
  it("régénération Factur-X réservée à l'owner", () => {
    expect(invoiceActionFlags(inv(), "owner", [], NOW).showRegenerate).toBe(true);
    expect(invoiceActionFlags(inv(), "member", [], NOW).showRegenerate).toBe(false);
  });
});

describe("invoiceTitle", () => {
  it("facture, avoir, brouillon", () => {
    expect(invoiceTitle({ docType: "INVOICE", status: "ISSUED", invoiceNumber: "FA-2026-0001" })).toBe(
      "Facture FA-2026-0001",
    );
    expect(invoiceTitle({ docType: "CREDIT_NOTE", status: "ISSUED", invoiceNumber: "AV-2026-0001" })).toBe(
      "Avoir AV-2026-0001",
    );
    expect(invoiceTitle({ docType: "INVOICE", status: "DRAFT", invoiceNumber: null })).toBe("Brouillon de facture");
  });
});

describe("formatQuantity", () => {
  it("supprime les zéros de fin et met la virgule", () => {
    expect(formatQuantity("1.5000")).toBe("1,5");
    expect(formatQuantity("0.0833")).toBe("0,0833");
    expect(formatQuantity("2")).toBe("2");
  });
  it("moins typographique", () => {
    expect(formatQuantity("-1.5")).toBe("−1,5");
  });
});

describe("mutationErrorMessage", () => {
  it("message par statut puis repli", () => {
    expect(mutationErrorMessage(new ApiError(403), { 403: "A" }, "défaut")).toBe("A");
    expect(mutationErrorMessage(new ApiError(500), { 403: "A" }, "défaut")).toBe("défaut");
    expect(mutationErrorMessage(new Error("network"), { 403: "A" }, "défaut")).toBe("défaut");
  });
});

describe("legalItemLabel", () => {
  it("distingue le SIREN vendeur et acheteur", () => {
    expect(legalItemLabel({ scope: "seller", field: "siret" })).toBe("SIRET de votre organisation (14 chiffres)");
    expect(legalItemLabel({ scope: "buyer", field: "siret" })).toBe("SIRET du client (14 chiffres, entité publique)");
    expect(legalItemLabel({ scope: "invoice", field: "operationCategory" })).toBe("Catégorie d'opération de la facture");
    expect(legalItemLabel({ scope: "buyer", field: "siren" })).toBe("SIREN/SIRET du client (clients français)");
    expect(legalItemLabel({ scope: "buyer", field: "city" })).toBe("Adresse du client : ville");
  });
  it("libellés des items invalides et des nouveaux champs", () => {
    expect(legalItemLabel({ scope: "seller", field: "siret", kind: "invalid" })).toBe(
      "Le SIRET de votre organisation n'est pas valide : vérifiez les chiffres.",
    );
    expect(legalItemLabel({ scope: "buyer", field: "siren", kind: "invalid" })).toBe(
      "Le SIREN ou le SIRET du client n'est pas valide : vérifiez les chiffres.",
    );
    expect(legalItemLabel({ scope: "buyer", field: "routingAddress", kind: "invalid" })).toBe(
      "L'adresse de facturation électronique du client n'est pas valide.",
    );
    expect(legalItemLabel({ scope: "seller", field: "routingAddress", kind: "invalid" })).toBe(
      "Votre adresse de facturation électronique n'est pas valide.",
    );
    expect(legalItemLabel({ scope: "invoice", field: "dueDate", kind: "invalid" })).toBe(
      "La date d'échéance est antérieure à la date d'émission : modifiez-la.",
    );
    expect(legalItemLabel({ scope: "seller", field: "vatNumber" })).toBe(
      "Numéro de TVA intracommunautaire de votre organisation",
    );
    expect(legalItemLabel({ scope: "invoice", field: "lines" })).toBe("Au moins une ligne de facture");
    expect(legalItemLabel({ scope: "invoice", field: "dueDate" })).toBe("Date d'échéance de la facture");
  });
  it("un item invalide sans libellé dédié retombe sur le libellé du manque", () => {
    expect(legalItemLabel({ scope: "buyer", field: "city", kind: "invalid" })).toBe("Adresse du client : ville");
  });
});

describe("lineTotalHt", () => {
  it("multiplie en centimes entiers", () => {
    expect(lineTotalHt("1.5000", "100.0000")).toBe("150.00");
    expect(lineTotalHt("0.3333", "10.00")).toBe("3.33");
    expect(lineTotalHt("2", "0.005")).toBe("0.01");
  });
  it("conserve le signe (avoir) et ignore -0", () => {
    expect(lineTotalHt("1", "-12.50")).toBe("-12.50");
    expect(lineTotalHt("-2", "5.00")).toBe("-10.00");
    expect(lineTotalHt("-0.0001", "0.01")).toBe("0.00");
  });
  it("retourne null si illisible", () => {
    expect(lineTotalHt("abc", "1")).toBeNull();
  });
});

describe("formatVatRate", () => {
  it("affiche en pourcentage français", () => {
    expect(formatVatRate("0.2000")).toBe("20 %");
    expect(formatVatRate("0.0550")).toBe("5,5 %");
    expect(formatVatRate("0.0000")).toBe("0 %");
    expect(formatVatRate("0.0210")).toBe("2,1 %");
  });
});

describe("formatDateParis", () => {
  it("formate le jour calendaire Paris", () => {
    expect(formatDateParis("2026-10-18T22:30:00Z")).toBe("19/10/2026");
    expect(formatDateParis("2026-11-18T00:00:00.000Z")).toBe("18/11/2026");
  });
});

describe("invoiceActionFlags mark-paid (D-13)", () => {
  it("ISSUED owner : bouton visible et actif", () => {
    const f = invoiceActionFlags(inv(), "owner", [], NOW);
    expect(f.showMarkPaid).toBe(true);
    expect(f.markPaidEnabled).toBe(true);
    expect(f.markPaidDisabledReason).toBeNull();
  });
  it("OVERDUE owner : bouton visible et actif", () => {
    const f = invoiceActionFlags(inv({ dueDate: "2026-10-01T00:00:00Z" }), "owner", [], NOW);
    expect(f.showMarkPaid).toBe(true);
    expect(f.markPaidEnabled).toBe(true);
  });
  it("member : visible mais désactivé (role)", () => {
    const f = invoiceActionFlags(inv(), "member", [], NOW);
    expect(f.showMarkPaid).toBe(true);
    expect(f.markPaidEnabled).toBe(false);
    expect(f.markPaidDisabledReason).toBe("role");
  });
  it("viewer : masqué", () => {
    expect(invoiceActionFlags(inv(), "viewer", [], NOW).showMarkPaid).toBe(false);
  });
  it("owner + facture avoirée : désactivé (credit-note)", () => {
    const f = invoiceActionFlags(inv({ hasCreditNote: true }), "owner", [], NOW);
    expect(f.markPaidEnabled).toBe(false);
    expect(f.markPaidDisabledReason).toBe("credit-note");
  });
  it("DRAFT, PAID, CREDIT_NOTE : masqué", () => {
    expect(invoiceActionFlags(inv({ status: "DRAFT", dueDate: null }), "owner", [], NOW).showMarkPaid).toBe(false);
    expect(invoiceActionFlags(inv({ status: "PAID" }), "owner", [], NOW).showMarkPaid).toBe(false);
    expect(invoiceActionFlags(inv({ docType: "CREDIT_NOTE" }), "owner", [], NOW).showMarkPaid).toBe(false);
  });
});

describe("invoiceActionFlags pay-link rien à régler (D-11)", () => {
  it.each(["0.00", "-1.00"])("ttcTotal %s : lien désactivé nothing-due", (ttcTotal) => {
    const f = invoiceActionFlags(inv({ ttcTotal }), "owner", [], NOW);
    expect(f.showPayLink).toBe(true);
    expect(f.payLinkEnabled).toBe(false);
    expect(f.payLinkDisabledReason).toBe("nothing-due");
  });
  it.each(["10.00", undefined, null])("ttcTotal %s : lien actif", (ttcTotal) => {
    const f = invoiceActionFlags(inv({ ttcTotal }), "owner", [], NOW);
    expect(f.payLinkEnabled).toBe(true);
    expect(f.payLinkDisabledReason).toBeNull();
  });
});

describe("isDepositDeductionLine / lineOriginLabel (D-11)", () => {
  it("BUDGET quantité négative sur facture : déduction", () => {
    expect(isDepositDeductionLine({ sourceType: "BUDGET", quantity: "-1" }, "INVOICE")).toBe(true);
  });
  it("quantité positive : non", () => {
    expect(isDepositDeductionLine({ sourceType: "BUDGET", quantity: "2" }, "INVOICE")).toBe(false);
  });
  it("avoir : non", () => {
    expect(isDepositDeductionLine({ sourceType: "BUDGET", quantity: "-1" }, "CREDIT_NOTE")).toBe(false);
  });
  it("TIME négatif : non", () => {
    expect(isDepositDeductionLine({ sourceType: "TIME", quantity: "-1" }, "INVOICE")).toBe(false);
  });
  it("libellé Acompte déduit", () => {
    expect(lineOriginLabel({ sourceType: "BUDGET", quantity: "-1" }, "INVOICE")).toBe("Acompte déduit");
  });
  it("autres lignes : libellé d'origine existant", () => {
    expect(lineOriginLabel({ sourceType: "BUDGET", quantity: "1" }, "INVOICE")).toBe("Budget");
    expect(lineOriginLabel({ sourceType: "TIME", quantity: "1" }, "INVOICE")).toBe("Temps");
    expect(lineOriginLabel({ sourceType: "FREE", quantity: "1" }, "INVOICE")).toBe("Libre");
  });
});

describe("ApiError.body / conflictInvoiceId (D-09)", () => {
  it("porte le corps JSON", () => {
    expect((new ApiError(409, { invoiceId: "x" }).body as { invoiceId: string }).invoiceId).toBe("x");
  });
  it("corps absent -> undefined", () => {
    expect(new ApiError(500).body).toBeUndefined();
  });
  it("409 avec invoiceId -> id", () => {
    expect(conflictInvoiceId(new ApiError(409, { invoiceId: "x" }))).toBe("x");
  });
  it("autre statut, corps sans invoiceId ou non-ApiError -> null", () => {
    expect(conflictInvoiceId(new ApiError(400, { invoiceId: "x" }))).toBeNull();
    expect(conflictInvoiceId(new ApiError(409, {}))).toBeNull();
    expect(conflictInvoiceId(new ApiError(409, { invoiceId: 3 }))).toBeNull();
    expect(conflictInvoiceId(new ApiError(409))).toBeNull();
    expect(conflictInvoiceId(new Error("x"))).toBeNull();
  });
});

describe("isDeliverySectionVisible (D-12)", () => {
  it("biens et mixte seulement", () => {
    expect(isDeliverySectionVisible("GOODS")).toBe(true);
    expect(isDeliverySectionVisible("MIXED")).toBe(true);
    expect(isDeliverySectionVisible("SERVICES")).toBe(false);
    expect(isDeliverySectionVisible(null)).toBe(false);
  });
});

describe("deliveryAddressErrors (tout-ou-rien)", () => {
  it("adresse vide = facultative", () => {
    expect(deliveryAddressErrors(EMPTY_DELIVERY_ADDRESS)).toEqual({});
    expect(deliveryAddressErrors({ street: "", postalCode: "", city: "", country: "FR" })).toEqual({});
  });
  it("adresse partielle -> erreur de complétion", () => {
    const errors = deliveryAddressErrors({ street: "3 rue", postalCode: "", city: "", country: "FR" });
    expect(errors.address).toBe("Complétez la rue, le code postal et la ville, ou videz l'adresse.");
  });
  it("pays manquant -> erreur pays", () => {
    const errors = deliveryAddressErrors({ street: "3 rue", postalCode: "13001", city: "Marseille", country: "" });
    expect(errors.country).toBe("Choisissez un pays pour l'adresse de livraison.");
    expect(errors.address).toBeUndefined();
  });
  it("adresse complète -> aucune erreur", () => {
    expect(deliveryAddressErrors({ street: "3 rue", postalCode: "13001", city: "Marseille", country: "FR" })).toEqual({});
  });
});

describe("toDeliveryAddressPayload", () => {
  const full = { street: " 3 rue X ", postalCode: " 13001 ", city: " Marseille ", country: "fr" };
  it("SERVICES -> null même avec adresse complète", () => {
    expect(toDeliveryAddressPayload("SERVICES", full)).toBeNull();
  });
  it("GOODS adresse vide -> null", () => {
    expect(toDeliveryAddressPayload("GOODS", EMPTY_DELIVERY_ADDRESS)).toBeNull();
  });
  it("GOODS adresse complète -> trimée, pays en majuscules", () => {
    expect(toDeliveryAddressPayload("GOODS", full)).toEqual({
      street: "3 rue X",
      postalCode: "13001",
      city: "Marseille",
      country: "FR",
    });
  });
});

describe("focusTargetId / focusTargetFor (D-09)", () => {
  it("associe chaque cible à l'id de l'élément du brouillon", () => {
    expect(focusTargetId("category")).toBe("invoice-operation-category");
    expect(focusTargetId("dueDate")).toBe("draft-due-date");
    expect(focusTargetId("lines")).toBe("draft-lines");
  });
  it("une cible pour les items de portée facture, null pour vendeur et acheteur", () => {
    expect(focusTargetFor({ scope: "invoice", field: "dueDate" })).toBe("dueDate");
    expect(focusTargetFor({ scope: "invoice", field: "operationCategory" })).toBe("category");
    expect(focusTargetFor({ scope: "invoice", field: "lines" })).toBe("lines");
    expect(focusTargetFor({ scope: "seller", field: "siret" })).toBeNull();
    expect(focusTargetFor({ scope: "buyer", field: "siren" })).toBeNull();
  });
});

describe("legalMissingFromError (400 LEGAL_IDENTITY_INCOMPLETE)", () => {
  it("lit missing[]", () => {
    const error = new ApiError(400, {
      code: "LEGAL_IDENTITY_INCOMPLETE",
      missing: [{ scope: "seller", field: "siret" }],
    });
    expect(legalMissingFromError(error)).toEqual([{ scope: "seller", field: "siret" }]);
  });
  it("autre code, statut, corps absent ou non-ApiError -> null", () => {
    expect(legalMissingFromError(new ApiError(400))).toBeNull();
    expect(legalMissingFromError(new ApiError(400, { code: "OTHER", missing: [] }))).toBeNull();
    expect(
      legalMissingFromError(new ApiError(409, { code: "LEGAL_IDENTITY_INCOMPLETE", missing: [] })),
    ).toBeNull();
    expect(legalMissingFromError(new Error("network"))).toBeNull();
  });
  it("ignore les entrées mal formées", () => {
    const error = new ApiError(400, {
      code: "LEGAL_IDENTITY_INCOMPLETE",
      missing: [
        { scope: "seller", field: "siret" },
        { scope: "alien", field: "siret" },
        { scope: "buyer", field: 3 },
        null,
        "x",
      ],
    });
    expect(legalMissingFromError(error)).toEqual([{ scope: "seller", field: "siret" }]);
  });
});

describe("legalMissingFromError, kind et group (T-07-49)", () => {
  it("garde kind et group valides, accepte les nouveaux champs", () => {
    const error = new ApiError(400, {
      code: "LEGAL_IDENTITY_INCOMPLETE",
      missing: [
        { scope: "invoice", field: "dueDate", kind: "missing", group: "legal" },
        { scope: "buyer", field: "routingAddress", kind: "invalid", group: "transmission" },
        { scope: "seller", field: "vatNumber" },
        { scope: "invoice", field: "lines" },
      ],
    });
    expect(legalMissingFromError(error)).toEqual([
      { scope: "invoice", field: "dueDate", kind: "missing", group: "legal" },
      { scope: "buyer", field: "routingAddress", kind: "invalid", group: "transmission" },
      { scope: "seller", field: "vatNumber" },
      { scope: "invoice", field: "lines" },
    ]);
  });
  it("écarte un kind ou un group inconnu sans perdre l'item", () => {
    const error = new ApiError(400, {
      code: "LEGAL_IDENTITY_INCOMPLETE",
      missing: [{ scope: "seller", field: "siret", kind: "weird", group: 3 }],
    });
    expect(legalMissingFromError(error)).toEqual([{ scope: "seller", field: "siret" }]);
  });
});

describe("invoiceTitle acompte (D-05)", () => {
  it("brouillon d'acompte, acompte émis, avoir d'acompte", () => {
    expect(invoiceTitle({ docType: "INVOICE", status: "DRAFT", invoiceNumber: null, isDeposit: true })).toBe(
      "Brouillon de facture d'acompte",
    );
    expect(invoiceTitle({ docType: "INVOICE", status: "ISSUED", invoiceNumber: "FA-2026-0001", isDeposit: true })).toBe(
      "Facture d'acompte FA-2026-0001",
    );
    expect(
      invoiceTitle({ docType: "CREDIT_NOTE", status: "ISSUED", invoiceNumber: "AV-2026-0001", isDeposit: true }),
    ).toBe("Avoir AV-2026-0001");
  });
  it("isDeposit absent : titres inchangés", () => {
    expect(invoiceTitle({ docType: "INVOICE", status: "DRAFT", invoiceNumber: null })).toBe("Brouillon de facture");
  });
});

describe("invoiceActionFlags acompte (D-05, D-06, D-20)", () => {
  const depositDraft = inv({ status: "DRAFT", dueDate: null, isDeposit: true });
  const ordinaryDraft = inv({ status: "DRAFT", dueDate: null });

  it("brouillon d'acompte owner : ni édition ni suppression, émission et rattachement client ouverts", () => {
    const f = invoiceActionFlags(depositDraft, "owner", [], NOW);
    expect(f.canEditDraft).toBe(false);
    expect(f.showDelete).toBe(false);
    expect(f.showIssue).toBe(true);
    expect(f.issueEnabled).toBe(true);
    expect(f.canAttachClient).toBe(true);
  });
  it("brouillon d'acompte viewer : pas de rattachement client", () => {
    expect(invoiceActionFlags(depositDraft, "viewer", [], NOW).canAttachClient).toBe(false);
  });
  it("brouillon ordinaire : édition et rattachement client", () => {
    const f = invoiceActionFlags(ordinaryDraft, "member", [], NOW);
    expect(f.canEditDraft).toBe(true);
    expect(f.canAttachClient).toBe(true);
    expect(f.showDelete).toBe(true);
  });
  it("facture émise : pas de rattachement client", () => {
    expect(invoiceActionFlags(inv(), "owner", [], NOW).canAttachClient).toBe(false);
  });
  it("acompte émis cité : motif cited pour l'owner", () => {
    const f = invoiceActionFlags(inv({ isDeposit: true, citedCount: 1 }), "owner", [], NOW);
    expect(f.showCreditNote).toBe(true);
    expect(f.creditNoteEnabled).toBe(false);
    expect(f.creditNoteDisabledReason).toBe("cited");
  });
  it("acompte émis cité : role pour un membre, exists avant cited", () => {
    expect(invoiceActionFlags(inv({ isDeposit: true, citedCount: 2 }), "member", [], NOW).creditNoteDisabledReason).toBe(
      "role",
    );
    expect(
      invoiceActionFlags(inv({ isDeposit: true, citedCount: 2, hasCreditNote: true }), "owner", [], NOW)
        .creditNoteDisabledReason,
    ).toBe("exists");
  });
  it("acompte libre : avoir possible", () => {
    const f = invoiceActionFlags(inv({ isDeposit: true, citedCount: 0 }), "owner", [], NOW);
    expect(f.creditNoteEnabled).toBe(true);
    expect(f.creditNoteDisabledReason).toBeNull();
  });
});

describe("isDepositDeductionLine reprise DEPOSIT (D-07, D-18)", () => {
  it("DEPOSIT négatif sur facture : reprise", () => {
    expect(isDepositDeductionLine({ sourceType: "DEPOSIT", quantity: "-1" }, "INVOICE")).toBe(true);
  });
  it("DEPOSIT positif (facture d'acompte) : non", () => {
    expect(isDepositDeductionLine({ sourceType: "DEPOSIT", quantity: "1" }, "INVOICE")).toBe(false);
  });
  it("DEPOSIT négatif sur avoir : non", () => {
    expect(isDepositDeductionLine({ sourceType: "DEPOSIT", quantity: "-1" }, "CREDIT_NOTE")).toBe(false);
  });
  it("ancienne ligne BUDGET négative : reprise", () => {
    expect(isDepositDeductionLine({ sourceType: "BUDGET", quantity: "-1" }, "INVOICE")).toBe(true);
  });
  it("libellés : Acompte déduit, Acompte pour la ligne positive", () => {
    expect(lineOriginLabel({ sourceType: "DEPOSIT", quantity: "-1" }, "INVOICE")).toBe("Acompte déduit");
    expect(lineOriginLabel({ sourceType: "DEPOSIT", quantity: "1" }, "INVOICE")).toBe("Acompte");
  });
});

describe("codes d'erreur du corps (D-20, D-22)", () => {
  const err = (status: number, body?: unknown) => new ApiError(status, body);

  it("apiErrorCode lit body.code, null sinon", () => {
    expect(apiErrorCode(err(409, { code: "DEPOSIT_CITED" }))).toBe("DEPOSIT_CITED");
    expect(apiErrorCode(err(409, { code: 12 }))).toBeNull();
    expect(apiErrorCode(err(409))).toBeNull();
    expect(apiErrorCode(err(409, "texte"))).toBeNull();
    expect(apiErrorCode(new Error("x"))).toBeNull();
    expect(apiErrorCode(null)).toBeNull();
  });
  it("depositDraftIdFromError : code DEPOSIT_DRAFT_PENDING et identifiant", () => {
    expect(depositDraftIdFromError(err(409, { code: "DEPOSIT_DRAFT_PENDING", depositInvoiceId: "d1" }))).toBe("d1");
    expect(depositDraftIdFromError(err(409, { code: "DEPOSIT_DRAFT_PENDING" }))).toBeNull();
    expect(depositDraftIdFromError(err(409, { code: "AUTRE", depositInvoiceId: "d1" }))).toBeNull();
    expect(depositDraftIdFromError(new Error("x"))).toBeNull();
  });
  it("citedByFromError : entrées valides seulement, [] sinon", () => {
    const body = {
      code: "DEPOSIT_CITED",
      citedBy: [
        { id: "a", invoiceNumber: "FA-1" },
        { id: "b", invoiceNumber: null },
        { id: 3 },
        null,
        { invoiceNumber: "x" },
      ],
    };
    expect(citedByFromError(err(409, body))).toEqual([
      { id: "a", invoiceNumber: "FA-1" },
      { id: "b", invoiceNumber: null },
    ]);
    expect(
      citedByFromError(err(409, { code: "CREDIT_NOTE_EXISTS", citedBy: [{ id: "a", invoiceNumber: null }] })),
    ).toEqual([]);
    expect(citedByFromError(err(409, { code: "DEPOSIT_CITED" }))).toEqual([]);
    expect(citedByFromError(new Error("x"))).toEqual([]);
  });
});

describe("refus 409 DEPOSIT_AVAILABLE_UNSELECTED (CR-01)", () => {
  const err = (status: number, body?: unknown) => new ApiError(status, body);
  const refs = [
    { kind: "INVOICE", id: "i1" },
    { kind: "PAYMENT", id: "p1" },
  ];

  it("undeductedDepositsFromError : entrées et depositRefs complets du corps", () => {
    const body = {
      code: "DEPOSIT_AVAILABLE_UNSELECTED",
      undeducted: [{ ref: refs[0], invoiceNumber: "FA-2026-0007", collectedAt: "2026-03-15T10:00:00.000Z" }],
      depositRefs: refs,
    };
    expect(undeductedDepositsFromError(err(409, body))).toEqual({
      entries: [{ ref: refs[0], invoiceNumber: "FA-2026-0007", collectedAt: "2026-03-15T10:00:00.000Z" }],
      depositRefs: refs,
    });
  });
  it("undeductedDepositsFromError : acompte v1.1 sans numéro conservé avec invoiceNumber null", () => {
    const body = {
      code: "DEPOSIT_AVAILABLE_UNSELECTED",
      undeducted: [{ ref: refs[1], invoiceNumber: null, collectedAt: "2026-03-15T10:00:00.000Z" }],
      depositRefs: [refs[1]],
    };
    expect(undeductedDepositsFromError(err(409, body))?.entries).toEqual([
      { ref: refs[1], invoiceNumber: null, collectedAt: "2026-03-15T10:00:00.000Z" },
    ]);
  });
  it("undeductedDepositsFromError : autre code ou erreur non ApiError donne null", () => {
    const body = { code: "DEPOSIT_CITED", undeducted: [], depositRefs: refs };
    expect(undeductedDepositsFromError(err(409, body))).toBeNull();
    expect(undeductedDepositsFromError(new Error("x"))).toBeNull();
    expect(undeductedDepositsFromError(err(409))).toBeNull();
  });
  it("undeductedDepositsFromError : entrées illisibles ignorées", () => {
    const good = { ref: refs[0], invoiceNumber: "FA-1", collectedAt: "2026-03-15T10:00:00.000Z" };
    const body = {
      code: "DEPOSIT_AVAILABLE_UNSELECTED",
      undeducted: [
        good,
        { ref: { kind: "AUTRE", id: "x" }, invoiceNumber: null, collectedAt: "2026-03-15T10:00:00.000Z" },
        { ref: { kind: "INVOICE", id: 3 }, invoiceNumber: null, collectedAt: "2026-03-15T10:00:00.000Z" },
        { ref: refs[1], invoiceNumber: null, collectedAt: 12 },
        null,
      ],
      depositRefs: refs,
    };
    expect(undeductedDepositsFromError(err(409, body))?.entries).toEqual([good]);
  });
  it("undeductedDepositsFromError : aucune entrée lisible ou depositRefs vide ou illisible donne null", () => {
    const entry = { ref: refs[0], invoiceNumber: "FA-1", collectedAt: "2026-03-15T10:00:00.000Z" };
    const code = "DEPOSIT_AVAILABLE_UNSELECTED";
    expect(undeductedDepositsFromError(err(409, { code, undeducted: [null], depositRefs: refs }))).toBeNull();
    expect(undeductedDepositsFromError(err(409, { code, undeducted: [entry], depositRefs: [] }))).toBeNull();
    expect(undeductedDepositsFromError(err(409, { code, undeducted: [entry] }))).toBeNull();
    expect(undeductedDepositsFromError(err(409, { code, undeducted: [entry], depositRefs: [{ kind: "X", id: "a" }] }))).toBeNull();
    expect(undeductedDepositsFromError(err(409, { code, depositRefs: refs }))).toBeNull();
  });
  it("undeductedDepositCopy : textes du solde au singulier", () => {
    expect(undeductedDepositCopy(1)).toEqual({
      title: "Un acompte du projet n'est pas déduit de ce solde.",
      sentence: "Le client l'a déjà payé : déduisez-le de ce solde avant d'émettre.",
      success: "Acompte déduit. Vérifiez le net à payer, puis émettez la facture.",
    });
  });
  it("undeductedDepositCopy : textes du solde au pluriel", () => {
    expect(undeductedDepositCopy(3)).toEqual({
      title: "3 acomptes du projet ne sont pas déduits de ce solde.",
      sentence: "Le client les a déjà payés : déduisez-les de ce solde avant d'émettre.",
      success: "Acomptes déduits. Vérifiez le net à payer, puis émettez la facture.",
    });
  });
  it("undeductedDepositLabel : numéro et date d'encaissement Paris, repli sans numéro", () => {
    const collectedAt = "2026-03-15T10:00:00.000Z";
    expect(undeductedDepositLabel({ invoiceNumber: "FA-2026-0007", collectedAt })).toBe("Acompte FA-2026-0007 · 15/03/2026");
    expect(undeductedDepositLabel({ invoiceNumber: null, collectedAt })).toBe(
      "Acompte encaissé le 15/03/2026 (sans facture)",
    );
  });
});

describe("isBalanceInvoice (portée de la garde CR-01)", () => {
  it("facture avec une ligne BUDGET de quantité positive : solde", () => {
    expect(isBalanceInvoice({ docType: "INVOICE", lines: [{ sourceType: "BUDGET", quantity: "1" }] })).toBe(true);
    expect(
      isBalanceInvoice({
        docType: "INVOICE",
        lines: [
          { sourceType: "TIME", quantity: "3" },
          { sourceType: "BUDGET", quantity: "0.5000" },
        ],
      }),
    ).toBe(true);
  });
  it("facture de temps ou libre : pas un solde (D-09)", () => {
    expect(
      isBalanceInvoice({
        docType: "INVOICE",
        lines: [
          { sourceType: "TIME", quantity: "3" },
          { sourceType: "FREE", quantity: "1" },
        ],
      }),
    ).toBe(false);
    expect(isBalanceInvoice({ docType: "INVOICE", lines: [] })).toBe(false);
  });
  it("ligne BUDGET négative (ancienne reprise) ou nulle : pas un solde", () => {
    expect(isBalanceInvoice({ docType: "INVOICE", lines: [{ sourceType: "BUDGET", quantity: "-1" }] })).toBe(false);
    expect(isBalanceInvoice({ docType: "INVOICE", lines: [{ sourceType: "BUDGET", quantity: "0.0000" }] })).toBe(false);
    expect(isBalanceInvoice({ docType: "INVOICE", lines: [{ sourceType: "BUDGET", quantity: "illisible" }] })).toBe(false);
  });
  it("avoir avec une ligne BUDGET : pas un solde", () => {
    expect(isBalanceInvoice({ docType: "CREDIT_NOTE", lines: [{ sourceType: "BUDGET", quantity: "1" }] })).toBe(false);
  });
});

describe("isFullyCoveredByDeposits (D-11)", () => {
  const reprise = { id: "l", sourceType: "DEPOSIT", quantity: "-1" } as InvoiceDetailDto["lines"][number];
  const base = { status: "PAID", ttcTotal: "0", lines: [reprise], docType: "INVOICE" } as const;

  it("PAID, TTC nul, reprise : couvert", () => {
    expect(isFullyCoveredByDeposits(base)).toBe(true);
    expect(isFullyCoveredByDeposits({ ...base, ttcTotal: "0.00" })).toBe(true);
  });
  it("TTC positif, non payée, sans reprise ou TTC illisible : non", () => {
    expect(isFullyCoveredByDeposits({ ...base, ttcTotal: "10.00" })).toBe(false);
    expect(isFullyCoveredByDeposits({ ...base, status: "ISSUED" })).toBe(false);
    expect(isFullyCoveredByDeposits({ ...base, lines: [] })).toBe(false);
    expect(isFullyCoveredByDeposits({ ...base, ttcTotal: null })).toBe(false);
  });
});

describe("isNothingDue, prédicat unique « rien à payer » (03 IN-09)", () => {
  it.each(["0.00", "0", "-5.00"])("TTC %s : rien à payer", (ttcTotal) => {
    expect(isNothingDue({ ttcTotal })).toBe(true);
  });
  it.each(["10.00", "0.01", null, "illisible"])("TTC %s : quelque chose à payer ou inconnu", (ttcTotal) => {
    expect(isNothingDue({ ttcTotal })).toBe(false);
  });
  it("PAID, TTC nul, sans reprise : ni bandeau payé ni relances, mais pas le texte paid_covered", () => {
    const payee = { status: "PAID", ttcTotal: "0.00", lines: [], docType: "INVOICE" } as const;
    const flags = invoiceActionFlags(inv({ status: "PAID", ttcTotal: "0.00" }), "owner", [], NOW);
    expect(flags.paidNotice).toBe(false);
    expect(isNothingDue(payee)).toBe(true);
    expect(isFullyCoveredByDeposits(payee)).toBe(false);
  });
  it("PAID, TTC nul, reprise DEPOSIT : isFullyCoveredByDeposits reste vrai (libellé de l'en-tête)", () => {
    const reprise = { id: "l", sourceType: "DEPOSIT", quantity: "-1" } as InvoiceDetailDto["lines"][number];
    const couverte = { status: "PAID", ttcTotal: "0.00", lines: [reprise], docType: "INVOICE" } as const;
    expect(isNothingDue(couverte)).toBe(true);
    expect(isFullyCoveredByDeposits(couverte)).toBe(true);
  });
});

describe("roundingGapNote (D-23)", () => {
  it("écart de 123 centimes : 1,23 € sans division flottante", () => {
    expect(roundingGapNote(123, "100.00")).toMatch(/^Écart de 1,23\s€/);
    expect(roundingGapNote(-123, "100.00")).toMatch(/^Écart de 1,23\s€/);
  });
  it("phrase de l'UI-SPEC avec l'écart et le montant encaissé", () => {
    expect(roundingGapNote(1, "100.00")).toMatch(
      /^Écart de 0,01\s€ entre le TTC de la facture et le montant encaissé \(100,00\s€\) : arrondi du HT et de la TVA\.$/,
    );
  });
  it("écart négatif : valeur absolue", () => {
    expect(roundingGapNote(-2, "50.00")).toMatch(/^Écart de 0,02\s€/);
  });
  it("écart nul ou absent, encaissé absent : null", () => {
    expect(roundingGapNote(0, "100.00")).toBeNull();
    expect(roundingGapNote(null, "100.00")).toBeNull();
    expect(roundingGapNote(1, null)).toBeNull();
  });
  it("écart non entier (donnée illisible) : null plutôt qu'une exception", () => {
    expect(roundingGapNote(1.5, "100.00")).toBeNull();
    expect(roundingGapNote(Number.NaN, "100.00")).toBeNull();
  });
});

describe("autoEmailNotice (D-19)", () => {
  it("FAILED en rouge", () => {
    expect(autoEmailNotice({ status: "FAILED", at: null })).toEqual({
      tone: "red",
      text: "L'envoi par email a échoué. L'émission de la facture n'est pas affectée. Renvoyez-la avec « Envoyer par email ».",
    });
  });
  it("NO_SMTP et NO_RECIPIENT en ambre", () => {
    expect(autoEmailNotice({ status: "NO_SMTP", at: null })).toEqual({
      tone: "amber",
      text: "Email non envoyé : SMTP non configuré. Téléchargez le PDF pour l'envoyer vous-même.",
    });
    expect(autoEmailNotice({ status: "NO_RECIPIENT", at: null })).toEqual({
      tone: "amber",
      text: "Email non envoyé : le contact du deal n'a pas d'adresse email. Utilisez « Envoyer par email » pour saisir le destinataire.",
    });
  });
  it("SENT, PENDING, null : aucun bloc", () => {
    expect(autoEmailNotice({ status: "SENT", at: "2026-11-19T10:00:00Z" })).toBeNull();
    expect(autoEmailNotice({ status: "PENDING", at: null })).toBeNull();
    expect(autoEmailNotice(null)).toBeNull();
  });
});

describe("depositDraftBanner (D-04)", () => {
  const item = (over: Partial<InvoiceListItemDto> = {}): InvoiceListItemDto =>
    ({ id: "i1", status: "DRAFT", docType: "INVOICE", isDeposit: true, ...over }) as InvoiceListItemDto;

  it("aucun brouillon d'acompte : null", () => {
    expect(depositDraftBanner([])).toBeNull();
    expect(depositDraftBanner([item({ status: "ISSUED" }), item({ isDeposit: false })])).toBeNull();
  });
  it("un brouillon : titre singulier, lien vers la facture, acompte émis ignoré", () => {
    expect(depositDraftBanner([item({ id: "d1" }), item({ id: "x", status: "ISSUED" })])).toEqual({
      title: "Une facture d'acompte attend d'être émise.",
      body: "Le paiement du client est enregistré. Vérifiez le brouillon, complétez ce qui manque, puis émettez-le en un clic.",
      linkLabel: "Voir le brouillon",
      href: "/invoices/d1",
    });
  });
  it("plusieurs brouillons : titre pluriel, lien vers la liste filtrée", () => {
    expect(depositDraftBanner([item({ id: "d1" }), item({ id: "d2" })])).toEqual({
      title: "2 factures d'acompte attendent d'être émises.",
      body: "Les paiements des clients sont enregistrés. Vérifiez chaque brouillon, complétez ce qui manque, puis émettez-le en un clic.",
      linkLabel: "Voir les brouillons",
      href: "/invoices?status=DRAFT",
    });
  });
  it("un avoir d'acompte en brouillon n'est pas compté", () => {
    expect(depositDraftBanner([item({ docType: "CREDIT_NOTE" })])).toBeNull();
  });
});

describe("canCorrectDepositRate (G-03-10)", () => {
  const fallbackDraft = {
    status: "DRAFT",
    docType: "INVOICE",
    isDeposit: true,
    depositSnapshot: { collectedAt: "2026-03-15T10:00:00.000Z", collectedCents: 12000, gapCents: 0, rateFallback: true },
  } as const;

  it("brouillon d'acompte de repli en régime normal : vrai pour l'owner et le membre", () => {
    expect(canCorrectDepositRate(fallbackDraft, "owner", "NORMAL")).toBe(true);
    expect(canCorrectDepositRate(fallbackDraft, "member", "NORMAL")).toBe(true);
  });

  it("faux pour un viewer ou un rôle inconnu", () => {
    expect(canCorrectDepositRate(fallbackDraft, "viewer", "NORMAL")).toBe(false);
    expect(canCorrectDepositRate(fallbackDraft, null, "NORMAL")).toBe(false);
  });

  it("faux pour une facture émise", () => {
    expect(canCorrectDepositRate({ ...fallbackDraft, status: "ISSUED" }, "owner", "NORMAL")).toBe(false);
  });

  it("faux sans rateFallback dans le snapshot, ou sans snapshot", () => {
    const snapshot = { collectedAt: "2026-03-15T10:00:00.000Z", collectedCents: 12000, gapCents: 0 };
    expect(canCorrectDepositRate({ ...fallbackDraft, depositSnapshot: snapshot }, "owner", "NORMAL")).toBe(false);
    expect(canCorrectDepositRate({ ...fallbackDraft, depositSnapshot: null }, "owner", "NORMAL")).toBe(false);
  });

  it("faux hors régime de TVA normal, ou régime inconnu", () => {
    expect(canCorrectDepositRate(fallbackDraft, "owner", "FRANCHISE")).toBe(false);
    expect(canCorrectDepositRate(fallbackDraft, "owner", "INTRACOM")).toBe(false);
    expect(canCorrectDepositRate(fallbackDraft, "owner", null)).toBe(false);
  });

  it("faux pour une facture qui n'est pas un acompte, ou un avoir", () => {
    expect(canCorrectDepositRate({ ...fallbackDraft, isDeposit: false }, "owner", "NORMAL")).toBe(false);
    expect(canCorrectDepositRate({ ...fallbackDraft, docType: "CREDIT_NOTE" }, "owner", "NORMAL")).toBe(false);
  });
});
