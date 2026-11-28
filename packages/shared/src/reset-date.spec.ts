import { describe, expect, it } from "vitest";
import { formatResetDate } from "./reset-date";

describe("formatResetDate (05 IN-06)", () => {
  it("rend le premier du mois avec « 1er » en français et l'année, heure de Paris", () => {
    // 23:00 UTC le 30 novembre = minuit à Paris, donc le 1er décembre.
    expect(formatResetDate("2026-11-30T23:00:00.000Z", "fr")).toBe("1er décembre 2026");
  });

  it("rend le premier du mois sans « er » en anglais", () => {
    expect(formatResetDate("2026-11-30T23:00:00.000Z", "en")).toBe("1 December 2026");
  });

  it("rend un autre jour sans ordinal, dans les deux langues", () => {
    expect(formatResetDate("2026-11-14T10:00:00.000Z", "fr")).toBe("14 novembre 2026");
    expect(formatResetDate("2026-11-14T10:00:00.000Z", "en")).toBe("14 November 2026");
  });
});
