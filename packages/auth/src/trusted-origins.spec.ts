import { describe, expect, it } from "vitest";
import { resolveTrustedOrigins } from "./trusted-origins";

describe("resolveTrustedOrigins", () => {
  it("garde les origines Vite par défaut hors production", () => {
    expect(resolveTrustedOrigins({})).toEqual(["http://localhost:5173", "http://localhost:5174"]);
    expect(resolveTrustedOrigins({ NODE_ENV: "development" })).toEqual(["http://localhost:5173", "http://localhost:5174"]);
    expect(resolveTrustedOrigins({ NODE_ENV: "test" })).toEqual(["http://localhost:5173", "http://localhost:5174"]);
  });

  it("n'a aucune origine de confiance par défaut en production", () => {
    expect(resolveTrustedOrigins({ NODE_ENV: "production" })).toEqual([]);
  });

  it("BETTER_AUTH_TRUSTED_ORIGINS l'emporte, en production aussi, avec rognage et entrées vides ignorées", () => {
    const env = { BETTER_AUTH_TRUSTED_ORIGINS: " https://a.example.fr , ,https://b.example.fr " };
    expect(resolveTrustedOrigins(env)).toEqual(["https://a.example.fr", "https://b.example.fr"]);
    expect(resolveTrustedOrigins({ ...env, NODE_ENV: "production" })).toEqual(["https://a.example.fr", "https://b.example.fr"]);
  });

  it("une valeur explicitement vide vide aussi la liste hors production", () => {
    expect(resolveTrustedOrigins({ BETTER_AUTH_TRUSTED_ORIGINS: "" })).toEqual([]);
  });
});
