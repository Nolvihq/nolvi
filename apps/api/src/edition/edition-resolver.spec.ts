import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import type { DynamicModule } from "@nestjs/common";
import type { EeEntry, EeHost } from "@nolvi/edition";
import { describe, expect, it, vi } from "vitest";
import { EditionModule } from "./edition.module";
import { resolveEeModule } from "./edition-resolver";

// Cas unitaires de la composition « clé, chargeur, module Nest » (D5, D6, D7), sans base ni conteneur.
// Les clés sont éphémères et les jetons construits à l'exécution : aucun jeton ni PEM littéral dans le dépôt.
// Le plan 02.3-03 déplacera l'aide de signature dans apps/api/src/test-helpers/license-token.ts.

const KID = "spec-kid";
const CUSTOMER = "Acme";
const ONE_DAY_S = 86_400;

class FakeEeModule {}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function newKeyPair(): { privateKey: KeyObject; publicKeys: Record<string, string> } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKeys: { [KID]: publicKey.export({ type: "spki", format: "der" }).toString("base64") } };
}

function signToken(privateKey: KeyObject, now: Date): string {
  const nowS = Math.floor(now.getTime() / 1000);
  const signingInput = `${encode({ alg: "EdDSA", kid: KID })}.${encode({ v: 1, iss: "nolvi", sub: CUSTOMER, iat: nowS - ONE_DAY_S, exp: nowS + ONE_DAY_S, features: [] })}`;
  return `${signingInput}.${sign(null, Buffer.from(signingInput), privateKey).toString("base64url")}`;
}

function setup() {
  const now = new Date();
  const { privateKey, publicKeys } = newKeyPair();
  const log = vi.fn<(level: "info" | "warn", message: string) => void>();
  return { now, privateKey, publicKeys, log, token: signToken(privateKey, now) };
}

describe("resolveEeModule", () => {
  it("sans clé : édition libre, une ligne info, le chargeur n'est jamais appelé", async () => {
    const { now, publicKeys, log } = setup();
    const loadEntry = vi.fn();

    const result = await resolveEeModule({ licenseKey: undefined, publicKeys, now, log, loadEntry });

    expect(result).toBeNull();
    expect(loadEntry).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("info", expect.stringContaining("free edition"));
  });

  it("avec une clé faite d'espaces : édition libre, une ligne info, le chargeur n'est jamais appelé", async () => {
    const { now, publicKeys, log } = setup();
    const loadEntry = vi.fn();

    const result = await resolveEeModule({ licenseKey: " \t\n ", publicKeys, now, log, loadEntry });

    expect(result).toBeNull();
    expect(loadEntry).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("info", expect.stringContaining("free edition"));
  });

  it("avec une clé valide et un bundle : rend le module de l'entrée et passe le kid signataire à createModule", async () => {
    const { now, publicKeys, log, token } = setup();
    const expected: DynamicModule = { module: FakeEeModule };
    const createModule = vi.fn<(host: EeHost) => DynamicModule>(() => expected);
    const entry: EeEntry = { createModule };

    const result = await resolveEeModule({ licenseKey: token, publicKeys, now, log, loadEntry: async () => entry });

    expect(result).toBe(expected);
    expect(createModule).toHaveBeenCalledTimes(1);
    const host = createModule.mock.calls[0][0];
    expect(host.license.kid).toBe(KID);
    expect(host.license.customer).toBe(CUSTOMER);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("info", expect.stringContaining("Enterprise edition loaded"));
  });

  it("avec une clé valide mais sans bundle : édition libre et une ligne info", async () => {
    const { now, publicKeys, log, token } = setup();

    const result = await resolveEeModule({ licenseKey: token, publicKeys, now, log, loadEntry: async () => null });

    expect(result).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("info", expect.stringContaining("no enterprise bundle"));
  });

  it("avec un jeton signé par une autre clé sous le même kid : refus, une ligne warn « signature », chargeur jamais appelé", async () => {
    const { now, publicKeys, log } = setup();
    const forged = signToken(newKeyPair().privateKey, now);
    const loadEntry = vi.fn();

    const result = await resolveEeModule({ licenseKey: forged, publicKeys, now, log, loadEntry });

    expect(result).toBeNull();
    expect(loadEntry).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("signature"));
    expect(log.mock.calls[0][1]).not.toContain(forged);
  });
});

describe("EditionModule.registerAsync", () => {
  it("sans clé : module vide, sans imports, contrôleurs ni fournisseurs", async () => {
    const result = await EditionModule.registerAsync(async () => undefined);

    expect(result).toEqual({ module: EditionModule });
    expect(result.imports).toBeUndefined();
    expect(result.controllers).toBeUndefined();
    expect(result.providers).toBeUndefined();
  });

  it("avec une clé qui ne valide pas contre la table de production vide : module vide", async () => {
    const { token } = setup();

    const result = await EditionModule.registerAsync(async () => token);

    expect(result).toEqual({ module: EditionModule });
  });
});
