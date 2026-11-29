import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { WEBHOOK_EVENT_OPTIONS, addEndpointSchema } from "./model";

// Les libellés d'événements et les messages de validation sont lus à l'appel : la langue active fait foi.

const labels = () => WEBHOOK_EVENT_OPTIONS.map((option) => option.label);

describe("entities/webhook-endpoint/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("libelle les événements en anglais sans toucher aux valeurs d'API", () => {
    expect(labels()).toEqual(["Deal created", "Proposal signed", "Project created", "Payment received"]);
    expect(WEBHOOK_EVENT_OPTIONS.map((option) => option.value)).toEqual([
      "deal.created",
      "proposal.signed",
      "project.created",
      "payment.received",
    ]);
  });

  it("renvoie les messages de validation en anglais", () => {
    const result = addEndpointSchema.safeParse({ url: "pas une url", events: [] });

    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((issue) => issue.message);
      expect(messages).toContain("Invalid URL");
      expect(messages).toContain("Select at least one event");
    }
  });

  it("revient au français quand la langue repasse en fr", async () => {
    await i18n.changeLanguage("fr");

    expect(labels()).toEqual(["Deal créé", "Proposition signée", "Projet créé", "Paiement reçu"]);
    const result = addEndpointSchema.safeParse({ url: "pas une url", events: [] });
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain("Sélectionnez au moins un événement");
    }
  });
});
