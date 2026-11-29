import { oauthIssuerUrl } from "../../packages/auth/src/oauth";
import { MCP_SCOPES } from "@kessel/shared";

// Sonde de tests/dev-migrate-tsx.spec.ts (G-07-18, WR-03) : reproduit la chaîne d'imports de la migration de dev
// (G-07-1, RC-B). packages/auth/src/oauth.ts importe @kessel/shared, qui n'a pas de package.json : seul le chemin
// tsconfig @kessel/* donné à tsx par TSX_TSCONFIG_PATH le résout. Aucune base ni variable d'environnement requise.
if (MCP_SCOPES !== undefined && typeof oauthIssuerUrl === "function") {
  console.log("dev-migrate-probe-ok");
}
