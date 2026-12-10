import { describe, expect, it } from "vitest";
import { maxDay, parseBankDate } from "./date";

// Table des dates de relevé (BANK-01) : motifs explicites, jours réels (années bissextiles comprises).

describe("parseBankDate : dates lues", () => {
  it.each([
    ["05/12/2026"],
    ["05-12-2026"],
    ["05.12.2026"],
    ["2026-12-05"],
    ["20261205"],
    ["05/12/26"],
    ["2026-12-05T10:00:00Z"],
    ["05/12/2026 08:15"],
    ["  05/12/2026  "],
  ])("%j donne 2026-12-05", (raw) => {
    expect(parseBankDate(raw)).toBe("2026-12-05");
  });

  it("accepte le 29/02/2028 (année bissextile)", () => {
    expect(parseBankDate("29/02/2028")).toBe("2028-02-29");
  });
});

describe("parseBankDate : dates refusées", () => {
  it.each([["31/02/2026"], ["29/02/2026"], ["13/13/2026"], ["2026-1-5"], [""], ["abc"], ["00/01/2026"]])(
    "%j donne null",
    (raw) => {
      expect(parseBankDate(raw)).toBeNull();
    },
  );
});

describe("maxDay", () => {
  it("retourne le jour le plus récent", () => {
    expect(maxDay("2026-01-05", "2026-12-05")).toBe("2026-12-05");
    expect(maxDay("2026-12-05", "2026-01-05")).toBe("2026-12-05");
  });
});
