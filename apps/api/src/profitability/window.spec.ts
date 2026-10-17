import { describe, it, expect } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { isPartialMonth, parseWindow, windowDays } from "./window";

const NOW = new Date("2026-10-17T10:00:00Z");

describe("parseWindow", () => {
  it("applique la fenêtre par défaut de 90 jours quand rien n'est fourni", () => {
    expect(parseWindow(undefined, undefined, NOW)).toEqual({
      from: "2026-07-20",
      to: "2026-10-17",
      days: 90,
    });
  });

  it("renvoie la fenêtre fournie avec son nombre de jours inclusif", () => {
    expect(parseWindow("2026-01-01", "2026-03-31", NOW)).toEqual({
      from: "2026-01-01",
      to: "2026-03-31",
      days: 90,
    });
  });

  it("rejette plus de 12 mois", () => {
    expect(() => parseWindow("2026-01-01", "2027-01-01", NOW)).toThrow(BadRequestException);
    expect(() => parseWindow("2026-01-01", "2027-01-01", NOW)).toThrow(
      "La période ne peut pas dépasser 12 mois.",
    );
  });

  it("rejette une fenêtre inversée", () => {
    expect(() => parseWindow("2026-03-02", "2026-03-01", NOW)).toThrow(
      "La date de fin doit suivre la date de début.",
    );
  });

  it("rejette une fenêtre partielle", () => {
    expect(() => parseWindow("2026-03-01", undefined, NOW)).toThrow(BadRequestException);
    expect(() => parseWindow(undefined, "2026-03-01", NOW)).toThrow(
      "Période invalide : dates attendues au format AAAA-MM-JJ.",
    );
  });

  it("rejette une date invalide", () => {
    expect(() => parseWindow("2026-02-30", "2026-03-01", NOW)).toThrow(
      "Période invalide : dates attendues au format AAAA-MM-JJ.",
    );
  });
});

describe("windowDays", () => {
  it("compte les jours de façon inclusive", () => {
    expect(windowDays("2026-02-01", "2026-02-28")).toBe(28);
    expect(windowDays("2026-05-05", "2026-05-05")).toBe(1);
  });

  it("n'est pas faussé par un changement d'heure", () => {
    expect(windowDays("2026-03-01", "2026-03-31")).toBe(31);
    expect(windowDays("2026-10-01", "2026-10-31")).toBe(31);
  });
});

describe("isPartialMonth", () => {
  it("vrai pour le mois de début quand from n'est pas le 1er", () => {
    expect(isPartialMonth("2026-01", "2026-01-15", "2026-03-31")).toBe(true);
  });

  it("faux pour un mois intérieur complet", () => {
    expect(isPartialMonth("2026-02", "2026-01-15", "2026-03-31")).toBe(false);
  });

  it("vrai pour le mois de fin quand to n'est pas le dernier jour", () => {
    expect(isPartialMonth("2026-03", "2026-01-01", "2026-03-30")).toBe(true);
  });

  it("faux pour le mois de fin quand to est le dernier jour", () => {
    expect(isPartialMonth("2026-03", "2026-01-01", "2026-03-31")).toBe(false);
  });
});
