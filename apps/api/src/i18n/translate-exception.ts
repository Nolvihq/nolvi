import type { I18nService } from "nestjs-i18n";
import type { ApiLocale } from "./locale";

/** Corps d'une exception portant une clé de catalogue : `message` reste le texte français d'origine. */
export type I18nErrorBody = {
  message: string;
  i18nKey?: string;
  i18nArgs?: Record<string, unknown>;
  [extra: string]: unknown;
};

/**
 * Renvoie un nouveau corps où `message` est traduit dans `lang` quand `i18nKey` est présent ; `i18nKey` et
 * `i18nArgs` ne sortent jamais. Clé absente du catalogue : le message français d'origine est conservé.
 */
export function translateExceptionBody(
  i18n: I18nService,
  body: I18nErrorBody,
  lang: ApiLocale,
): Omit<I18nErrorBody, "i18nKey" | "i18nArgs"> {
  const { i18nKey, i18nArgs, ...rest } = body;
  if (!i18nKey) return rest;
  const translated = i18n.translate(i18nKey, { lang, args: i18nArgs });
  if (typeof translated !== "string" || translated === i18nKey) return rest;
  return { ...rest, message: translated };
}
