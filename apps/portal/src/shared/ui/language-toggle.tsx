import { useTranslation } from "react-i18next";
import { usePortalLang } from "@/shared/lib/use-portal-lang";

// Toggle FR/EN — Surface 4 (07-UI-SPEC)
export function LanguageToggle() {
  const { t } = useTranslation();
  const { lang, switchPortalLang } = usePortalLang();

  return (
    <div
      role="group"
      aria-label={t("common:language.switch_label")}
      className="mt-4 flex justify-center gap-3 text-xs text-slate-500"
    >
      <button
        aria-pressed={lang === "fr"}
        className={`underline-offset-2 ${lang === "fr" ? "font-semibold text-slate-900 underline" : "hover:underline"}`}
        onClick={() => switchPortalLang("fr")}
      >
        {t("common:lang_toggle.fr")}
      </button>
      <span aria-hidden="true">·</span>
      <button
        aria-pressed={lang === "en"}
        className={`underline-offset-2 ${lang === "en" ? "font-semibold text-slate-900 underline" : "hover:underline"}`}
        onClick={() => switchPortalLang("en")}
      >
        {t("common:lang_toggle.en")}
      </button>
    </div>
  );
}
