import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import {
  initialRecipient,
  invoiceSentToast,
  recipientOptions,
  reminderSentToast,
  sendDialogCopy,
  sendErrorMessage,
  validateSendForm,
} from "./model";

const contact = (email: string, clientOrgId: string | null) => ({ email, clientOrgId });

describe("recipientOptions / initialRecipient", () => {
  const contacts = [
    contact("a@x.fr", "c1"),
    contact("a@x.fr", "c1"),
    contact("", "c1"),
    contact("b@x.fr", "c2"),
    contact("c@x.fr", "c1"),
  ];

  it("garde les emails uniques et non vides du client", () => {
    expect(recipientOptions(contacts, "c1")).toEqual(["a@x.fr", "c@x.fr"]);
  });
  it("vide sans client", () => {
    expect(recipientOptions(contacts, null)).toEqual([]);
  });
  it("pré-remplit seulement quand il n'y a qu'un email", () => {
    expect(initialRecipient(recipientOptions(contacts, "c2"))).toBe("b@x.fr");
    expect(initialRecipient(recipientOptions(contacts, "c1"))).toBe("");
    expect(initialRecipient([])).toBe("");
  });
});

describe("validateSendForm", () => {
  it("refuse une adresse invalide", () => {
    expect(validateSendForm({ to: "x", locale: "fr" })).toEqual({ to: "Saisissez une adresse email valide." });
  });
  it("accepte une adresse valide", () => {
    expect(validateSendForm({ to: "a@b.fr", locale: "en" })).toEqual({});
  });
});

describe("sendErrorMessage", () => {
  it("413 -> PDF trop lourd, quel que soit le mode", () => {
    const expected = "Le PDF dépasse 10 Mo : copiez le lien de paiement et envoyez la facture manuellement.";
    expect(sendErrorMessage(new ApiError(413), "invoice")).toBe(expected);
    expect(sendErrorMessage(new ApiError(413), "reminder")).toBe(expected);
  });
  it("autres erreurs selon le mode", () => {
    expect(sendErrorMessage(new ApiError(502), "invoice")).toBe(
      "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.",
    );
    expect(sendErrorMessage(new Error("x"), "reminder")).toBe("Impossible d'envoyer la relance. Réessayez.");
  });
});

describe("sendDialogCopy", () => {
  it("mode facture", () => {
    const copy = sendDialogCopy("invoice", { number: "FA-1", paid: false });
    expect(copy.title).toBe("Envoyer la facture FA-1 par email");
    expect(copy.description).toContain("un lien de paiement valable 30 jours");
    expect(copy.summary).toBe("Pièces jointes : FA-1.pdf (Factur-X si disponible). Lien de paiement inclus.");
    expect(copy.submit).toBe("Envoyer l'email");
    expect(copy.pending).toBe("Envoi…");
  });
  it("facture payée : pas de lien", () => {
    const copy = sendDialogCopy("invoice", { number: "FA-1", paid: true });
    expect(copy.description).toBe("Le client recevra la facture en PDF.");
    expect(copy.summary).not.toContain("Lien de paiement");
  });
  it("mode relance", () => {
    const copy = sendDialogCopy("reminder", { number: "FA-1", paid: false });
    expect(copy.title).toBe("Relancer le client pour la facture FA-1");
    expect(copy.submit).toBe("Envoyer la relance");
  });
});

describe("toasts de succès", () => {
  it("copies de l'UI-SPEC, sans lien", () => {
    expect(invoiceSentToast("FA-1", "a@b.fr")).toBe("Facture FA-1 envoyée à a@b.fr.");
    expect(reminderSentToast("a@b.fr")).toBe("Relance envoyée à a@b.fr.");
  });
});
