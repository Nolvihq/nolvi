import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FACTURX_STORED_TEXT,
  facturxErrorMessage,
  type FacturxErrorMessage,
} from "../apps/web/src/pages/invoice-detail/lib/facturx-error";

// Carte code-vers-libellé du diagnostic Factur-X persisté (I18N-01, hypothèse A-B19 révisée) : cas de la carte,
// garde de dérive contre les deux fichiers qui écrivent le texte, et contrôle des catalogues fr et en.
// Lecture du système de fichiers seulement : aucune base, aucun réseau.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FINALIZATION_SERVICE = "apps/api/src/invoices/invoice-finalization.service.ts";
const FACTURX_PAYLOAD = "packages/invoicing/src/facturx-payload.ts";
const FR_CATALOGUE = "apps/web/src/locales/fr/invoice-detail.json";
const EN_CATALOGUE = "apps/web/src/locales/en/invoice-detail.json";
const KEY_PREFIX = "invoice-detail:";
const FRENCH_ACCENT = /[àâäçéèêëîïôöùûüÿœ]/i;

const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const catalogue = (path: string): unknown => JSON.parse(read(path));

function valueAt(json: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, segment) => {
    if (node && typeof node === "object") return (node as Record<string, unknown>)[segment];
    return undefined;
  }, json);
}

// Interpolation i18next à double accolade, suffisante pour les valeurs de ces clés.
function interpolate(template: string, values: Record<string, string> = {}): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => values[name] ?? "");
}

const { service, storage, payloadPrefix, notIssued, depositUnpaid, brCo10Head, brCo10Separator } = FACTURX_STORED_TEXT;
const BR_CO_10 = `${payloadPrefix}${brCo10Head}16.66${brCo10Separator}16.67`;

// Un cas par diagnostic que l'API écrit aujourd'hui, avec le texte stocké complet.
const STORED_CASES: ReadonlyArray<{ name: string; stored: string; expected: FacturxErrorMessage }> = [
  { name: "service indisponible", stored: service, expected: { key: "invoice-detail:facturx.error.service" } },
  { name: "échec de stockage", stored: storage, expected: { key: "invoice-detail:facturx.error.storage" } },
  {
    name: "facture non émise",
    stored: `${payloadPrefix}${notIssued}`,
    expected: { key: "invoice-detail:facturx.error.payload_not_issued" },
  },
  {
    name: "acompte sans date d'encaissement figée",
    stored: `${payloadPrefix}${depositUnpaid}`,
    expected: { key: "invoice-detail:facturx.error.payload_deposit_unpaid" },
  },
  {
    name: "BR-CO-10 avec ses deux montants",
    stored: BR_CO_10,
    expected: { key: "invoice-detail:facturx.error.payload_br_co_10", values: { lineSum: "16.66", ht: "16.67" } },
  },
  {
    name: "refus du payload avec un autre texte",
    stored: `${payloadPrefix}texte inattendu`,
    expected: { key: "invoice-detail:facturx.error.payload_unknown", values: { detail: "texte inattendu" } },
  },
  {
    name: "BR-CO-10 dont un montant n'est pas un décimal",
    stored: `${payloadPrefix}${brCo10Head}abc${brCo10Separator}16.67`,
    expected: {
      key: "invoice-detail:facturx.error.payload_unknown",
      values: { detail: `${brCo10Head}abc${brCo10Separator}16.67` },
    },
  },
  {
    name: "texte stocké inconnu",
    stored: "Autre raison persistée",
    expected: { key: "invoice-detail:facturx.error.unknown", values: { raw: "Autre raison persistée" } },
  },
];

const ALL_KEYS = [
  "service",
  "storage",
  "payload_not_issued",
  "payload_deposit_unpaid",
  "payload_br_co_10",
  "payload_unknown",
  "unknown",
].map((name) => `facturx.error.${name}`);

describe("facturxErrorMessage", () => {
  it("renvoie null sans diagnostic stocké", () => {
    expect(facturxErrorMessage(null)).toBeNull();
  });

  it.each(STORED_CASES)("associe $name à sa clé", ({ stored, expected }) => {
    expect(facturxErrorMessage(stored)).toEqual(expected);
  });

  it("ne reconnaît pas un texte connu précédé d'un autre préfixe", () => {
    expect(facturxErrorMessage(`  ${service}`)?.key).toBe("invoice-detail:facturx.error.unknown");
  });
});

describe("dérive des textes sources", () => {
  const finalization = read(FINALIZATION_SERVICE);
  const payload = read(FACTURX_PAYLOAD);
  const sources = `${finalization}\n${payload}`;

  it.each([
    ["service", service, finalization],
    ["stockage", storage, finalization],
    ["préfixe du payload", payloadPrefix, finalization],
    ["facture non émise", notIssued, payload],
    ["acompte sans encaissement figé", depositUnpaid, payload],
    ["tête de BR-CO-10", brCo10Head, payload],
    ["séparateur de BR-CO-10", brCo10Separator, payload],
  ])("%s figure mot pour mot dans le fichier source de l'API", (_name, text, source) => {
    expect(source).toContain(text);
  });

  it("garde chaque texte de la carte dans l'un des deux fichiers", () => {
    for (const text of Object.values(FACTURX_STORED_TEXT)) expect(sources).toContain(text);
  });
});

describe("catalogues invoice-detail", () => {
  const fr = catalogue(FR_CATALOGUE);
  const en = catalogue(EN_CATALOGUE);

  it("porte chaque clé de la carte en fr et en", () => {
    for (const key of ALL_KEYS) {
      expect(typeof valueAt(fr, key), `fr ${key}`).toBe("string");
      expect(typeof valueAt(en, key), `en ${key}`).toBe("string");
    }
  });

  it("ne renvoie que des clés présentes au catalogue", () => {
    for (const { stored } of STORED_CASES) {
      const key = facturxErrorMessage(stored)?.key ?? "";
      expect(key.startsWith(KEY_PREFIX)).toBe(true);
      expect(ALL_KEYS).toContain(key.slice(KEY_PREFIX.length));
    }
  });

  it.each(STORED_CASES)("rend en français le texte stocké à l'octet près : $name", ({ stored }) => {
    const message = facturxErrorMessage(stored);
    const template = String(valueAt(fr, message?.key.slice(KEY_PREFIX.length) ?? ""));
    expect(interpolate(template, message?.values)).toBe(stored);
  });

  it("ne met aucune lettre accentuée française dans les valeurs anglaises", () => {
    for (const key of ALL_KEYS) expect(FRENCH_ACCENT.test(String(valueAt(en, key))), `en ${key}`).toBe(false);
  });

  it("ne montre jamais le texte stocké en anglais", () => {
    for (const { stored } of STORED_CASES) {
      const message = facturxErrorMessage(stored);
      const template = String(valueAt(en, message?.key.slice(KEY_PREFIX.length) ?? ""));
      const rendered = interpolate(template, message?.values);
      expect(rendered, stored).not.toContain(stored);
      expect(rendered).not.toContain("Payload Factur-X");
    }
  });

  it("garde les deux montants de BR-CO-10 dans la phrase anglaise", () => {
    const message = facturxErrorMessage(BR_CO_10);
    const rendered = interpolate(String(valueAt(en, "facturx.error.payload_br_co_10")), message?.values);
    expect(rendered).toContain("16.66");
    expect(rendered).toContain("16.67");
  });
});
