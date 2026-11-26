import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { formatTimestamp } from "./timeline";

describe("horodatage de la timeline en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("écrit « date at time » avec la date longue britannique", () => {
    expect(formatTimestamp("2026-06-13T09:05:00.000Z")).toBe("13 June 2026 at 11:05");
  });

  it("garde « à » et la date longue française en français", async () => {
    await i18n.changeLanguage("fr");
    expect(formatTimestamp("2026-06-13T09:05:00.000Z")).toBe("13 juin 2026 à 11:05");
  });

  it("rend le tiret cadratin d'une date invalide au lieu de planter", () => {
    expect(formatTimestamp("pas-une-date")).toContain("—");
  });
});

describe("compteur de consultations repliées", () => {
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("accorde au singulier et au pluriel en anglais", async () => {
    await i18n.changeLanguage("en");
    expect(i18n.t("proposals:timeline.more", { count: 1 })).toBe("+ 1 more view");
    expect(i18n.t("proposals:timeline.more", { count: 3 })).toBe("+ 3 more views");
  });

  it("accorde au singulier et au pluriel en français", () => {
    expect(i18n.t("proposals:timeline.more", { count: 1 })).toBe("+ 1 autre consultation");
    expect(i18n.t("proposals:timeline.more", { count: 2 })).toBe("+ 2 autres consultations");
  });
});
