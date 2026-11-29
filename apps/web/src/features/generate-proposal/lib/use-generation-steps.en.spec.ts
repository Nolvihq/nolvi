import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/shared/i18n";
import {
  GENERATION_STEPS,
  STEP_INTERVAL_MS,
  createGenerationStepsScheduler,
} from "./use-generation-steps";

const FRENCH_ACCENT = /[éèêàçùôî]/;

describe("étapes de génération en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("expose les 4 étapes en anglais, dans le même ordre", () => {
    expect([...GENERATION_STEPS]).toEqual([
      "Reading the brief…",
      "Extracting the scope and deliverables…",
      "Pricing from your rate card…",
      "Writing the proposal…",
    ]);
  });

  it("aucune étape anglaise ne porte d'accent français", () => {
    for (const step of GENERATION_STEPS) expect(step).not.toMatch(FRENCH_ACCENT);
  });

  it("le scheduler garde ses 4 étapes et son dwell quelle que soit la langue", () => {
    vi.useFakeTimers();
    const onStep = vi.fn();
    const scheduler = createGenerationStepsScheduler(onStep);
    scheduler.start();
    vi.advanceTimersByTime(STEP_INTERVAL_MS * (GENERATION_STEPS.length + 3));
    expect(onStep).toHaveBeenLastCalledWith(GENERATION_STEPS.length - 1);
    scheduler.stop();
    vi.useRealTimers();
  });

  it("suit un changement de langue sans recharger le module", async () => {
    expect(GENERATION_STEPS[0]).toBe("Reading the brief…");
    await i18n.changeLanguage("fr");
    expect(GENERATION_STEPS[0]).toBe("Lecture du brief…");
  });
});
