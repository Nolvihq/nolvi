import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EINVOICE_ERROR_CODE,
  INVOICE_TRANSMISSION_STATUSES,
  TRANSMISSION_EVENT_KINDS,
  TRANSMISSION_LIFECYCLE_CODES,
} from "./einvoicing";

// Garde de dérive entre le contrat partagé et le schéma Prisma (un enum renommé d'un côté seulement échoue ici).
const SCHEMA = readFileSync(new URL("../../db/prisma/schema.prisma", import.meta.url), "utf8");

function prismaEnumMembers(name: string): string[] {
  const match = new RegExp(`enum ${name} \\{([^}]*)\\}`).exec(SCHEMA);
  if (!match) throw new Error(`enum ${name} introuvable dans schema.prisma`);
  return match[1]
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("//"));
}

describe("contrat einvoicing: parité avec les enums Prisma", () => {
  it("INVOICE_TRANSMISSION_STATUSES reprend exactement enum InvoiceTransmissionStatus, ordre compris", () => {
    expect([...INVOICE_TRANSMISSION_STATUSES]).toEqual(prismaEnumMembers("InvoiceTransmissionStatus"));
  });

  it("TRANSMISSION_EVENT_KINDS reprend exactement enum InvoiceTransmissionEventKind", () => {
    expect([...TRANSMISSION_EVENT_KINDS]).toEqual(prismaEnumMembers("InvoiceTransmissionEventKind"));
  });
});

describe("contrat einvoicing: constantes", () => {
  it("TRANSMISSION_LIFECYCLE_CODES va de 200 à 213 sans trou (14 valeurs)", () => {
    expect(TRANSMISSION_LIFECYCLE_CODES).toHaveLength(14);
    expect([...TRANSMISSION_LIFECYCLE_CODES]).toEqual(Array.from({ length: 14 }, (_, i) => String(200 + i)));
  });

  it("chaque valeur de EINVOICE_ERROR_CODE est égale à sa clé", () => {
    for (const [key, value] of Object.entries(EINVOICE_ERROR_CODE)) {
      expect(value).toBe(key);
    }
  });
});
