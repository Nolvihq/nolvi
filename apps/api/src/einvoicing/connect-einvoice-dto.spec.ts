import { Body, Controller, INestApplication, Put } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { I18nValidationPipe } from "nestjs-i18n";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { i18nModuleConfig } from "../i18n/i18n.module";
import { ConnectEInvoiceDto } from "./dto/connect-einvoice.dto";

// Messages de validation du DTO de connexion PA (I18N-01) : clés statiques du catalogue, traduites par le vrai pipe
// i18n de main.ts, et jamais la valeur soumise (le secret client) dans le corps du 400. Module Nest minimal, sans base.

const SECRET = "secret-sentinelle-a91f33";

@Controller("connect-probe")
class ProbeController {
  @Put()
  connect(@Body() _body: ConnectEInvoiceDto): void {
    // Corps vide voulu : seule la validation du DTO compte.
  }
}

describe("ConnectEInvoiceDto : messages localisés sans écho du secret", () => {
  let app: INestApplication;
  let baseUrl: string;

  const put = (body: unknown, language?: string): Promise<Response> =>
    fetch(`${baseUrl}/connect-probe`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...(language ? { "accept-language": language } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [i18nModuleConfig], controllers: [ProbeController] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new I18nValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://localhost:${typeof address === "object" && address ? address.port : 3000}`;
  });

  afterAll(async () => {
    await app?.close();
  });

  it("anglais : message anglais, aucune clé de catalogue ni valeur dans le corps", async () => {
    const res = await put({ clientId: "", clientSecret: SECRET }, "en");
    const text = await res.text();

    expect(res.status).toBe(400);
    expect((JSON.parse(text) as { message: string[] }).message).toEqual(["clientId must not be empty"]);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("api.einvoicing");
  });

  it("français par défaut", async () => {
    const res = await put({ clientId: "client", clientSecret: "" });

    expect(res.status).toBe(400);
    expect((await res.json()) as { message: string[] }).toMatchObject({ message: ["clientSecret ne peut pas être vide"] });
  });

  it("secret trop long : message de longueur, sans recopier le secret", async () => {
    const tooLong = `${SECRET}${"x".repeat(500)}`;
    const res = await put({ clientId: "client", clientSecret: tooLong }, "en");
    const text = await res.text();

    expect(res.status).toBe(400);
    expect((JSON.parse(text) as { message: string[] }).message).toEqual(["clientSecret must not exceed 500 characters"]);
    expect(text).not.toContain(SECRET);
  });

  it("type incorrect : message de type, sans recopier la valeur", async () => {
    const res = await put({ clientId: "client", clientSecret: 123456789 }, "en");
    const text = await res.text();

    expect(res.status).toBe(400);
    expect(text).toContain("clientSecret must be a string");
    expect(text).not.toContain("123456789");
  });
});
