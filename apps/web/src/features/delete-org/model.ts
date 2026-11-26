import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { ACCOUNT_ERROR_CODE } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { formatDateParis } from "@/entities/invoice/model";

// Suppression de l'organisation et du compte (RGPD-02, D-16 à D-18, U-19, 04-UI-SPEC Surface 8).
// Le serveur revalide tout (plan 19) : le web guide, ne décide de rien et ne promet rien de plus.

const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;

export interface DeletionConfirmInput {
  exportReady: boolean;
  keepInvoices: boolean;
  password: string;
  typedName: string;
  orgName: string;
  pending: boolean;
}

/** Les quatre prérequis réunis (D-16, D-17). Nom comparé exactement : casse et espaces comprises. */
export function canConfirmDeletion(input: DeletionConfirmInput): boolean {
  if (input.pending || !input.exportReady || !input.keepInvoices) return false;
  if (input.password.length === 0) return false;
  return input.orgName.length > 0 && input.typedName === input.orgName;
}

export interface SubmitGuard {
  /** Vrai pour la première demande, faux tant que la soumission en cours n'est pas libérée. */
  tryAcquire: () => boolean;
  release: () => void;
}

/**
 * Garde synchrone contre la double soumission (Entrée répétée) : `isPending` ne change qu'au rendu suivant, deux
 * événements `submit` du même rendu partiraient tous deux. Libérée seulement en cas d'échec.
 */
export function createSubmitGuard(): SubmitGuard {
  let inFlight = false;
  return {
    tryAcquire: () => {
      if (inFlight) return false;
      inFlight = true;
      return true;
    },
    release: () => {
      inFlight = false;
    },
  };
}

export interface DeletionErrorView {
  field: "password" | null;
  message: string;
}

// Copies de l'UI-SPEC (Copywriting, Suppression) ; les lignes sans copie spécifiée sont des phrases sobres,
// à valider par Anis. Résolues à l'appel dans la langue active.
function unscoped(message: string): DeletionErrorView {
  return { field: null, message };
}

function viewForCode(code: string): DeletionErrorView | undefined {
  switch (code) {
    case ACCOUNT_ERROR_CODE.INVALID_PASSWORD:
      return { field: "password", message: i18n.t("settings-data:delete.errors.invalid_password") };
    case ACCOUNT_ERROR_CODE.EXPORT_NOT_DOWNLOADED:
      return unscoped(i18n.t("settings-data:delete.errors.export_not_downloaded"));
    case ACCOUNT_ERROR_CODE.ORG_HAS_OTHER_OWNERS:
      return unscoped(i18n.t("settings-data:delete.errors.other_owners"));
    case ACCOUNT_ERROR_CODE.USER_OWNS_OTHER_ORG:
      return unscoped(i18n.t("settings-data:delete.errors.owns_other_org"));
    case ACCOUNT_ERROR_CODE.EXPORT_IN_PROGRESS:
      return unscoped(i18n.t("settings-data:delete.errors.export_in_progress"));
    case ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH:
      return unscoped(i18n.t("settings-data:delete.errors.name_mismatch"));
    case ACCOUNT_ERROR_CODE.KEEP_INVOICES_REQUIRED:
      return unscoped(i18n.t("settings-data:delete.errors.keep_invoices_required"));
    default:
      return undefined;
  }
}

function errorCode(error: ApiError): string | null {
  if (typeof error.body !== "object" || error.body === null) return null;
  const { code } = error.body as { code?: unknown };
  return typeof code === "string" ? code : null;
}

/** Phrase d'un refus de suppression. Le message du serveur n'est jamais repris. */
export function deletionErrorView(error: unknown): DeletionErrorView {
  if (error instanceof ApiError) {
    if (error.status === HTTP_TOO_MANY_REQUESTS) return unscoped(i18n.t("settings-data:delete.errors.too_many_attempts"));
    if (error.status === HTTP_SERVICE_UNAVAILABLE) return unscoped(i18n.t("settings-data:delete.errors.unavailable"));
    const code = errorCode(error);
    const known = code === null ? undefined : viewForCode(code);
    if (known) return known;
  }
  return unscoped(i18n.t("settings-data:delete.errors.generic"));
}

export type ExportPrerequisiteState = "missing" | "preparing" | "ready" | "downloaded";

export interface ExportPrerequisiteView {
  state: ExportPrerequisiteState;
  /** Vrai seulement si l'API le dit (`deletionExportReady`) et qu'aucun export n'est en cours. */
  satisfied: boolean;
  /** Export prêt à télécharger (le plus récent, non expiré), sinon null. */
  downloadId: string | null;
  /** JJ/MM/AAAA du dernier téléchargement, quand l'état est « downloaded ». */
  downloadedOn: string | null;
}

function isInProgress(dto: OrgExportDto): boolean {
  return dto.status === "PENDING" || dto.status === "RUNNING";
}

function newestBy(items: readonly OrgExportDto[], key: (dto: OrgExportDto) => string): OrgExportDto | null {
  let newest: OrgExportDto | null = null;
  for (const dto of items) {
    if (newest === null || key(dto) > key(newest)) newest = dto;
  }
  return newest;
}

/** État du prérequis « export complet téléchargé » : la preuve vient de `deletionExportReady`, jamais d'une case. */
export function exportPrerequisiteView(list: OrgExportListDto): ExportPrerequisiteView {
  if (list.rgpd.some(isInProgress)) {
    return { state: "preparing", satisfied: false, downloadId: null, downloadedOn: null };
  }

  if (list.deletionExportReady) {
    const lastDownload = newestBy(
      list.rgpd.filter((dto) => dto.downloadedAt !== null),
      (dto) => dto.downloadedAt ?? "",
    );
    const downloadedOn = lastDownload?.downloadedAt ? formatDateParis(lastDownload.downloadedAt) : null;
    return { state: "downloaded", satisfied: true, downloadId: null, downloadedOn };
  }

  const downloadable = newestBy(
    list.rgpd.filter((dto) => dto.status === "DONE" && !dto.expired),
    (dto) => dto.createdAt,
  );
  if (downloadable) return { state: "ready", satisfied: false, downloadId: downloadable.id, downloadedOn: null };
  return { state: "missing", satisfied: false, downloadId: null, downloadedOn: null };
}
