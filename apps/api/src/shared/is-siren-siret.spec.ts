import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { IsSirenSiret } from "./is-siren-siret";

const DEFAULT_MESSAGE = "SIREN/SIRET invalide (9 ou 14 chiffres, checksum Luhn).";

// Valeurs Luhn valides reprises de packages/shared/src/contracts/timetrack.spec.ts.
const VALID_SIREN = "552100554";
const VALID_SIRET = "73282932000074";
const BAD_CHECKSUM = "552100555";

// Classes de test minimales : on ne teste que le décorateur, pas l'algorithme de Luhn.
class Target {
  @IsSirenSiret()
  siren!: unknown;
}

class TargetWithMessage {
  @IsSirenSiret({ message: "message personnalisé" })
  siren!: unknown;
}

function build<T extends object>(Cls: new () => T, value: unknown): T {
  const instance = new Cls() as T & { siren: unknown };
  instance.siren = value;
  return instance;
}

describe("IsSirenSiret", () => {
  it("n'émet aucune erreur pour un SIREN valide (9 chiffres)", async () => {
    expect(await validate(build(Target, VALID_SIREN))).toHaveLength(0);
  });

  it("n'émet aucune erreur pour un SIRET valide (14 chiffres)", async () => {
    expect(await validate(build(Target, VALID_SIRET))).toHaveLength(0);
  });

  it.each([
    ["un checksum invalide", BAD_CHECKSUM],
    ["une valeur avec espaces", "552 100 554"],
    ["un nombre (non string)", 552100554],
    ["undefined", undefined],
  ])("émet une erreur isSirenSiret pour %s", async (_label, value) => {
    const errors = await validate(build(Target, value));
    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe("siren");
    expect(Object.keys(errors[0].constraints ?? {})).toEqual(["isSirenSiret"]);
  });

  it("utilise le message par défaut", async () => {
    const errors = await validate(build(Target, BAD_CHECKSUM));
    expect(errors[0].constraints?.isSirenSiret).toBe(DEFAULT_MESSAGE);
  });

  it("remplace le message par défaut via l'option { message }", async () => {
    const errors = await validate(build(TargetWithMessage, BAD_CHECKSUM));
    expect(errors[0].constraints?.isSirenSiret).toBe("message personnalisé");
  });

  it("n'émet aucune erreur avec options personnalisées sur une valeur valide", async () => {
    expect(await validate(build(TargetWithMessage, VALID_SIREN))).toHaveLength(0);
  });
});
