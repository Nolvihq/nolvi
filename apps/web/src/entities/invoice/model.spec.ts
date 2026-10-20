import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import {
  canIssue,
  conflictInvoiceId,
  daysOverdue,
  deliveryAddressErrors,
  EMPTY_DELIVERY_ADDRESS,
  isDeliverySectionVisible,
  legalMissingFromError,
  toDeliveryAddressPayload,
  deriveInvoiceDisplayStatus,
  formatQuantity,
  invoiceActionFlags,
  formatDateParis,
  formatVatRate,
  invoiceTitle,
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
