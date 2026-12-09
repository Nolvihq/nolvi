import type { DynamicModule } from "@nestjs/common";
import type { EeEntry, EeHost } from "@nolvi/edition";
import { describe, expect, it, vi } from "vitest";
import { createLicenseSigner } from "../test-helpers/license-token";
import { EditionModule } from "./edition.module";
import { resolveEeModule } from "./edition-resolver";

// Cas unitaires de la composition « clé, chargeur, module Nest » (D5, D6, D7), sans base ni conteneur.
// Les clés sont éphémères et les jetons construits à l'exécution (test-helpers/license-token.ts) : aucun jeton ni PEM
// littéral dans le dépôt.

const CUSTOMER = "Acme";
const ONE_DAY_S = 86_400;

class FakeEeModule {}

function setup() {
  const now = new Date();
  const signer = createLicenseSigner();
  const log = vi.fn<(level: "info" | "warn", message: string) => void>();
  return { now, signer, publicKeys: signer.publicKeys, log, token: signer.sign() };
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
    const { now, publicKeys, log, token, signer } = setup();
    const expected: DynamicModule = { module: FakeEeModule };
    const createModule = vi.fn<(host: EeHost) => DynamicModule>(() => expected);
    const entry: EeEntry = { createModule };

    const result = await resolveEeModule({ licenseKey: token, publicKeys, now, log, loadEntry: async () => entry });

    expect(result).toBe(expected);
    expect(createModule).toHaveBeenCalledTimes(1);
    const host = createModule.mock.calls[0][0];
    expect(host.license.kid).toBe(signer.kid);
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
    const forged = createLicenseSigner().sign();
    const loadEntry = vi.fn();

    const result = await resolveEeModule({ licenseKey: forged, publicKeys, now, log, loadEntry });

    expect(result).toBeNull();
    expect(loadEntry).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("signature"));
    expect(log.mock.calls[0][1]).not.toContain(forged);
  });

  it("avec une clé expirée : édition libre, une seule ligne warn « expired » sans aucun segment du jeton", async () => {
    const { now, signer, publicKeys, log } = setup();
    const nowS = Math.floor(now.getTime() / 1000);
    const expired = signer.sign({ iat: nowS - 3 * ONE_DAY_S, exp: nowS - ONE_DAY_S });
    const loadEntry = vi.fn();

    const result = await resolveEeModule({ licenseKey: expired, publicKeys, now, log, loadEntry });

    expect(result).toBeNull();
    expect(loadEntry).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("expired"));
    const line = log.mock.calls[0][1];
    for (const segment of expired.split(".")) expect(line).not.toContain(segment);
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
