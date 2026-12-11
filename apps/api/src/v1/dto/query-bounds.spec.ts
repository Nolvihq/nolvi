import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { ContactsQueryV1Dto } from "./contacts-query.dto";
import { PaginationDto } from "./pagination.dto";

// LO-01 : une valeur hors bornes répond 400 (ValidationPipe), jamais 500. Test unitaire sans Docker, avec les mêmes
// transformations que le pipe global (plainToInstance, puis validate).

async function problems<T extends object>(type: new () => T, query: Record<string, string>): Promise<string[]> {
  const errors = await validate(plainToInstance(type, query));
  return errors.map((e) => e.property);
}

describe("PaginationDto : bornes de page (LO-01)", () => {
  it.each(["1", "2", "100000"])("page=%s est acceptée", async (page) => {
    expect(await problems(PaginationDto, { page })).toEqual([]);
  });

  it.each(["100001", "1e30", "99999999999", "0", "-1", "1.5", "abc"])("page=%s répond 400", async (page) => {
    expect(await problems(PaginationDto, { page })).toEqual(["page"]);
  });
});

describe("ContactsQueryV1Dto : octet NUL dans q (LO-01)", () => {
  it.each(["", "Acme", "a%b_c", "é\u2028"])("q=%j est acceptée", async (q) => {
    expect(await problems(ContactsQueryV1Dto, { q })).toEqual([]);
  });

  it.each(["\u0000", "ab\u0000cd", "%00\u0000"])("q=%j (octet NUL) répond 400", async (q) => {
    expect(await problems(ContactsQueryV1Dto, { q })).toEqual(["q"]);
  });

  it("q de 201 caractères répond toujours 400", async () => {
    expect(await problems(ContactsQueryV1Dto, { q: "a".repeat(201) })).toEqual(["q"]);
  });
});
