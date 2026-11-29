import { Inject, Injectable } from "@nestjs/common";
import { McpServer } from "@modelcontextprotocol/server";
import { I18nService } from "nestjs-i18n";
import { KESSEL_VERSION } from "@kessel/shared";
import type { McpPrincipal } from "./mcp-principal";
import { McpToolContext, createMcpI18n } from "./mcp-tool-context";
import { registerCatalogReadTools } from "./tools/read-catalog";
import { registerInvoiceReadTools } from "./tools/read-invoices";
import { registerProjectReadTools } from "./tools/read-projects";
import { registerProposalReadTools } from "./tools/read-proposals";
import { registerProposalWriteTools } from "./tools/write-proposals";
import { registerTimeInvoiceWriteTools } from "./tools/write-time-invoices";
import { registerTimeReadTools } from "./tools/read-time";

type StoredHandler = (request: unknown, ctx: unknown) => Promise<unknown>;

// Un outil qui n'est pas explicitement en lecture seule disparaît de tools/list d'une connexion qui ne peut pas
// écrire (D-02) : un nouvel outil est donc caché par défaut. L'appel direct reste enregistré, pour que runTool le
// refuse et le journalise. Le SDK n'expose pas de filtre de liste : le gestionnaire est enveloppé, et la requête
// échoue plutôt que de lister quoi que ce soit si le SDK change de forme.
function hideWriteToolsFromListing(server: McpServer): void {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, StoredHandler> })._requestHandlers;
  const original = handlers?.get("tools/list");
  // i18n-ignore: erreur interne de développeur, jamais lue par l'assistant
  if (!handlers || !original) throw new Error("SDK MCP : gestionnaire tools/list introuvable, liste non filtrable.");
  handlers.set("tools/list", async (request, ctx) => {
    const result = (await original(request, ctx)) as { tools: Array<{ annotations?: { readOnlyHint?: boolean } }> };
    return { ...result, tools: result.tools.filter((tool) => tool.annotations?.readOnlyHint === true) };
  });
}

// Un McpServer neuf par requête, principal en fermeture : aucun état partagé entre deux appels (concurrence MCP-01).
@Injectable()
export class McpServerFactory {
  constructor(
    @Inject(McpToolContext) private readonly ctx: McpToolContext,
    @Inject(I18nService) private readonly i18n: I18nService,
  ) {}

  create(principal: McpPrincipal): McpServer {
    // Tout ce que l'assistant lit (instructions, descriptions, résultats, refus) est dans la langue de l'organisation.
    const i18n = createMcpI18n(this.i18n, principal.locale);
    const server = new McpServer(
      { name: "kessel", version: KESSEL_VERSION },
      { instructions: i18n.t("instructions") },
    );
    registerProjectReadTools(server, this.ctx, principal, i18n);
    registerProposalReadTools(server, this.ctx, principal, i18n);
    registerInvoiceReadTools(server, this.ctx, principal, i18n);
    registerTimeReadTools(server, this.ctx, principal, i18n);
    registerCatalogReadTools(server, this.ctx, principal, i18n);
    registerProposalWriteTools(server, this.ctx, principal, i18n);
    registerTimeInvoiceWriteTools(server, this.ctx, principal, i18n);
    if (principal.readOnly || principal.role === "viewer") hideWriteToolsFromListing(server);
    return server;
  }
}
