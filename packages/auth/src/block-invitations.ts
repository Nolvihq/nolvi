import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { authLocaleFromHeaders, authMessage } from "./auth-messages.i18n";

// Invitations du plugin `organization` fermées : une seule org par compte (D-10, T-04-20). Tant que le mode
// `invite` de l'instance n'existe pas, inviter ou accepter une invitation donnerait une 2e adhésion.

const BLOCKED_PATHS = new Set(["/organization/invite-member", "/organization/accept-invitation"]);

export const blockInvitations = {
  id: "kessel-block-invitations",
  hooks: {
    before: [
      {
        matcher: (ctx) => BLOCKED_PATHS.has(ctx.path ?? ""),
        handler: createAuthMiddleware(async (ctx) => {
          const locale = authLocaleFromHeaders(ctx.headers ?? ctx.request?.headers);
          throw new APIError("FORBIDDEN", { message: authMessage(locale, "INVITATIONS_UNAVAILABLE") });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
