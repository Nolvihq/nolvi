import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { clientOrgFormSchema } from "./model";

// Les messages zod sont lus au parse : la langue active à ce moment-là fait foi.

describe("entities/client-org en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("renvoie les messages de validation en anglais", () => {
    const empty = clientOrgFormSchema.safeParse({ name: " " });
    expect(empty.success ? [] : empty.error.issues.map((issue) => issue.message)).toEqual(["The name is required"]);
    const long = clientOrgFormSchema.safeParse({ name: "x".repeat(101) });
    expect(long.success ? [] : long.error.issues.map((issue) => issue.message)).toEqual([
      "The name must not exceed 100 characters",
    ]);
  });

  it("revient au français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    const empty = clientOrgFormSchema.safeParse({ name: "" });
    expect(empty.success ? [] : empty.error.issues.map((issue) => issue.message)).toEqual(["Le nom est requis"]);
  });
});
