import { useRef, useState } from "react";
import { Check, Copy, Mail } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { toast } from "@/shared/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { useIssuePortalAccess } from "@/entities/contact/api";
import { useMailStatus } from "@/entities/mail/api";
import { defaultMailLocale, isMailActionDisabled } from "@/entities/mail/model";
import { useOrgSettings } from "@/pages/settings-vat/api";
import {
  PORTAL_ISSUE_ERROR_TOAST,
  PORTAL_LINK_VALIDITY,
  portalSendDisabledReason,
  portalSendToast,
} from "../model";

// Bloc « Accès portail » de la fiche contact (UI-SPEC Surface 4, D-06.4). La copie du lien reste toujours
// possible (D-07) ; seul l'envoi par email dépend du SMTP. Le lien n'apparaît que dans l'input readOnly.

const SEND_REASON_ID = "portal-send-disabled-reason";
const COPIED_FEEDBACK_MS = 2000;

interface PortalAccessSectionProps {
  contact: { id: string; email: string };
}

export function PortalAccessSection({ contact }: PortalAccessSectionProps) {
  const mailStatus = useMailStatus();
  const { data: orgSettings } = useOrgSettings();
  const { mutate: issue, isPending } = useIssuePortalAccess(contact.id);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sendDisabledReason = portalSendDisabledReason({
    mailDisabled: isMailActionDisabled(mailStatus),
    contactEmail: contact.email,
  });

  function handleIssue(sendEmail: boolean) {
    issue(
      { sendEmail, locale: defaultMailLocale(orgSettings?.defaultLocale) },
      {
        onSuccess: (res) => {
          setLink(res.link);
          if (!sendEmail) return;
          const message = portalSendToast({ emailSent: res.emailSent, email: contact.email });
          if (res.emailSent) toast.success(message);
          else toast.error(message);
        },
        onError: () => toast.error(PORTAL_ISSUE_ERROR_TOAST),
      },
    );
  }

  async function handleCopy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Lien copié dans le presse-papiers.");
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      inputRef.current?.select();
      toast.error("Copie impossible. Sélectionnez le lien et copiez-le manuellement.");
    }
  }

  const sendButton = (
    <Button variant="outline" disabled={sendDisabledReason !== null || isPending} onClick={() => handleIssue(true)}>
      <Mail className="h-4 w-4" aria-hidden="true" />
      Envoyer l'accès portail par email
    </Button>
  );

  return (
    <section>
      <h2 className="mb-3 mt-6 text-sm font-semibold text-slate-700">Accès portail</h2>
      <div className="flex gap-2">
        <Button variant="outline" disabled={isPending} aria-busy={isPending} onClick={() => handleIssue(false)}>
          {isPending ? "Génération…" : "Générer l'accès portail"}
        </Button>
        {sendDisabledReason === null ? (
          sendButton
        ) : (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex" tabIndex={0} aria-describedby={SEND_REASON_ID}>
                  {sendButton}
                </span>
              </TooltipTrigger>
              <TooltipContent>{sendDisabledReason}</TooltipContent>
            </Tooltip>
            <span id={SEND_REASON_ID} className="sr-only">
              {sendDisabledReason}
            </span>
          </TooltipProvider>
        )}
      </div>

      {link && (
        <div className="mt-3 flex gap-2">
          <Input
            ref={inputRef}
            readOnly
            value={link}
            className="font-mono text-xs"
            aria-label="Lien d'accès portail"
            onFocus={(e) => e.currentTarget.select()}
          />
          <Button onClick={handleCopy}>
            {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
            Copier le lien
          </Button>
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">{PORTAL_LINK_VALIDITY}</p>
    </section>
  );
}
