import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { DELIVERY_STATUS_META } from "./model";

describe("entities/webhook-delivery/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("libelle les statuts de livraison en anglais, et en français ensuite", async () => {
    expect(DELIVERY_STATUS_META.PENDING.label).toBe("Pending");
    expect(DELIVERY_STATUS_META.DELIVERED.label).toBe("Delivered");
    expect(DELIVERY_STATUS_META.FAILED.label).toBe("Failed");

    await i18n.changeLanguage("fr");

    expect(DELIVERY_STATUS_META.PENDING.label).toBe("En attente");
    expect(DELIVERY_STATUS_META.DELIVERED.label).toBe("Livré");
    expect(DELIVERY_STATUS_META.FAILED.label).toBe("Échec");
  });
});
