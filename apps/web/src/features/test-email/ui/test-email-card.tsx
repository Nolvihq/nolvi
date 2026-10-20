import { useState } from "react";
import { AlertTriangle, Mail } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { toast } from "@/shared/ui/sonner";
import { cn } from "@/shared/lib/utils";
import { useSession } from "@/shared/lib/use-session";
import { useMailStatus, useSendTestEmail } from "@/entities/mail/api";
import { isMailActionDisabled, isValidEmail } from "@/entities/mail/model";
import {
  SMTP_MISSING_BANNER,
  TEST_EMAIL_BODY,
  TEST_EMAIL_TITLE,
  testEmailResultMessage,
} from "../model";

// Carte « Email de test » (UI-SPEC Surface 7, D-06.1). Montée par le parent pour l'owner uniquement ;
// le serveur reste l'autorité (403 pour un non-owner). Fail-closed sans SMTP confirmé.

const TO_ID = "test-email-to";
const TO_ERROR_ID = "test-email-to-error";
const INVALID_EMAIL_MESSAGE = "Saisissez une adresse email valide.";

type Outcome = { ok: boolean; message: string } | null;

export function TestEmailCard() {
  const { data: session } = useSession();
  const mailStatus = useMailStatus();
  const { mutate: sendTest, isPending } = useSendTestEmail();
  const [typedTo, setTypedTo] = useState<string | null>(null);
  const [toError, setToError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);

  const to = typedTo ?? session?.user.email ?? "";
  const mailDisabled = isMailActionDisabled(mailStatus);
  const smtpMissing = !mailStatus.isLoading && mailDisabled;

  function handleSend() {
    if (!isValidEmail(to)) {
      setToError(INVALID_EMAIL_MESSAGE);
      document.getElementById(TO_ID)?.focus();
      return;
    }
    setToError(null);
    setOutcome(null);
    sendTest(
      { to: to.trim() },
      {
        onSuccess: (res) => {
          const message = testEmailResultMessage({ ok: true, to: res.to });
          setOutcome({ ok: true, message });
          toast.success(message);
        },
        onError: (error) => {
          const message = testEmailResultMessage({ ok: false, error });
          setOutcome({ ok: false, message });
          toast.error(message);
        },
      },
    );
  }

  return (
    <section className="mt-6 max-w-xl rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{TEST_EMAIL_TITLE}</h2>
      <p className="mt-1 text-sm text-slate-500">{TEST_EMAIL_BODY}</p>

      {smtpMissing && (
        <p
          role="status"
          className="mt-3 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-700"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{SMTP_MISSING_BANNER}</span>
        </p>
      )}

      <div className="mt-3 flex flex-col gap-2">
        <Label htmlFor={TO_ID}>Envoyer à</Label>
        <Input
          id={TO_ID}
          type="email"
          className={cn("h-10", toError && "border-red-400")}
          value={to}
          onChange={(e) => {
            setTypedTo(e.target.value);
            if (toError) setToError(null);
          }}
          disabled={isPending}
          aria-invalid={toError ? "true" : undefined}
          aria-describedby={toError ? TO_ERROR_ID : undefined}
        />
        {toError && (
          <p id={TO_ERROR_ID} role="alert" className="text-xs text-red-600">
            {toError}
          </p>
        )}
      </div>

      <div className="mt-3 flex items-center gap-3">
        <Button variant="outline" onClick={handleSend} disabled={mailDisabled || isPending} aria-busy={isPending}>
          <Mail className="h-4 w-4" aria-hidden="true" />
          {isPending ? "Envoi…" : "Envoyer un email de test"}
        </Button>
        {outcome && (
          <p role={outcome.ok ? "status" : "alert"} className={cn("text-xs", outcome.ok ? "text-green-700" : "text-red-600")}>
            {outcome.message}
          </p>
        )}
      </div>
    </section>
  );
}
