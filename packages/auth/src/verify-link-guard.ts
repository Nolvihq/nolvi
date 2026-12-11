import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

// Lien de vérification sans paramètre `token` : Better Auth répond 400 (validation du schéma avant toute
// redirection), alors que jeton vide ou altéré redirigent vers `callbackURL?error=…`. Le web ne lit que
// `?error=` sur /verify-email : un lien tronqué doit y atterrir aussi (ONB-01).
// Redirection limitée à une liste blanche de chemins web de ce site : jamais `//hôte`, URL absolue ni
// variante que les navigateurs normalisent en `//hôte` (ils retirent tabulation, CR et LF avant de résoudre
// l'URL, donc `/<TAB>/evil.com` devient `//evil.com`). Pas de redirection ouverte.

const VERIFY_PATH = "/verify-email";
const INVALID_TOKEN = "INVALID_TOKEN";
// Origine factice : sert uniquement à vérifier que la résolution reste sur ce site.
const SITE_ORIGIN = "http://x";
const ALLOWED_PATHS: ReadonlySet<string> = new Set([VERIFY_PATH]);
// Espaces, caractères de contrôle (dont tab/CR/LF) et antislash : refusés avant même l'analyse.
// eslint-disable-next-line no-control-regex -- refuser les caractères de contrôle est le but de cette garde
const FORBIDDEN_CHARS = /[\s\u0000-\u001f\u007f-\u009f\\]/;

// Cible de la redirection pour un lien sans jeton, ou null si `callback` n'est pas un chemin autorisé.
export function invalidTokenRedirect(callback: string): string | null {
  if (!callback.startsWith("/") || FORBIDDEN_CHARS.test(callback)) return null;
  let url: URL;
  try {
    url = new URL(callback, SITE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== SITE_ORIGIN || !ALLOWED_PATHS.has(url.pathname)) return null;
  url.searchParams.set("error", INVALID_TOKEN);
  return `${url.pathname}${url.search}`;
}

export const verifyLinkGuard = {
  id: "nolvi-verify-link-guard",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === VERIFY_PATH,
        handler: createAuthMiddleware(async (ctx) => {
          const query = (ctx.query ?? {}) as { token?: unknown; callbackURL?: unknown };
          if (query.token !== undefined) return;
          const callback = query.callbackURL;
          if (typeof callback !== "string") return;
          const target = invalidTokenRedirect(callback);
          if (target !== null) throw ctx.redirect(target);
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
