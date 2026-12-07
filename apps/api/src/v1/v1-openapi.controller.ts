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
// docs/api/openapi.v1.json est la source unique : écrit à la main, jamais généré. Seul `servers` change à la volée : le
// fichier garde le gabarit `{baseUrl}` (`https://nolvi.example.com`), et la route annonce l'adresse publique de
// l'instance, lue dans BETTER_AUTH_URL (l'origine seulement, jamais l'en-tête Host : la réponse est publique et mise en
// cache). Sans adresse valide en http ou https, le gabarit du fichier est servi tel quel.
function instanceOrigin(configured: string | undefined): string | null {
  if (!configured) return null;
  try {
    const url = new URL(configured);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

@Controller("api/v1")
@AllowAnonymous()
@UseFilters(V1ExceptionFilter)
export class V1OpenApiController {
  @Get("openapi.json")
  @Header("Cache-Control", "public, max-age=300")
  document() {
    const origin = instanceOrigin(process.env.BETTER_AUTH_URL);
    if (origin === null) return openApiDocument;
    return { ...openApiDocument, servers: [{ url: origin, description: "This Nolvi instance" }] };
  }
}
