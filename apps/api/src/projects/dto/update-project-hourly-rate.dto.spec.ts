import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { UpdateProjectHourlyRateDto } from "./update-project-hourly-rate.dto";

async function validateHourlyRate(hourlyRate: unknown) {
  const dto = plainToInstance(UpdateProjectHourlyRateDto, { hourlyRate });
  return validate(dto);
}

describe("UpdateProjectHourlyRateDto", () => {
  it.each(["0", "12.5", "150", "1234567", "1234567.89"])(
    "accepts valid decimal string %j",
    async (hourlyRate) => {
      const errors = await validateHourlyRate(hourlyRate);
      expect(errors).toEqual([]);
    },
  );

  it.each(["12345678", "1.234", "-1", "12,5", "abc", ""])(
    "rejects invalid value %j with one error on hourlyRate",
    async (hourlyRate) => {
      const errors = await validateHourlyRate(hourlyRate);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.property).toBe("hourlyRate");
    },
  );
});
