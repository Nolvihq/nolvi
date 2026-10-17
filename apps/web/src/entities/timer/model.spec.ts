import { describe, expect, it } from "vitest";
import { TimerState } from "@kessel/shared";
import { displayedSeconds, formatClock } from "./model";

const T0 = 1_760_000_000_000;

describe("displayedSeconds", () => {
  it("PAUSED : figé sur elapsedSeconds quel que soit le temps écoulé", () => {
    expect(displayedSeconds({ state: TimerState.PAUSED, elapsedSeconds: 300 }, T0, T0 + 10_000)).toBe(300);
  });

  it("RUNNING : elapsedSeconds + secondes entières depuis dataUpdatedAt", () => {
    expect(displayedSeconds({ state: TimerState.RUNNING, elapsedSeconds: 300 }, T0, T0 + 10_900)).toBe(310);
  });

  it("RUNNING : horloge locale en retard sur dataUpdatedAt -> jamais sous elapsedSeconds", () => {
    expect(displayedSeconds({ state: TimerState.RUNNING, elapsedSeconds: 300 }, T0, T0 - 5_000)).toBe(300);
  });

  it("RUNNING : au moment exact de la réponse -> elapsedSeconds", () => {
    expect(displayedSeconds({ state: TimerState.RUNNING, elapsedSeconds: 42 }, T0, T0)).toBe(42);
  });
});

describe("formatClock", () => {
  it("0 -> 0:00:00", () => {
    expect(formatClock(0)).toBe("0:00:00");
  });

  it("3725 -> 1:02:05", () => {
    expect(formatClock(3725)).toBe("1:02:05");
  });

  it("heures non bornées : 90000 -> 25:00:00", () => {
    expect(formatClock(90_000)).toBe("25:00:00");
  });

  it("59 -> 0:00:59", () => {
    expect(formatClock(59)).toBe("0:00:59");
  });

  it("valeur négative ramenée à 0:00:00", () => {
    expect(formatClock(-5)).toBe("0:00:00");
  });
});
