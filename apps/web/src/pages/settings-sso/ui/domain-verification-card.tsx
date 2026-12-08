import { Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SsoDomainVerificationDto } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { ssoVerificationError } from "@/entities/sso/model";
import { CopyField } from "./copy-field";
import { DefinitionRow } from "./sso-detail-card";

// Carte de preuve DNS des domaines (D9), sous la carte de lecture tant que le fournisseur n'est pas prouvé. Les noms
// d'enregistrement viennent de l'API tels quels, jamais reconstruits ici. Aucun texte du serveur n'est affiché : les
// erreurs passent par ssoVerificationError.

const VERIFY_ERROR_ID = "sso-verify-error";
const TITLE_ID = "sso-domain-verification-title";
const ERROR_BLOCK_CLASS = "rounded-md bg-red-50 px-4 py-2 text-xs text-red-600";

export type DomainVerificationStatus =
  | { kind: "loading" }
  | { kind: "error"; onRetry: () => void }
  | { kind: "ready"; verification: SsoDomainVerificationDto };

export interface DomainVerificationCardProps {
  status: DomainVerificationStatus;
  /** Domaines du fournisseur : seul un domaine de cette liste peut être nommé dans une erreur. */
  domains: readonly string[];
  isVerifying: boolean;
  /** Dernier échec de la vérification (ApiError ou autre), null sans échec. Jamais affiché tel quel. */
  verifyError: unknown;
  onVerify: () => void;
}

function VerificationRecords({ verification }: { verification: SsoDomainVerificationDto }) {
  const { t } = useTranslation();
  const copiedMessage = t("settings-sso:toast.dns_copied");
  const copyFailedMessage = t("settings-sso:toast.dns_copy_failed");

  return (
    <>
      <dl className="flex flex-col gap-2">
        <DefinitionRow label={t("settings-sso:verification.type_label")}>
          <span className="font-mono text-xs">{t("settings-sso:verification.type_value")}</span>
        </DefinitionRow>
      </dl>
      {verification.records.map((record, index) => (
        <CopyField
          key={record.name}
          id={`sso-dns-name-${index}`}
          label={t("settings-sso:verification.name_label", { domain: record.domain })}
          value={record.name}
          copyLabel={t("settings-sso:verification.copy_name", { domain: record.domain })}
          copiedMessage={copiedMessage}
          copyFailedMessage={copyFailedMessage}
        />
      ))}
      <CopyField
        id="sso-dns-value"
        label={t("settings-sso:verification.value_label")}
        value={verification.value}
        help={t("settings-sso:verification.value_help")}
        copyLabel={t("settings-sso:verification.copy_value")}
        copiedMessage={copiedMessage}
        copyFailedMessage={copyFailedMessage}
      />
      <p className="text-xs text-slate-500">{t("settings-sso:verification.propagation")}</p>
    </>
  );
}

export function DomainVerificationCard({ status, domains, isVerifying, verifyError, onVerify }: DomainVerificationCardProps) {
  const { t } = useTranslation();
  const failure = verifyError ? ssoVerificationError(verifyError, domains) : null;

  function renderBody() {
    switch (status.kind) {
      case "loading":
        return (
          <Skeleton role="status" aria-label={t("settings-sso:verification.loading")} className="h-40 w-full" />
        );
      case "error":
        return (
          <>
            <div role="alert" className={ERROR_BLOCK_CLASS}>
              {t("settings-sso:errors.verify_load")}
            </div>
            <Button type="button" variant="outline" className="self-start font-semibold" onClick={status.onRetry}>
              {t("common:states.error.retry")}
            </Button>
          </>
        );
      case "ready":
        return (
          <>
            <VerificationRecords verification={status.verification} />
            {failure && (
              <div id={VERIFY_ERROR_ID} role="alert" className={ERROR_BLOCK_CLASS}>
                {t(failure.messageKey, { domain: failure.domain ?? "" })}
              </div>
            )}
            <Button
              type="button"
              className="self-start font-semibold"
              disabled={isVerifying}
              aria-busy={isVerifying}
              aria-describedby={failure ? VERIFY_ERROR_ID : undefined}
              onClick={onVerify}
            >
              {isVerifying ? t("settings-sso:actions.verifying") : t("settings-sso:actions.verify")}
            </Button>
          </>
        );
    }
  }

  return (
    <section
      aria-labelledby={TITLE_ID}
      className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6"
    >
      <h2 id={TITLE_ID} className="text-base font-semibold text-slate-900">
        {t("settings-sso:verification.title")}
      </h2>
      <p className="text-sm text-slate-600">{t("settings-sso:verification.intro")}</p>
      <div role="note" className="flex gap-2 rounded-md border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
        <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
        <p>{t("settings-sso:verification.notice")}</p>
      </div>
      {renderBody()}
    </section>
  );
}
