import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { KeyRound } from "lucide-react";
import { SSO_PROVIDER_ID_PATTERN, type PublicSsoConfigDto } from "@nolvi/shared";
import { usePublicSso } from "@/entities/sso/api";
import { startSsoSignIn } from "@/shared/lib/auth";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Separator } from "@/shared/ui/separator";
import { normalizeSsoIdInput, ssoSignInTargets } from "../lib/sso-sign-in";

// Entrée SSO de la page de connexion (SSO-02, D5), sous le formulaire mot de passe qui reste inchangé (SSO-03).
// Un seul message d'échec par mode : la page ne dit jamais pourquoi la connexion SSO échoue, ni si un
// identifiant existe. Le format de l'identifiant n'a pas de message non plus (pas d'oracle de format).

// Classes locales (UI-SPEC) : le bloc d'erreur de la page de connexion (px-3) n'est pas réutilisé.
const ERROR_CLASS = "rounded-md bg-red-50 px-4 py-2 text-xs text-red-600";
const PANEL_ID = "sso-id-panel";
const ID_INPUT_ID = "sso-id";
const ID_HELP_ID = "sso-id-help";
const ID_ERROR_ID = "sso-id-error";
const SSO_ID_MAX_LENGTH = 32;

export type SsoStartStatus = "idle" | "pending" | "error";

interface SsoSignInViewProps {
  config: PublicSsoConfigDto | undefined;
  status: SsoStartStatus;
  onStart: (providerId: string) => void;
  // Mode plusieurs fournisseurs : panneau de l'identifiant (ouvert ou non, valeur saisie).
  open: boolean;
  idValue: string;
  onOpenChange: (open: boolean) => void;
  onIdChange: (value: string) => void;
}

function Divider() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-4" aria-hidden="true">
      <Separator className="w-auto flex-1 shrink" />
      <span className="text-xs text-slate-500">{t("auth:sso.divider")}</span>
      <Separator className="w-auto flex-1 shrink" />
    </div>
  );
}

interface IdPanelProps {
  status: SsoStartStatus;
  idValue: string;
  onStart: (providerId: string) => void;
  onIdChange: (value: string) => void;
  onClose: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}

function IdPanel({ status, idValue, onStart, onIdChange, onClose, inputRef }: IdPanelProps) {
  const { t } = useTranslation();
  const isPending = status === "pending";
  const hasError = status === "error";
  const canSubmit = SSO_PROVIDER_ID_PATTERN.test(idValue) && !isPending;
  const describedBy = hasError ? `${ID_HELP_ID} ${ID_ERROR_ID}` : ID_HELP_ID;
  return (
    <form
      id={PANEL_ID}
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) onStart(idValue);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor={ID_INPUT_ID}>{t("auth:sso.id_label")}</Label>
        <Input
          id={ID_INPUT_ID}
          ref={inputRef}
          type="text"
          className="font-mono"
          autoComplete="organization"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={SSO_ID_MAX_LENGTH}
          value={idValue}
          placeholder={t("auth:sso.id_placeholder")}
          onChange={(e) => onIdChange(normalizeSsoIdInput(e.target.value))}
          aria-describedby={describedBy}
        />
        <p id={ID_HELP_ID} className="text-xs text-slate-500">
          {t("auth:sso.id_help")}
        </p>
      </div>
      {hasError && (
        <p id={ID_ERROR_ID} role="alert" className={ERROR_CLASS}>
          {t("auth:sso.start_error_id")}
        </p>
      )}
      <Button
        type="submit"
        variant="outline"
        className="w-full font-semibold"
        disabled={!canSubmit}
        aria-busy={isPending || undefined}
      >
        {isPending ? t("auth:sso.redirecting") : t("auth:sso.id_submit")}
      </Button>
    </form>
  );
}

/** Vue sans état : rien tant que la config est absente ou qu'aucun fournisseur n'est disponible. */
export function SsoSignInView({ config, status, onStart, open, idValue, onOpenChange, onIdChange }: SsoSignInViewProps) {
  const { t } = useTranslation();
  const entryRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Le focus suit l'ouverture du panneau ; la fermeture au clavier le rend au bouton (voir onClose).
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (config?.available !== true) return null;
  const providerId = config.providerId;
  const isSingle = providerId !== undefined;
  const isPending = status === "pending";

  const handleClose = () => {
    onOpenChange(false);
    entryRef.current?.focus();
  };

  return (
    <div className="mt-6 flex flex-col gap-4">
      <Divider />
      {isSingle ? (
        <Button
          type="button"
          variant="outline"
          className="w-full font-semibold"
          disabled={isPending}
          aria-busy={isPending || undefined}
          onClick={() => onStart(providerId)}
        >
          <KeyRound className="mr-2 h-4 w-4" aria-hidden="true" />
          {isPending ? t("auth:sso.redirecting") : t("auth:sso.button")}
        </Button>
      ) : (
        <>
          <Button
            ref={entryRef}
            type="button"
            variant="outline"
            className="w-full font-semibold"
            aria-expanded={open}
            aria-controls={PANEL_ID}
            onClick={() => (open ? handleClose() : onOpenChange(true))}
          >
            <KeyRound className="mr-2 h-4 w-4" aria-hidden="true" />
            {t("auth:sso.button")}
          </Button>
          {open && (
            <IdPanel
              status={status}
              idValue={idValue}
              onStart={onStart}
              onIdChange={onIdChange}
              onClose={handleClose}
              inputRef={inputRef}
            />
          )}
        </>
      )}
      {isSingle && status === "error" && (
        <p role="alert" className={ERROR_CLASS}>
          {t("auth:sso.start_error_single")}
        </p>
      )}
    </div>
  );
}

/** Message unique du retour d'un refus (`/login?sso=failed`) : même texte quelle que soit la cause. */
export function SsoFailedNotice() {
  const { t } = useTranslation();
  return (
    <p role="alert" className={`mb-6 ${ERROR_CLASS}`}>
      {t("auth:sso.failed_notice")}
    </p>
  );
}

/** Entrée SSO branchée sur la config publique et sur le démarrage de la connexion. */
export function SsoSignIn() {
  const query = usePublicSso();
  const { search } = useLocation();
  const [status, setStatus] = useState<SsoStartStatus>("idle");
  const [open, setOpen] = useState(false);
  const [idValue, setIdValue] = useState("");

  const handleStart = async (providerId: string) => {
    if (status === "pending") return;
    setStatus("pending");
    try {
      const url = await startSsoSignIn({ providerId, ...ssoSignInTargets(search) });
      // Reste en attente : la page quitte /login pour le fournisseur d'identité.
      window.location.assign(url);
    } catch {
      setStatus("error");
    }
  };

  return (
    <SsoSignInView
      config={query.data}
      status={status}
      onStart={(providerId) => void handleStart(providerId)}
      open={open}
      idValue={idValue}
      onOpenChange={setOpen}
      onIdChange={setIdValue}
    />
  );
}
