import { beforeEach, describe, expect, it } from "vitest";
import {
  armInstallCode,
  consumeInstallCode,
  isInstallCodeArmed,
  releaseInstallCodeReservation,
  verifyAndReserveInstallCode,
} from "./install-code";

const CODE_IN_LINE = /Code d'installation : ([A-Z0-9]{4}-[A-Z0-9]{4})\./;
const RESERVATION_SECONDS = 30;
const MAX_FAILURES = 20;

function arm(): string {
  let line = "";
  armInstallCode((l) => {
    line = l;
  });
  const code = CODE_IN_LINE.exec(line)?.[1];
  if (!code) throw new Error(`Aucun code dans la ligne : ${line}`);
  return code;
}

describe("code d'installation", () => {
  beforeEach(() => {
    consumeInstallCode();
  });

  it("journalise une seule ligne avec un code XXXX-XXXX hors des caractères ambigus", () => {
    const lines: string[] = [];

    armInstallCode((l) => lines.push(l));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Kessel : aucun compte n'existe\. Code d'installation : [A-Z2-9]{4}-[A-Z2-9]{4}\./);
    expect(lines[0]).not.toMatch(/Code d'installation : \S*[01OIL]/);
    expect(isInstallCodeArmed()).toBe(true);
  });

  it("refuse tout code tant que rien n'est armé", () => {
    expect(verifyAndReserveInstallCode("ABCD-EFGH")).toBe("invalid");
  });

  it("refuse une entrée vide, blanche, non chaîne ou démesurée", () => {
    arm();

    expect(verifyAndReserveInstallCode("")).toBe("invalid");
    expect(verifyAndReserveInstallCode("   ")).toBe("invalid");
    expect(verifyAndReserveInstallCode(undefined)).toBe("invalid");
    expect(verifyAndReserveInstallCode(12345678)).toBe("invalid");
    expect(verifyAndReserveInstallCode("A".repeat(10_000))).toBe("invalid");
  });

  it("accepte le code en minuscules, sans tiret ou avec des espaces", () => {
    const code = arm();
    const compact = code.replace("-", "");

    const token = Symbol("signup");
    expect(verifyAndReserveInstallCode(compact.toLowerCase(), new Date(), token)).toBe("valid");
    releaseInstallCodeReservation(token);
    expect(verifyAndReserveInstallCode(` ${code.toLowerCase()} `)).toBe("valid");
  });

  it("refuse un faux code sans rien réserver", () => {
    const code = arm();

    expect(verifyAndReserveInstallCode("ZZZZ-ZZZZ")).toBe("invalid");
    expect(verifyAndReserveInstallCode(code)).toBe("valid");
  });

  it("répond valid puis reserved dans les 30 s, puis valid de nouveau après 30 s", () => {
    const code = arm();
    const start = new Date("2026-11-20T10:00:00Z");
    const plus = (seconds: number): Date => new Date(start.getTime() + seconds * 1000);

    expect(verifyAndReserveInstallCode(code, start)).toBe("valid");
    expect(verifyAndReserveInstallCode(code, plus(RESERVATION_SECONDS - 1))).toBe("reserved");
    expect(verifyAndReserveInstallCode(code, plus(RESERVATION_SECONDS))).toBe("valid");
  });

  it("un faux code ne révèle pas la réservation en cours", () => {
    const code = arm();
    verifyAndReserveInstallCode(code);

    expect(verifyAndReserveInstallCode("ZZZZ-ZZZZ")).toBe("invalid");
  });

  it("libère la réservation d'un signup refusé pour une autre raison", () => {
    const code = arm();
    const token = Symbol("signup");
    verifyAndReserveInstallCode(code, new Date(), token);

    releaseInstallCodeReservation(token);

    expect(verifyAndReserveInstallCode(code)).toBe("valid");
  });

  it("ne libère que la réservation du jeton présenté", () => {
    const code = arm();
    const start = new Date("2026-11-20T10:00:00Z");
    const later = new Date(start.getTime() + (RESERVATION_SECONDS + 1) * 1000);
    const first = Symbol("first");
    const second = Symbol("second");
    expect(verifyAndReserveInstallCode(code, start, first)).toBe("valid");
    // La réservation de `first` a expiré : `second` la remplace.
    expect(verifyAndReserveInstallCode(code, later, second)).toBe("valid");

    releaseInstallCodeReservation(first);

    expect(verifyAndReserveInstallCode(code, later)).toBe("reserved");
    releaseInstallCodeReservation(second);
    expect(verifyAndReserveInstallCode(code, later)).toBe("valid");
  });

  describe("compteur global d'échecs", () => {
    it("après 20 faux essais, régénère le code (nouvelle ligne de log) : l'ancien ne passe plus", () => {
      const lines: string[] = [];
      armInstallCode((l) => lines.push(l));
      const original = CODE_IN_LINE.exec(lines[0] ?? "")?.[1] ?? "";

      for (let i = 0; i < MAX_FAILURES; i += 1) {
        expect(verifyAndReserveInstallCode("ZZZZ-ZZZZ")).toBe("invalid");
      }

      expect(lines).toHaveLength(2);
      const regenerated = CODE_IN_LINE.exec(lines[1] ?? "")?.[1] ?? "";
      expect(regenerated).not.toBe(original);
      expect(verifyAndReserveInstallCode(original)).toBe("invalid");
      expect(verifyAndReserveInstallCode(regenerated)).toBe("valid");
    });

    it("garde le code d'origine tant que le seuil n'est pas atteint", () => {
      const code = arm();

      for (let i = 0; i < MAX_FAILURES - 1; i += 1) verifyAndReserveInstallCode("ZZZZ-ZZZZ");

      expect(verifyAndReserveInstallCode(code)).toBe("valid");
    });

    it("remet le compteur à zéro après un armement", () => {
      arm();
      for (let i = 0; i < MAX_FAILURES - 1; i += 1) verifyAndReserveInstallCode("ZZZZ-ZZZZ");
      const code = arm();

      verifyAndReserveInstallCode("ZZZZ-ZZZZ");

      expect(verifyAndReserveInstallCode(code)).toBe("valid");
    });
  });

  it("devient invalide une fois consommé", () => {
    const code = arm();
    expect(verifyAndReserveInstallCode(code)).toBe("valid");

    consumeInstallCode();

    expect(isInstallCodeArmed()).toBe(false);
    expect(verifyAndReserveInstallCode(code)).toBe("invalid");
  });

  it("un nouvel armement invalide l'ancien code", () => {
    const first = arm();
    const second = arm();

    expect(second).not.toBe(first);
    expect(verifyAndReserveInstallCode(first)).toBe("invalid");
    expect(verifyAndReserveInstallCode(second)).toBe("valid");
  });
});
