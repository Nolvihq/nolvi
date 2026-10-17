import { describe, it, expect } from "vitest";
import {
  parseDuration,
  formatDuration,
  validateMinutes,
  weekBounds,
  shiftWeek,
  isoWeekNumber,
  MAX_ENTRY_MINUTES,
  MIN_ENTRY_MINUTES,
} from "./time-grid";

describe("parseDuration (D-09)", () => {
  it.each([
    ["1:30", 90],
    ["0:05", 5],
    ["1h30", 90],
    ["1h", 60],
    ["1h30m", 90],
    ["45m", 45],
    ["45min", 45],
    ["1,5", 90],
    ["1.5", 90],
    ["2", 120],
    [" 1:30 ", 90],
    ["1.1", 66],
  ])("parse %j -> %d minutes", (input, expected) => {
    expect(parseDuration(input)).toBe(expected);
  });

  it.each(["", "abc", "1:75", "1.5.5", "-1", "1e3", ":", "1:", "1,5h2"])(
    "rejette %j (null)",
    (input) => {
      expect(parseDuration(input)).toBeNull();
    },
  );

  it("reste rapide sur une entrée pathologique (pas de ReDoS)", () => {
    const start = Date.now();
    parseDuration("1" + " ".repeat(50_000) + "x");
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0:00"],
    [5, "0:05"],
    [90, "1:30"],
    [1440, "24:00"],
  ])("formate %d min en %s", (minutes, expected) => {
    expect(formatDuration(minutes)).toBe(expected);
  });
});

describe("validateMinutes", () => {
  it("expose les bornes 1..1440", () => {
    expect(MIN_ENTRY_MINUTES).toBe(1);
    expect(MAX_ENTRY_MINUTES).toBe(1440);
  });
  it.each([
    [0, "min"],
    [1, "ok"],
    [1440, "ok"],
    [1441, "max"],
  ])("%d -> %s", (minutes, expected) => {
    expect(validateMinutes(minutes)).toBe(expected);
  });
});

describe("weekBounds (lundi..dimanche)", () => {
  it("mercredi 2026-10-14 -> 12..18 octobre", () => {
    const w = weekBounds("2026-10-14");
    expect(w.from).toBe("2026-10-12");
    expect(w.to).toBe("2026-10-18");
    expect(w.days).toHaveLength(7);
  });

  it("un lundi renvoie lui-même comme début", () => {
    expect(weekBounds("2026-10-12").from).toBe("2026-10-12");
  });

  it("un dimanche renvoie le lundi précédent", () => {
    const w = weekBounds("2026-10-18");
    expect(w.from).toBe("2026-10-12");
    expect(w.to).toBe("2026-10-18");
  });

  it.each(["2026-03-29", "2026-10-25"])("semaine du changement d'heure %s : 7 jours distincts consécutifs", (d) => {
    const w = weekBounds(d);
    expect(new Set(w.days).size).toBe(7);
    for (let i = 1; i < 7; i++) {
      const prev = Date.parse(`${w.days[i - 1]}T00:00:00Z`);
      const cur = Date.parse(`${w.days[i]}T00:00:00Z`);
      expect(cur - prev).toBe(86_400_000);
    }
    expect(w.days[6]).toBe(d);
  });

  it("jette RangeError sur date invalide", () => {
    expect(() => weekBounds("2026-02-31")).toThrow(RangeError);
    expect(() => weekBounds("abc")).toThrow(RangeError);
  });
});

describe("shiftWeek", () => {
  it("+1 semaine", () => {
    expect(shiftWeek("2026-10-12", 1)).toBe("2026-10-19");
  });
  it("-1 semaine", () => {
    expect(shiftWeek("2026-10-12", -1)).toBe("2026-10-05");
  });
  it("passe le nouvel an", () => {
    expect(shiftWeek("2026-12-28", 1)).toBe("2027-01-04");
  });
});

describe("isoWeekNumber", () => {
  it.each([
    ["2026-10-14", 42],
    ["2026-01-01", 1],
    ["2026-12-31", 53],
    ["2027-01-01", 53],
    ["2027-01-04", 1],
  ])("%s -> semaine %d", (ymd, expected) => {
    expect(isoWeekNumber(ymd)).toBe(expected);
  });
});
