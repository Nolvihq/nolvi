import { ArgumentsHost, Body, Controller, Get, HttpException, INestApplication, NotFoundException, Post } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { IsString } from "class-validator";
import { I18nService, I18nValidationPipe } from "nestjs-i18n";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { I18nHttpExceptionFilter } from "./i18n-http-exception.filter";
import { i18nModuleConfig } from "./i18n.module";

// Filtre global des exceptions à clé : module Nest minimal, sans base de données.

class PingDto {
  @IsString()
  name!: string;
}

@Controller("i18n-probe")
class ProbeController {
  @Get("keyed")
  keyed(): never {
    throw new NotFoundException({ code: "TERMS_PENDING", message: "Acceptez les conditions.", i18nKey: "onboarding.terms.required" });
  }

  @Get("args")
  args(): never {
    throw new HttpException(
      { message: "Version 2027 périmée.", i18nKey: "onboarding.terms.version_outdated", i18nArgs: { version: "2027-01-01" } },
      409,
    );
  }

  @Get("missing-key")
  missingKey(): never {
    throw new NotFoundException({ message: "Texte français conservé.", i18nKey: "onboarding.absent.cle" });
  }

  @Get("plain")
  plain(): never {
    throw new NotFoundException("x");
  }

  @Post("validate")
  validate(@Body() _body: PingDto): void {
    // Corps vide voulu : seule la validation du DTO compte.
  }
}

describe("I18nHttpExceptionFilter", () => {
  let app: INestApplication;
  let baseUrl: string;

  const call = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    fetch(`${baseUrl}/i18n-probe/${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });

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

  it("répond en anglais avec Accept-Language: en, sans i18nKey dans le corps", async () => {
    const res = await call("keyed", { "accept-language": "en" });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      statusCode: 404,
      error: "Not Found",
      code: "TERMS_PENDING",
      message: "Accept the current version of the terms of use to continue.",
    });
  });

  it("répond en anglais avec le cookie nolvi_lang=en et avec portal_lang=en", async () => {
    for (const cookie of ["nolvi_lang=en", "portal_lang=en"]) {
      const body = (await (await call("keyed", { cookie })).json()) as { message: string };
      expect(body.message).toBe("Accept the current version of the terms of use to continue.");
    }
  });

  it("répond en français avec une langue non prise en charge ou sans langue", async () => {
    const unsupported: Record<string, string>[] = [{ "accept-language": "de" }, {}, { "accept-language": "fr" }, { cookie: "nolvi_lang=de" }];
    for (const headers of unsupported) {
      const body = (await (await call("keyed", headers)).json()) as Record<string, unknown>;
      expect(body.message).toBe("Acceptez la version en vigueur des conditions d'utilisation pour continuer.");
      expect(body).not.toHaveProperty("i18nKey");
      expect(body).not.toHaveProperty("i18nArgs");
    }
  });

  it("interpole l'argument dans la langue demandée", async () => {
    const en = (await (await call("args", { "accept-language": "en" })).json()) as { message: string };
    const fr = (await (await call("args")).json()) as { message: string };

    expect(en.message).toBe("Version 2027-01-01 of the terms is no longer the current version.");
    expect(fr.message).toBe("La version 2027-01-01 des textes n'est plus la version en vigueur.");
  });

  it("garde le message français d'origine quand la clé n'existe pas au catalogue", async () => {
    const body = (await (await call("missing-key", { "accept-language": "en" })).json()) as Record<string, unknown>;

    expect(body.message).toBe("Texte français conservé.");
    expect(body).not.toHaveProperty("i18nKey");
  });

  it("laisse intact le corps d'une exception sans clé", async () => {
    const res = await call("plain", { "accept-language": "en" });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ statusCode: 404, message: "x", error: "Not Found" });
  });

  it("garde le format des erreurs de validation nestjs-i18n", async () => {
    const res = await call("validate", { "accept-language": "en" }, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const body = (await res.json()) as { statusCode: number; message: string[]; error: string };

    expect(res.status).toBe(400);
    expect(body).toEqual({ statusCode: 400, message: ["name must be a string"], error: "Bad Request" });
  });
});

describe("I18nHttpExceptionFilter sans adaptateur HTTP injecté", () => {
  it("passe la main au filtre par défaut : la requête reçoit une réponse au lieu de rester sans réponse", () => {
    const filter = new I18nHttpExceptionFilter({ translate: vi.fn() } as unknown as I18nService);
    const reply = vi.fn();
    (filter as unknown as { applicationRef: unknown }).applicationRef = { isHeadersSent: () => false, reply, end: vi.fn() };
    const response = {};
    const host = {
      getType: () => "http",
      getArgByIndex: (index: number) => (index === 1 ? response : undefined),
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({ headers: {} }) }),
    } as unknown as ArgumentsHost;

    filter.catch(new NotFoundException({ message: "Texte français.", i18nKey: "onboarding.terms.required" }), host);

    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0]?.[2]).toBe(404);
  });
});
