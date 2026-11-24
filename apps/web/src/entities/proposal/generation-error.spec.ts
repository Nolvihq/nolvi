import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { classifyGenerationError } from "./api";

describe("classifyGenerationError", () => {
  it("502 MODEL_OUTPUT_MALFORMED : sortie mal formée", () => {
    const error = new ApiError(502, { code: "MODEL_OUTPUT_MALFORMED", message: "texte serveur" });

    expect(classifyGenerationError(error)).toBe("malformed");
  });

  it("502 sans ce code ou avec un autre code : échec générique", () => {
    expect(classifyGenerationError(new ApiError(502))).toBe("failed");
    expect(classifyGenerationError(new ApiError(502, { code: "AUTRE" }))).toBe("failed");
    expect(classifyGenerationError(new ApiError(502, "texte brut"))).toBe("failed");
  });

  it("le code MODEL_OUTPUT_MALFORMED sur un autre statut n'est pas une sortie mal formée", () => {
    expect(classifyGenerationError(new ApiError(500, { code: "MODEL_OUTPUT_MALFORMED" }))).toBe("failed");
  });

  it("503 : IA non configurée", () => {
    expect(classifyGenerationError(new ApiError(503))).toBe("ai-disabled");
    expect(classifyGenerationError(new ApiError(503, { code: "AI_NOT_CONFIGURED" }))).toBe("ai-disabled");
  });

  it("503 AI_PROVIDER_UNAVAILABLE : défaillance transitoire du fournisseur, échec réessayable (WR-01)", () => {
    expect(classifyGenerationError(new ApiError(503, { code: "AI_PROVIDER_UNAVAILABLE" }))).toBe("failed");
  });

  it("erreur réseau ou autre statut : échec générique", () => {
    expect(classifyGenerationError(new Error("réseau"))).toBe("failed");
    expect(classifyGenerationError(new ApiError(500))).toBe("failed");
    expect(classifyGenerationError(undefined)).toBe("failed");
  });
});
