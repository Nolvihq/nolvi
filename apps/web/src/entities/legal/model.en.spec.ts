import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import {
  clientOrgEditSchema,
  contactEmailInvalidMessage,
  contactEmailMissingHint,
  issuableClientErrors,
  operationCategoryLabel,
  requiredMessage,
  sirenMismatchMessage,
  validateClientSiren,
  validateSellerLegalForm,
  validateSellerSiret,
} from "./model";

// Messages de l'identité légale en anglais : résolus à l'appel, donc la langue active à ce moment-là fait foi.

const VALID_SIREN = "552100554";

const emptyClient = { country: "FR", siren: "", street: "", postalCode: "", city: "", isPublicEntity: false };

const emptySeller = {
  siret: "",
  legalStreet: "",
  legalPostalCode: "",
  legalCity: "",
  legalCountry: "",
  defaultOperationCategory: "SERVICES" as const,
  vatOnDebits: false,
  routingAddress: "",
};

describe("entities/legal/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("renvoie les erreurs du SIRET vendeur et du SIREN client en anglais", () => {
    expect(validateSellerSiret("abc")).toBe("Enter a valid SIRET of 14 digits.");
    expect(validateClientSiren("123")).toBe("Enter 9 digits (SIREN) or 14 digits (SIRET).");
    expect(validateClientSiren("123456789")).toBe("Invalid number: the check digit is incorrect.");
  });

  it("renvoie les champs requis et le code pays en anglais", () => {
    expect(validateSellerLegalForm(emptySeller)).toMatchObject({
      siret: "Enter a valid SIRET of 14 digits.",
      legalStreet: "Required field.",
      legalCountry: "Required field.",
    });
    expect(validateSellerLegalForm({ ...emptySeller, legalCountry: "FRA" }).legalCountry).toBe(
      "2-letter country code (for example FR).",
    );
  });

  it("renvoie l'adresse de routage invalide en anglais", () => {
    const errors = validateSellerLegalForm({ ...emptySeller, siret: "55210055400005", routingAddress: "999" });
    expect(errors.routingAddress).toMatch(/^Invalid address: it must start with your SIREN/);
  });

  it("signale la checklist client en anglais, entité publique comprise", () => {
    expect(issuableClientErrors(emptyClient, true).siren).toBe("SIREN/SIRET required for a French client.");
    expect(issuableClientErrors({ ...emptyClient, siren: VALID_SIREN, isPublicEntity: true }, true).siren).toBe(
      "A 14-digit SIRET is required for a public entity.",
    );
  });

  it("traduit les messages du schéma zod au moment du parse", async () => {
    const base = { name: "", country: "FRA", isPublicEntity: false, routingAddress: "" };
    const result = clientOrgEditSchema.safeParse(base);
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((issue) => issue.message);
      expect(messages).toContain("Name required.");
      expect(messages).toContain("2-letter country code (for example FR).");
    }
    await i18n.changeLanguage("fr");
    const fr = clientOrgEditSchema.safeParse(base);
    if (!fr.success) expect(fr.error.issues.map((issue) => issue.message)).toContain("Nom requis.");
  });

  it("traduit l'email de contact et le libellé des catégories", () => {
    expect(requiredMessage()).toBe("Required field.");
    expect(contactEmailInvalidMessage()).toBe("Enter a valid email address.");
    expect(contactEmailMissingHint()).toMatch(/^Enter a contact email/);
    expect(operationCategoryLabel("SERVICES")).toBe("Provision of services");
    expect(operationCategoryLabel("GOODS")).toBe("Delivery of goods");
    expect(operationCategoryLabel("MIXED")).toBe("Goods and services");
  });

  it("renvoie le refus SIREN_MISMATCH en anglais", () => {
    const body = { code: "SIREN_MISMATCH", paSiren: "552100554", orgSiren: "732829320" };

    expect(sirenMismatchMessage({ status: 409, body })).toBe(
      "This SIRET has a different SIREN from the connected approved platform. Disconnect the platform in the e-invoicing settings first, then change the SIRET.",
    );
  });

  it("n'emploie aucune lettre accentuée française dans les messages", () => {
    const all = [
      requiredMessage(),
      contactEmailInvalidMessage(),
      contactEmailMissingHint(),
      sirenMismatchMessage({ status: 409, body: { code: "SIREN_MISMATCH" } }),
      validateSellerSiret(""),
      validateClientSiren("1"),
      operationCategoryLabel("MIXED"),
    ].join(" ");
    expect(all).not.toMatch(/[àâçéèêëîïôûù\u2013\u2014]/i);
  });
});
