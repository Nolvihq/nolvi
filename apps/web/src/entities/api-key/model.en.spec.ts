import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { API_KEY_STATUS_META } from "./model";

describe("entities/api-key/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("libelle les statuts de clé en anglais, et en français ensuite", async () => {
    expect(API_KEY_STATUS_META.active.label).toBe("Active");
    expect(API_KEY_STATUS_META.revoked.label).toBe("Revoked");

    await i18n.changeLanguage("fr");

    expect(API_KEY_STATUS_META.revoked.label).toBe("Révoquée");
  });
});
