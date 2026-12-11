import { describe, expect, it } from "vitest";
import { parseAmountToCents } from "./amount";

// Table des montants de relevé (BANK-01) : formats français et internationaux, signes, symboles, refus.
// Un montant ambigu ou trop précis est refusé, jamais deviné.

describe("parseAmountToCents : montants lus", () => {
  it.each([
    ["1 234,56", 123_456],
    ["1234.56", 123_456],
    ["1.234,56", 123_456],
    ["1,234.56", 123_456],
    ["+12,00", 1_200],
    ["-49,90", -4_990],
    ["(5,00)", -500],
    ["1 234,56 €", 123_456],
    ["EUR 1234,56", 123_456],
    ["1 234,56", 123_456],
    ["1 234,56", 123_456],
    ["0,1", 10],
    ["12", 1_200],
    ["0,00", 0],
  ])("%j donne %i centimes", (raw, cents) => {
    expect(parseAmountToCents(raw)).toEqual({ ok: true, cents });
  });
});

describe("parseAmountToCents : montants refusés", () => {
  it.each([["1.234"]])("%j est ambiguous (un millier ou trois décimales), jamais deviné", (raw) => {
    expect(parseAmountToCents(raw)).toEqual({ ok: false, reason: "ambiguous" });
  });

  it.each([["12,345"], ["12.3456"]])("%j est too_precise", (raw) => {
    expect(parseAmountToCents(raw)).toEqual({ ok: false, reason: "too_precise" });
  });

  it.each([[""], ["abc"], ["1,2,3"], ["--5"], ["12,3x"]])("%j est invalid", (raw) => {
    expect(parseAmountToCents(raw)).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuse un montant au-delà de la borne de la colonne Int (invalid)", () => {
    expect(parseAmountToCents("21 474 836,48")).toEqual({ ok: false, reason: "invalid" });
  });
});
