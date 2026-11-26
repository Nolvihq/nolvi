import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/badge";
import { cn } from "@/shared/lib/utils";
import { exportDownloadHref } from "@/entities/org-exports/api";
import type { ExportStatusView, ExportTone } from "@/entities/org-exports/model";

// Éléments communs aux lignes d'export RGPD et mensuel (04-UI-SPEC Surface 7).

const TONE_CLASS: Record<ExportTone, string> = {
  neutral: "bg-slate-100 text-slate-700",
  success: "bg-green-100 text-green-700",
  danger: "bg-red-100 text-red-700",
};

export function ExportStatusBadge({ view }: { view: ExportStatusView }) {
  return (
    <Badge className={TONE_CLASS[view.tone]}>
      {view.spinning && <Loader2 className="mr-1 h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
      {view.label}
    </Badge>
  );
}

// Lien authentifié par cookie (même origine), stylé comme `Button` `outline` `sm` : `buttonVariants` n'est pas
// exporté et `shared/ui` n'est pas modifié par la phase (UI-SPEC). `download` évite de quitter l'application.
export function ExportDownloadLink({ id, label }: { id: string; label: string }) {
  const { t } = useTranslation();
  return (
    <a
      href={exportDownloadHref(id)}
      download
      aria-label={label}
      className={cn(
        "inline-flex h-9 items-center justify-center whitespace-nowrap rounded-md border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900",
        "transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      {t("settings-data:exports.download")}
    </a>
  );
}

export function ExportIssue({ view }: { view: ExportStatusView }) {
  if (!view.issue) return null;
  return <p className={cn("text-xs", view.tone === "danger" ? "text-red-700" : "text-slate-500")}>{view.issue}</p>;
}
