import { useTranslation } from "react-i18next";
import { Info } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";

// D-14 : message neutre d'un brouillon destiné à un client public. Le mode vient du serveur
// (publicRoutingMode, 07-06) et n'est jamais déduit ici ; l'avis n'entre pas dans la checklist et ne bloque
// jamais l'émission.

type PublicRoutingMode = NonNullable<InvoiceDetailDto["publicRoutingMode"]>;

export function PublicBuyerNotice({ mode }: { mode: InvoiceDetailDto["publicRoutingMode"] }) {
  const { t } = useTranslation();
  if (!mode) return null;
  const body: Record<PublicRoutingMode, string> = {
    manual: t("einvoicing:public.notice.body_manual"),
    via_pa: t("einvoicing:public.notice.body_via_pa"),
  };
  return (
    <div
      role="status"
      className="mb-6 flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600"
    >
      <Info className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 break-words">
        <p className="text-sm font-semibold text-slate-900">{t("einvoicing:public.notice.title")}</p>
        <p className="mt-1">{body[mode]}</p>
      </div>
    </div>
  );
}
