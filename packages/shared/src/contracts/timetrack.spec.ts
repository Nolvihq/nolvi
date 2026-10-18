import { describe, it, expect } from "vitest";
import { isValidSirenSiret, timeEntryInvoiceLabel, TIME_ENTRY_ERRORS } from "./timetrack";

describe("isValidSirenSiret (FX-04)", () => {
  it("accepte un SIREN 9 chiffres Luhn valide", () => {
    expect(isValidSirenSiret("552100554")).toBe(true);
  });

  it("accepte un SIRET 14 chiffres Luhn valide", () => {
    expect(isValidSirenSiret("73282932000074")).toBe(true);
  });

  it("accepte le siège La Poste (Luhn ET règle %5)", () => {
    expect(isValidSirenSiret("35600000000048")).toBe(true);
  });

  it("accepte un établissement La Poste via la règle %5 (échoue Luhn pur)", () => {
    expect(isValidSirenSiret("35600009000061")).toBe(true);
  });

  it("rejette un SIREN au checksum Luhn invalide", () => {
    expect(isValidSirenSiret("552100555")).toBe(false);
  });

  it("rejette 123456789 (Luhn ko)", () => {
    expect(isValidSirenSiret("123456789")).toBe(false);
  });

  it("rejette une mauvaise longueur", () => {
    expect(isValidSirenSiret("1234567")).toBe(false);
  });

  it("rejette une valeur avec séparateurs non nettoyés", () => {
    expect(isValidSirenSiret("552 100 554")).toBe(false);
  });

  it("rejette une chaîne vide", () => {
    expect(isValidSirenSiret("")).toBe(false);
  });
});

describe("timeEntryInvoiceLabel (D-08)", () => {
  const base = {
    projectTitle: "Refonte",
    taskTitle: "Design" as string | null,
    date: "2026-10-12T00:00:00.000Z",
  };

  it("utilise la description quand elle est renseignée", () => {
    expect(timeEntryInvoiceLabel({ ...base, description: "Maquettes" })).toBe("Maquettes");
  });

  it("retire les espaces autour de la description", () => {
    expect(timeEntryInvoiceLabel({ ...base, description: "  Maquettes  " })).toBe("Maquettes");
  });

  it("repli projet - tâche - date quand la description est absente", () => {
    expect(timeEntryInvoiceLabel({ ...base, description: null })).toBe("Refonte - Design - 12/10/2026");
  });

  it("repli projet - date sans tâche", () => {
    expect(timeEntryInvoiceLabel({ ...base, description: null, taskTitle: null })).toBe(
      "Refonte - 12/10/2026",
    );
  });

  it("une description blanche est traitée comme absente", () => {
    expect(timeEntryInvoiceLabel({ ...base, description: "   " })).toBe("Refonte - Design - 12/10/2026");
  });

  it("accepte une date YYYY-MM-DD", () => {
    expect(timeEntryInvoiceLabel({ ...base, description: null, date: "2026-10-12" })).toBe(
      "Refonte - Design - 12/10/2026",
    );
  });

  it("ne renvoie jamais une chaîne vide", () => {
    expect(timeEntryInvoiceLabel({ ...base, description: "" }).length).toBeGreaterThan(0);
  });
});

describe("TIME_ENTRY_ERRORS (D-12)", () => {
  it("conserve verbatim les messages existants", () => {
    expect(TIME_ENTRY_ERRORS.INVOICED).toBe("Saisie facturée : verrouillée (TIME-07).");
    expect(TIME_ENTRY_ERRORS.NOT_FOUND).toBe("Saisie de temps introuvable dans l'organisation.");
  });

  it("expose CONCURRENT_CHANGE (CR-01)", () => {
    expect(TIME_ENTRY_ERRORS.CONCURRENT_CHANGE).toBe("Saisie modifiée entre-temps. Rechargez la page.");
  });
});
