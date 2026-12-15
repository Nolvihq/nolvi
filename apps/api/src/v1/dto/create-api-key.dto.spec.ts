import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateApiKeyDto } from "./create-api-key.dto";

// API-01 : le nom d'une clé API est une chaîne de 1 à 100 caractères. Test unitaire sans Docker, avec les mêmes
// transformations que le pipe global (plainToInstance, puis validate), comme query-bounds.spec.ts.

async function errorsFor(name: unknown) {
  return validate(plainToInstance(CreateApiKeyDto, { name }));
}

describe("CreateApiKeyDto : bornes de name (API-01)", () => {
  it.each(["a", "a".repeat(100)])("un nom de %s caractère(s) est accepté", async (name) => {
    expect(await errorsFor(name)).toEqual([]);
  });

  it.each(["", "a".repeat(101)])("un nom de longueur %s répond 400 sur name", async (name) => {
    const errors = await errorsFor(name);
    expect(errors.map((e) => e.property)).toEqual(["name"]);
  });

  it("name: 42 répond 400 avec la contrainte isString", async () => {
    const errors = await errorsFor(42);
    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe("name");
    expect(errors[0].constraints).toHaveProperty("isString");
  });
});
