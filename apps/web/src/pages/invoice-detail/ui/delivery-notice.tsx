import { AlertTriangle } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";
import { autoEmailNotice } from "@/entities/invoice/model";

// D-19 : état de l'envoi automatique d'une facture d'acompte émise. Statut fixe seulement : aucun message
// d'erreur brut du serveur n'est affiché (T-3-36). SENT et PENDING n'ont pas de bloc.

const RED_CLASS = "border-red-200 bg-red-50 text-red-700";
const AMBER_CLASS = "border-amber-300 bg-amber-50 text-amber-700";

export function DeliveryNotice({ autoEmail }: { autoEmail: InvoiceDetailDto["autoEmail"] }) {
  const notice = autoEmailNotice(autoEmail);
  if (notice === null) return null;

  const isFailure = notice.tone === "red";
  return (
    <div
      role={isFailure ? undefined : "status"}
      className={`mb-6 flex items-start gap-2 rounded-md border p-3 ${isFailure ? RED_CLASS : AMBER_CLASS}`}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="flex-1 text-sm">{notice.text}</p>
    </div>
  );
}
