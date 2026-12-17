import "reflect-metadata";
import { Type } from "class-transformer";
import { IsInt, IsString, ValidateNested } from "class-validator";
import { describe, expect, it } from "vitest";
import { McpValidationError, validateDto } from "./validate-dto";

class NestedDto {
  @IsInt()
  count!: number;
}

class SampleDto {
  @IsString()
  name!: string;

  @ValidateNested()
  @Type(() => NestedDto)
  nested?: NestedDto;
}

describe("validateDto", () => {
  it("resolves to a DTO instance for valid input", async () => {
    const result = await validateDto(SampleDto, {
      name: "alpha",
      nested: { count: 3 },
    });

    expect(result).toBeInstanceOf(SampleDto);
    expect(result.name).toBe("alpha");
    expect(result.nested).toBeInstanceOf(NestedDto);
    expect(result.nested?.count).toBe(3);
  });

  it("strips unknown properties such as orgId via whitelist", async () => {
    const result = await validateDto(SampleDto, {
      name: "alpha",
      orgId: "org-injected",
      nested: undefined,
    });

    expect(result).toBeInstanceOf(SampleDto);
    expect(result).toEqual({ name: "alpha" });
    expect("orgId" in result).toBe(false);
    expect("nested" in result).toBe(false);
  });

  it("rejects with McpValidationError listing failing top-level field", async () => {
    const rejection = validateDto(SampleDto, { name: 1 });
    await expect(rejection).rejects.toBeInstanceOf(McpValidationError);
    await expect(rejection).rejects.toMatchObject({
      fields: ["name"],
    });
  });

  it("reports dotted field path for invalid nested property with optional prefix", async () => {
    await expect(
      validateDto(SampleDto, { name: "alpha", nested: { count: 1.5 } }),
    ).rejects.toMatchObject({
      fields: ["nested.count"],
    });

    await expect(
      validateDto(SampleDto, { name: "alpha", nested: { count: "bad" } }, "params"),
    ).rejects.toMatchObject({
      fields: ["params.nested.count"],
    });
  });

  it("treats non-object input as {} and rejects with fields [\"name\"]", async () => {
    await expect(validateDto(SampleDto, "not-an-object")).rejects.toMatchObject({
      fields: ["name"],
    });
  });
});
