import { Controller, Get, Header, UseFilters } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import openApiDocument from "../../../../docs/api/openapi.v1.json";
import { V1ExceptionFilter } from "./v1-exception.filter";

// V1OpenApiController (INT-05) — GET /api/v1/openapi.json : la description OpenAPI 3.1 de l'API publique.
//
// Publique et statique : le document est importé en JSON (inliné par esbuild dans le bundle de prod), il ne
// contient aucune donnée d'organisation ni aucun secret. D'où pas d'ApiKeyGuard : un outil doit pouvoir lire
// la spec avant de posséder une clé. Pas de throttle non plus : aucune base ni calcul, même posture que
// /.well-known/* (well-known.controller.ts) ; Cache-Control laisse les proxies absorber la charge.
//
// docs/api/openapi.v1.json est la source unique : écrit à la main, jamais généré.
@Controller("api/v1")
@AllowAnonymous()
@UseFilters(V1ExceptionFilter)
export class V1OpenApiController {
  @Get("openapi.json")
  @Header("Cache-Control", "public, max-age=300")
  document() {
    return openApiDocument;
  }
}
