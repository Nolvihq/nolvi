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

    expect(verifyAndReserveInstallCode(compact.toLowerCase())).toBe("valid");
    releaseInstallCodeReservation();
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
    verifyAndReserveInstallCode(code);

    releaseInstallCodeReservation();

    expect(verifyAndReserveInstallCode(code)).toBe("valid");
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
