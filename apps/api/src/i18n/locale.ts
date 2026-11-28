// Langue des réponses API (I18N-01, D-23). Seuls "fr" et "en" atteignent nestjs-i18n : aucune valeur de header ou
// de cookie ne sert de chemin ni de clé de catalogue (T-06-108).

import type { ExecutionContext } from "@nestjs/common";
import type { I18nResolver } from "nestjs-i18n";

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

/** Balise prise en charge (fr ou en, région facultative) : sa langue ; toute autre valeur : undefined. */
function supportedLocale(input: string | undefined): ApiLocale | undefined {
  const tag = input?.trim();
  if (!tag || !/^(fr|en)(-[A-Za-z0-9-]+)?$/i.test(tag)) return undefined;
  return toApiLocale(tag);
}

// Langue portée par les cookies `kessel_lang` puis `portal_lang`. Un cookie d'une langue non prise en charge est
// ignoré : il ne doit pas l'emporter sur Accept-Language (06 IN-03).
function localeFromCookies(request: LocaleRequest): ApiLocale | undefined {
  for (const name of COOKIE_NAMES) {
    const locale = supportedLocale(cookieValue(request, name));
    if (locale) return locale;
  }
  return undefined;
}

// Première balise prise en charge d'Accept-Language, par qualité décroissante puis par ordre d'apparition (même règle que
// le résolveur nestjs-i18n des autres erreurs). `de, en;q=0.8` donne en ; une balise q=0 est refusée par le client.
function localeFromAcceptLanguage(request: LocaleRequest): ApiLocale | undefined {
  const header = headerValue(request, "accept-language");
  if (!header) return undefined;
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.split(";");
      const quality = params.map((param) => /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)?.[1]).find((value) => value !== undefined);
      return { tag, index, quality: quality === undefined ? 1 : Number(quality) };
    })
    .filter((entry) => Number.isFinite(entry.quality) && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const { tag } of ranked) {
    const locale = supportedLocale(tag);
    if (locale) return locale;
  }
  return undefined;
}

/**
 * Langue demandée explicitement par la requête : cookie de langue pris en charge, puis première balise prise en
 * charge de `Accept-Language`. undefined quand la requête n'en demande aucune.
 */
export function requestedLocale(request: LocaleRequest): ApiLocale | undefined {
  const fromCookie = localeFromCookies(request);
  if (fromCookie) return fromCookie;
  return localeFromAcceptLanguage(request);
}

/** Langue demandée par la requête, sinon fr. */
export function localeFromRequest(request: LocaleRequest): ApiLocale {
  return requestedLocale(request) ?? "fr";
}

/**
 * Résolveur nestjs-i18n des cookies de langue, à la place de `CookieResolver` qui renvoie n'importe quelle valeur
 * (06 IN-03) : une valeur non prise en charge rend la main au résolveur suivant (Accept-Language). Seuls "fr" et
 * "en" sortent d'ici (T-06-108).
 */
export class SupportedCookieResolver implements I18nResolver {
  resolve(context: ExecutionContext): ApiLocale | undefined {
    if (context.getType() !== "http") return undefined;
    const request = context.switchToHttp().getRequest<LocaleRequest & { raw?: LocaleRequest }>();
    return localeFromCookies(request.raw ?? request);
  }
}
