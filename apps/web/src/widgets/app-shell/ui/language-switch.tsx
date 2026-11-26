import { Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/utils";
import { useLang } from "@/shared/lib/use-lang";
import type { AppLanguage } from "@/shared/i18n";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

// Bascule FR / EN de la barre latérale (I18N-01, UI-SPEC « Bascule de langue »). Elle change la langue de
// l'interface ET celle des e-mails et documents de l'organisation (Q1) : l'effet est dit à l'écran, dans
// une infobulle doublée d'un texte sr-only relié au groupe par aria-describedby.
// Libellés visibles FR et EN ; chaque bouton porte `lang` et un nom accessible dans sa propre langue.

const EFFECT_ID = "language-switch-effect";

interface LanguageButtonProps {
  target: AppLanguage;
  active: boolean;
  label: string;
  onSelect: (lang: AppLanguage) => void;
}

function LanguageButton({ target, active, label, onSelect }: LanguageButtonProps) {
  return (
    <button
      type="button"
      lang={target}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "h-6 rounded px-2 text-xs",
        active ? "bg-slate-900 font-semibold text-white" : "text-slate-600 hover:bg-slate-100",
      )}
      onClick={() => onSelect(target)}
    >
      {target.toUpperCase()}
    </button>
  );
}

export function LanguageSwitch() {
  const { t } = useTranslation();
  const { lang, switchLang } = useLang();
  const effect = t("common:language.org_effect");

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            role="group"
            aria-label={t("common:language.switch_label")}
            aria-describedby={EFFECT_ID}
            className="flex items-center gap-2 text-xs text-slate-500"
          >
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <LanguageButton target="fr" active={lang === "fr"} label={t("common:language.fr_name")} onSelect={switchLang} />
            <span className="text-slate-300" aria-hidden="true">
              |
            </span>
            <LanguageButton target="en" active={lang === "en"} label={t("common:language.en_name")} onSelect={switchLang} />
            <span id={EFFECT_ID} className="sr-only">
              {effect}
            </span>
          </div>
        </TooltipTrigger>
        <TooltipContent side="right" className="max-w-56">
          {effect}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
