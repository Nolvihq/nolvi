import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { authLocaleFromHeaders, authMessage } from "./auth-messages.i18n";

// Mise à jour d'organisation du plugin `organization` fermée : `/organization/update` modifie nom, slug, logo et
// metadata sans passer par la validation de `update-org-settings.dto.ts` (nom sans caractère invisible, logo https).
// Les réglages passent uniquement par PATCH /api/orgs/me/settings (Nest, Prisma), qui n'appelle pas cette route.

const BLOCKED_PATHS = new Set(["/organization/update"]);

export const blockOrgUpdate = {
  id: "kessel-block-org-update",
  hooks: {
    before: [
      {
        matcher: (ctx) => BLOCKED_PATHS.has(ctx.path ?? ""),
        handler: createAuthMiddleware(async (ctx) => {
          const locale = authLocaleFromHeaders(ctx.headers ?? ctx.request?.headers);
          throw new APIError("FORBIDDEN", { message: authMessage(locale, "ORG_UPDATE_UNAVAILABLE") });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
