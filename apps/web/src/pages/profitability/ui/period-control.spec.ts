import { describe, expect, it } from "vitest";
import { resolvePageWindow } from "./period-control";

const NOW = new Date("2026-03-15T10:00:00Z");

describe("resolvePageWindow", () => {
  it("résout un raccourci via la fonction partagée", () => {
    const { window, error } = resolvePageWindow("prevMonth", undefined, undefined, NOW);
    expect(window).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(error).toBeNull();
  });

  it("accepte une période personnalisée valide", () => {
    const result = resolvePageWindow("custom", "2026-01-01", "2026-03-31", NOW);
    expect(result).toEqual({ window: { from: "2026-01-01", to: "2026-03-31" }, error: null });
  });

  it("bloque une période > 12 mois avec le message dédié", () => {
    const result = resolvePageWindow("custom", "2025-01-01", "2026-03-31", NOW);
    expect(result).toEqual({ window: null, error: "La période ne peut pas dépasser 12 mois." });
  });

  it("bloque des dates inversées avec le message dédié", () => {
    const result = resolvePageWindow("custom", "2026-03-10", "2026-03-01", NOW);
    expect(result).toEqual({ window: null, error: "La date de fin doit suivre la date de début." });
  });

  it("ne lève aucune erreur tant qu'une date est manquante", () => {
    expect(resolvePageWindow("custom", "2026-03-10", undefined, NOW)).toEqual({ window: null, error: null });
    expect(resolvePageWindow("custom", undefined, undefined, NOW)).toEqual({ window: null, error: null });
  });
});
