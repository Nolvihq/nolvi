import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { pricingItemFormSchema } from "./model";

// Messages de validation du formulaire de tarif en anglais : évalués au parse, donc la langue active fait foi.

function messages(input: unknown): string[] {
  const result = pricingItemFormSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe("entities/pricing-item/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("signale une prestation vide en anglais", () => {
    expect(messages({ name: "", unitPrice: 500 })).toEqual(["The service is required"]);
  });

  it("signale un prix négatif en anglais", () => {
    expect(messages({ name: "Dev", unitPrice: -10 })).toEqual(["The price must be positive"]);
  });

  it("signale un prix non numérique en anglais", () => {
    expect(messages({ name: "Dev", unitPrice: "abc" })).toEqual(["The price must be a number"]);
  });

  it("garde les messages français quand la langue repasse en fr", async () => {
    await i18n.changeLanguage("fr");
    expect(messages({ name: "", unitPrice: -1 })).toEqual(["La prestation est requise", "Le prix doit être positif"]);
  });

  it("accepte un tarif valide sans changer de comportement", () => {
    expect(messages({ name: "Dev", unitPrice: 500, unit: "day" })).toEqual([]);
  });
});
