import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

// Lien de vérification sans paramètre `token` : Better Auth répond 400 (validation du schéma avant toute
// redirection), alors que jeton vide ou altéré redirigent vers `callbackURL?error=…`. Le web ne lit que
// `?error=` sur /verify-email : un lien tronqué doit y atterrir aussi (ONB-01).
// Redirection limitée à un chemin relatif de ce site (jamais `//hôte` ni URL absolue) : pas de redirection ouverte.

const VERIFY_PATH = "/verify-email";
const INVALID_TOKEN = "INVALID_TOKEN";

function isSameSitePath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\");
}

export const verifyLinkGuard = {
  id: "kessel-verify-link-guard",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === VERIFY_PATH,
        handler: createAuthMiddleware(async (ctx) => {
          const query = (ctx.query ?? {}) as { token?: unknown; callbackURL?: unknown };
          if (query.token !== undefined) return;
          const callback = query.callbackURL;
          if (typeof callback !== "string" || !isSameSitePath(callback)) return;
          const separator = callback.includes("?") ? "&" : "?";
          throw ctx.redirect(`${callback}${separator}error=${INVALID_TOKEN}`);
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
