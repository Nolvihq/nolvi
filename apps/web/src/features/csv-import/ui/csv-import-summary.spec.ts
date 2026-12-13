import { describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";

describe("ImportSummary translations", () => {
  it("uses the singular French form for one imported contact", () => {
    expect(i18n.t("organisations:import.summary.imported", { count: 1 })).toBe(
      "1 contact importé",
    );
  });

  it("uses the plural French form for several imported contacts", () => {
    expect(i18n.t("organisations:import.summary.imported", { count: 2 })).toBe(
      "2 contacts importés",
    );
  });
});
