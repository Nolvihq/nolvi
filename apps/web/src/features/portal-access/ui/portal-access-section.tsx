import { useRef, useState } from "react";
import { Check, Copy, Mail } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { toast } from "@/shared/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { useIssuePortalAccess } from "@/entities/contact/api";
import { useMailStatus } from "@/entities/mail/api";
import { defaultMailLocale, isMailActionDisabled } from "@/entities/mail/model";
import { useOrgSettings } from "@/pages/settings-vat/api";
import { portalIssueErrorToast, portalLinkValidity, portalSendDisabledReason, portalSendToast } from "../model";

// Bloc « Accès portail » de la fiche contact (UI-SPEC Surface 4, D-06.4). La copie du lien reste toujours
// possible (D-07) ; seul l'envoi par email dépend du SMTP. Le lien n'apparaît que dans l'input readOnly.

const SEND_REASON_ID = "portal-send-disabled-reason";
const COPIED_FEEDBACK_MS = 2000;

interface PortalAccessSectionProps {
  contact: { id: string; email: string };
}

export function PortalAccessSection({ contact }: PortalAccessSectionProps) {
  const { t } = useTranslation();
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
        onError: () => toast.error(portalIssueErrorToast()),
      },
    );
  }

  async function handleCopy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast.success(t("organisations:portal_access.toast.copied"));
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      inputRef.current?.select();
      toast.error(t("organisations:portal_access.toast.copy_failed"));
    }
  }

  const sendButton = (
    <Button variant="outline" disabled={sendDisabledReason !== null || isPending} onClick={() => handleIssue(true)}>
      <Mail className="h-4 w-4" aria-hidden="true" />
      {t("organisations:portal_access.send_email")}
    </Button>
  );

  return (
    <section>
      <h2 className="mb-3 mt-6 text-sm font-semibold text-slate-700">{t("organisations:portal_access.title")}</h2>
      <div className="flex gap-2">
        <Button variant="outline" disabled={isPending} aria-busy={isPending} onClick={() => handleIssue(false)}>
          {isPending ? t("organisations:portal_access.generating") : t("organisations:portal_access.generate")}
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
            aria-label={t("organisations:portal_access.link_label")}
            onFocus={(e) => e.currentTarget.select()}
          />
          <Button onClick={handleCopy}>
            {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
            {t("organisations:portal_access.copy_link")}
          </Button>
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">{portalLinkValidity()}</p>
    </section>
  );
}
