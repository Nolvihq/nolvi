import { describe, it, expect } from "vitest";
import {
  TimerState,
  computeElapsedSeconds,
  elapsedToMinutes,
  isLongTimer,
  TIMER_ERRORS,
} from "./timer";

const NOW = new Date("2026-10-14T10:00:00.000Z");
const secondsAgo = (s: number): Date => new Date(NOW.getTime() - s * 1000);

describe("computeElapsedSeconds", () => {
  it("PAUSED renvoie l'accumulé, quel que soit now", () => {
    const t = { state: TimerState.PAUSED, accumulatedSeconds: 300, segmentStartedAt: null };
    expect(computeElapsedSeconds(t, NOW)).toBe(300);
    expect(computeElapsedSeconds(t, new Date("2030-01-01T00:00:00Z"))).toBe(300);
  });

  it("RUNNING ajoute le segment en cours", () => {
    const t = { state: TimerState.RUNNING, accumulatedSeconds: 300, segmentStartedAt: secondsAgo(60) };
    expect(computeElapsedSeconds(t, NOW)).toBe(360);
  });

  it("RUNNING tronque le segment aux secondes entières", () => {
    const t = {
      state: TimerState.RUNNING,
      accumulatedSeconds: 0,
      segmentStartedAt: new Date(NOW.getTime() - 59_999),
    };
    expect(computeElapsedSeconds(t, NOW)).toBe(59);
  });

  it("RUNNING avec segmentStartedAt dans le futur ne devient jamais négatif", () => {
    const t = {
      state: TimerState.RUNNING,
      accumulatedSeconds: 300,
      segmentStartedAt: new Date(NOW.getTime() + 120_000),
    };
    expect(computeElapsedSeconds(t, NOW)).toBe(300);
  });

  it("RUNNING sans segmentStartedAt renvoie l'accumulé", () => {
    const t = { state: TimerState.RUNNING, accumulatedSeconds: 42, segmentStartedAt: null };
    expect(computeElapsedSeconds(t, NOW)).toBe(42);
  });
});

describe("elapsedToMinutes (D-03, A2)", () => {
  it.each([
    [0, 1, false],
    [29, 1, false],
    [90, 2, false],
    [149, 2, false],
    [86_400, 1440, false],
    [86_431, 1440, true],
    [108_000, 1440, true],
  ])("%d s -> %d min (truncated=%s)", (seconds, minutes, truncated) => {
    expect(elapsedToMinutes(seconds)).toEqual({ minutes, truncated });
  });
});

describe("isLongTimer", () => {
  it("10 h pile -> true", () => {
    expect(isLongTimer(36_000, "2026-10-14", "2026-10-14")).toBe(true);
  });

  it("9 h 59 min le même jour -> false", () => {
    expect(isLongTimer(35_940, "2026-10-14", "2026-10-14")).toBe(false);
  });

  it("démarré hier avec 1 h -> true", () => {
    expect(isLongTimer(3_600, "2026-10-13", "2026-10-14")).toBe(true);
  });
});

describe("TIMER_ERRORS", () => {
  it("messages stables et non vides", () => {
    for (const msg of Object.values(TIMER_ERRORS)) expect(msg.length).toBeGreaterThan(0);
  });
});
