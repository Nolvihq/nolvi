import { useTranslation } from "react-i18next";
import { languageHeaders, toAppLanguage, type AppLanguage } from "@/shared/i18n";

// useLang — switcher de langue dashboard (I18N-01).
// Persiste dans localStorage("kessel_lang") + PATCH fire-and-forget sur /api/orgs/me/settings
// pour synchroniser defaultLocale côté serveur (T-7-14 : champ disabled viewer côté UI, 403 côté serveur).
// L'échec du PATCH est silencieux — localStorage est la source de vérité pour la session courante.
// Seule surface autorisée à écrire la locale d'org : le portail et les pages publiques n'en ont pas le droit.

export function useLang() {
  const { i18n } = useTranslation();

  const switchLang = (lang: AppLanguage) => {
    void i18n.changeLanguage(lang);
    localStorage.setItem("kessel_lang", lang);
    fetch("/api/orgs/me/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json", ...languageHeaders() },
      body: JSON.stringify({ defaultLocale: lang }),
    }).catch(() => {
      // Fire-and-forget — PATCH failure is silently ignored (localStorage is authoritative for session).
    });
  };

  return { lang: toAppLanguage(i18n.language), switchLang };
}
