import { describe, expect, it } from "vitest";
import { generatedProposalSchema } from "./generated-proposal";
import { GENERATE_TOOL } from "./proposal-tool-schema";

describe("GENERATE_TOOL", () => {
  it("a les mêmes clés required que le schéma zod de validation", () => {
    const required = [...(GENERATE_TOOL.input_schema.required ?? [])].sort();

    expect(required).toEqual(Object.keys(generatedProposalSchema.shape).sort());
  });

  it("déclare exactement les propriétés du schéma zod", () => {
    const properties = Object.keys(GENERATE_TOOL.input_schema.properties as Record<string, unknown>).sort();

    expect(properties).toEqual(Object.keys(generatedProposalSchema.shape).sort());
  });
});
