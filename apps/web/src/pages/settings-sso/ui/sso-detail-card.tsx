import { useEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { Check, Copy } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";
import type { SsoProviderDto } from "@nolvi/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { toast } from "@/shared/ui/sonner";
import { jitRoleLabel } from "@/entities/sso/model";

// Carte de lecture du fournisseur SSO (UI-SPEC « Detail card »). Le secret client n'est jamais affiché (D6) :
// le DTO ne le porte pas, la carte montre seulement la fin de l'identifiant client.

const COPIED_FEEDBACK_MS = 2000;
const REDIRECT_URI_ID = "sso-redirect-uri";
const REDIRECT_URI_HELP_ID = "sso-redirect-uri-help";
const JIT_ON_CLASS = "bg-green-100 text-green-700 py-1";
const JIT_OFF_CLASS = "bg-slate-100 text-slate-700 py-1";

// Redéclaré ici (gap-1 au lieu de gap-0.5, UI-SPEC « Spacing ») : le helper de settings-ai n'est pas exporté.
export function DefinitionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:gap-4">
      <dt className="w-28 shrink-0 text-sm text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

interface RedirectUriFieldProps {
  /** Adresse complète à enregistrer chez le fournisseur ; vide = pas encore calculable (aperçu de création). */
  value: string;
}

export function RedirectUriField({ value }: RedirectUriFieldProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  async function handleCopy() {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("settings-sso:toast.copied"));
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      // Presse-papiers refusé : on sélectionne l'adresse pour que l'owner la copie à la main.
      inputRef.current?.select();
      toast.error(t("settings-sso:toast.copy_failed"));
    }
  }

  const CopyIcon = copied ? Check : Copy;

  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={REDIRECT_URI_ID}>{t("settings-sso:fields.redirect_uri.label")}</Label>
      <div className="flex gap-2">
        <Input
          ref={inputRef}
          id={REDIRECT_URI_ID}
          readOnly
          value={value}
          placeholder={t("settings-sso:fields.redirect_uri.placeholder_empty")}
          aria-describedby={REDIRECT_URI_HELP_ID}
          className="min-w-0 overflow-x-auto font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          type="button"
          variant="outline"
          className="w-10 shrink-0 px-0"
          disabled={!value}
          aria-label={t("settings-sso:actions.copy")}
          onClick={() => void handleCopy()}
        >
          <CopyIcon className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <p id={REDIRECT_URI_HELP_ID} className="text-xs text-slate-500">
        {t("settings-sso:fields.redirect_uri.help")}
      </p>
    </div>
  );
}

const DELETE_ACTION_CLASS = "border border-red-200 bg-red-50 text-red-700 hover:bg-red-100";

export interface DeleteSsoDialogProps {
  providerId: string;
  open: boolean;
  /** Suppression en cours : les deux boutons sont désactivés (T-02.2-48). */
  isPending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

// Confirmation de suppression (UI-SPEC « Delete flow », patron de revoke-key-dialog) : l'annulation reçoit le focus
// initial (défaut Radix). Le dialogue reste ouvert pendant la requête : la page le ferme au succès comme à l'échec.
export function DeleteSsoDialog({ providerId, open, isPending, onOpenChange, onConfirm }: DeleteSsoDialogProps) {
  const { t } = useTranslation();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("settings-sso:dialogs.delete.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            <Trans
              i18nKey="settings-sso:dialogs.delete.body"
              values={{ providerId }}
              components={{ code: <code className="font-mono" /> }}
            />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>{t("settings-sso:dialogs.delete.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={isPending}
            className={DELETE_ACTION_CLASS}
            onClick={(event) => {
              // L'action Radix ferme le dialogue au clic : on l'empêche, il reste ouvert pendant la requête.
              event.preventDefault();
              onConfirm();
            }}
          >
            {isPending ? t("settings-sso:dialogs.delete.pending") : t("settings-sso:dialogs.delete.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface SsoDetailCardProps {
  provider: SsoProviderDto;
  /** Rendu seulement si fourni : le bouton de modification arrive avec le formulaire d'édition. */
  onEdit?: () => void;
  /** Rendu seulement si fourni : ouvre la boîte de confirmation (la suppression part de la boîte). */
  onDelete?: () => void;
  /** Pilotage de la boîte de confirmation par la page ; sans lui, la carte ne rend aucune boîte. */
  deleteDialog?: Omit<DeleteSsoDialogProps, "providerId">;
  /** Cible du focus après une création ou une modification (le titre porte tabIndex -1). */
  headingRef?: Ref<HTMLHeadingElement>;
}

export function SsoDetailCard({ provider, onEdit, onDelete, deleteDialog, headingRef }: SsoDetailCardProps) {
  const { t } = useTranslation();
  const roleLabel = jitRoleLabel(provider.jitRole);

  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-slate-900 outline-none">
        {t("settings-sso:detail.title")}
      </h2>

      <dl className="flex flex-col gap-2">
        <DefinitionRow label={t("settings-sso:detail.provider_id")}>
          <span className="font-mono text-xs">{provider.providerId}</span>
        </DefinitionRow>
        <DefinitionRow label={t("settings-sso:detail.issuer")}>
          <span className="break-all font-mono text-xs">{provider.issuer}</span>
        </DefinitionRow>
        <DefinitionRow label={t("settings-sso:detail.client_id")}>
          {t("settings-sso:detail.client_id_value", { lastFour: provider.clientIdLastFour })}
        </DefinitionRow>
        <DefinitionRow label={t("settings-sso:detail.secret")}>{t("settings-sso:detail.secret_value")}</DefinitionRow>
        <DefinitionRow label={t("settings-sso:detail.domains")}>{provider.domains.join(", ")}</DefinitionRow>
        {/* D9 : statut de la preuve DNS, un seul pour tout le fournisseur. Mêmes pastilles que la création de comptes. */}
        <DefinitionRow label={t("settings-sso:detail.domains_status")}>
          {provider.domainVerified ? (
            <Badge className={JIT_ON_CLASS}>{t("settings-sso:detail.domains_verified")}</Badge>
          ) : (
            <Badge className={JIT_OFF_CLASS}>{t("settings-sso:detail.domains_pending")}</Badge>
          )}
        </DefinitionRow>
        <DefinitionRow label={t("settings-sso:detail.trust_idp_email")}>
          {provider.trustIdpEmail ? t("settings-sso:detail.trust_idp_email_on") : t("settings-sso:detail.trust_idp_email_off")}
        </DefinitionRow>
        <DefinitionRow label={t("settings-sso:detail.jit")}>
          {provider.jitEnabled ? (
            <Badge className={JIT_ON_CLASS}>{t("settings-sso:detail.jit_on", { role: roleLabel })}</Badge>
          ) : (
            <Badge className={JIT_OFF_CLASS}>{t("settings-sso:detail.jit_off")}</Badge>
          )}
        </DefinitionRow>
      </dl>

      <RedirectUriField value={provider.redirectURI} />

      {(onEdit || onDelete) && (
        <div className="flex flex-wrap gap-2">
          {onEdit && (
            <Button type="button" variant="outline" className="font-semibold" onClick={onEdit}>
              {t("settings-sso:actions.edit")}
            </Button>
          )}
          {onDelete && (
            <Button
              type="button"
              variant="outline"
              className="border-red-200 bg-red-50 font-semibold text-red-700 hover:bg-red-100"
              onClick={onDelete}
            >
              {t("settings-sso:actions.delete")}
            </Button>
          )}
        </div>
      )}

      {deleteDialog && <DeleteSsoDialog providerId={provider.providerId} {...deleteDialog} />}
    </section>
  );
}
