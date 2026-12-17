import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateApiKeyDto } from "./create-api-key.dto";

async function validateCreateApiKey(payload: Record<string, unknown>) {
  return validate(plainToInstance(CreateApiKeyDto, payload));
}

describe("CreateApiKeyDto", () => {
  it.each(["a", "CI integration key", "a".repeat(100)])(
    "accepts valid name of length %j",
    async (name) => {
      const errors = await validateCreateApiKey({ name });
      expect(errors).toEqual([]);
    },
  );

  it.each(["", "a".repeat(101)])(
    "rejects out-of-bounds name %j on name",
    async (name) => {
      const errors = await validateCreateApiKey({ name });
      expect(errors).toHaveLength(1);
      expect(errors[0]?.property).toBe("name");
      expect(errors[0]?.constraints?.isLength).toBeDefined();
    },
  );

  it("rejects non-string name (e.g. 42) with isString constraint", async () => {
    const errors = await validateCreateApiKey({ name: 42 });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.property).toBe("name");
    expect(errors[0]?.constraints?.isString).toBeDefined();
  });
});
