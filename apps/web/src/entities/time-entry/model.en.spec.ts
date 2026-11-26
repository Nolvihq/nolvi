import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TIME_ENTRY_ERRORS, TIMER_ERRORS, TimeEntryStatus, weekBounds, type TimeEntryViewDto } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { commitCell, dayHeader, DURATION_MESSAGES, refusalMessage, weekLabel } from "./model";

// Messages, libellés de semaine et refus du serveur : ils suivent la langue active (I18N-01).

const DESCRIBED_ENTRY = {
  id: "e1",
  status: TimeEntryStatus.DRAFT,
  invoicedAt: null,
  durationMinutes: 60,
  description: "Revue",
} as unknown as TimeEntryViewDto;

describe("modèle des saisies en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les messages de durée en anglais", () => {
    expect(DURATION_MESSAGES.invalid).toBe("Invalid duration. Enter for example 1:30, 1h30 or 1.5.");
    expect(DURATION_MESSAGES.max).toBe("An entry cannot exceed 24 h.");
    expect(DURATION_MESSAGES.min).toBe("The duration must be at least 1 minute.");
  });

  it("refuse la suppression d'une saisie décrite en anglais", () => {
    expect(commitCell("0", [DESCRIBED_ENTRY])).toEqual({
      kind: "refuse-description",
      message: "This entry has a description: delete it from the line details in the List tab.",
    });
  });

  it.each([
    ["2026-10-14", "Week of 12 to 18 October 2026"],
    ["2026-12-31", /^Week of 28 Dec 2026 to 3 Jan 2027$/],
  ] as const)("libelle la semaine de %s en anglais", (day, expected) => {
    const label = weekLabel(weekBounds(day));
    if (typeof expected === "string") expect(label).toBe(expected);
    else expect(label).toMatch(expected);
  });

  it("donne les jours en anglais", () => {
    expect(dayHeader("2026-10-12")).toEqual({ short: "Mon 12", full: "Monday 12 October" });
  });

  it("affiche le refus du serveur depuis son code, en anglais", () => {
    const error = new ApiError(403, { code: "NOT_AUTHOR" });
    expect(refusalMessage(error)).toBe("Only the author can edit this entry.");
  });

  it("couvre tous les codes de refus des saisies et du chrono", () => {
    for (const code of [...Object.keys(TIME_ENTRY_ERRORS), ...Object.keys(TIMER_ERRORS)]) {
      expect(refusalMessage(new ApiError(409, { code }))).not.toBe(`time-entry:errors.${code}`);
      expect(i18n.exists(`time-entry:errors.${code}`)).toBe(true);
    }
  });

  it("ignore un refus sans code connu", () => {
    expect(refusalMessage(new ApiError(403, { message: "x" }))).toBeNull();
    expect(refusalMessage(new ApiError(500))).toBeNull();
    expect(refusalMessage(new Error("réseau"))).toBeNull();
  });

  it("garde les textes français par défaut", async () => {
    await i18n.changeLanguage("fr");
    expect(refusalMessage(new ApiError(403, { code: "NOT_AUTHOR" }))).toBe(TIME_ENTRY_ERRORS.NOT_AUTHOR);
    expect(refusalMessage(new ApiError(409, { code: "CONCURRENT" }))).toBe(TIMER_ERRORS.CONCURRENT);
    expect(weekLabel(weekBounds("2026-10-14"))).toBe("Semaine du 12 au 18 octobre 2026");
  });
});
