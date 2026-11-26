// Langue des réponses API (I18N-01, D-23). Seuls "fr" et "en" atteignent nestjs-i18n : aucune valeur de header ou
// de cookie ne sert de chemin ni de clé de catalogue (T-06-108).

export type ApiLocale = "fr" | "en";

const COOKIE_NAMES = ["kessel_lang", "portal_lang"] as const;

interface LocaleRequest {
  headers?: Record<string, string | string[] | undefined>;
  cookies?: Record<string, string | undefined>;
}

/** Même règle que `resolveMailLocale` : une balise commençant par en donne en, tout le reste donne fr. */
export function toApiLocale(input: string | null | undefined): ApiLocale {
  return input && /^en(-|$)/i.test(input.trim()) ? "en" : "fr";
}

function headerValue(request: LocaleRequest, name: string): string | undefined {
  const value = request.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

function cookieValue(request: LocaleRequest, name: string): string | undefined {
  const parsed = request.cookies?.[name];
  if (parsed) return parsed;
  const raw = headerValue(request, "cookie");
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    if (value) return value;
  }
  return undefined;
}

/** Cookie `kessel_lang` ou `portal_lang`, puis première balise de `Accept-Language`, puis fr. */
export function localeFromRequest(request: LocaleRequest): ApiLocale {
  for (const name of COOKIE_NAMES) {
    const fromCookie = cookieValue(request, name);
    if (fromCookie) return toApiLocale(fromCookie);
  }
  const firstTag = headerValue(request, "accept-language")?.split(",")[0]?.split(";")[0];
  return toApiLocale(firstTag);
}
