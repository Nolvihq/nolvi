import { createHash } from "node:crypto";
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { describeError } from "@kessel/auth";
import { basePrisma, forOrg, type Prisma } from "@kessel/db";
import {
  PA_PORT,
  type PaCredentials,
  type PaEvent,
  type PaPort,
  type PaProcessingRule,
  type PaSubmitResult,
} from "@kessel/einvoicing";
import { StorageService, facturxPdfKey } from "@kessel/proposals";
import { EINVOICE_ERROR_CODE, RETRY_NOT_ALLOWED_REASON, type EInvoiceErrorBody, type InvoiceDto } from "@kessel/shared";
import { InvoiceFinalizationService } from "../invoices/invoice-finalization.service";
import { InvoicesReadService } from "../invoices/invoices-read.service";
import {
  CLAIM_BATCH,
  CLAIM_LEASE_MS,
  FILE_RECHECK_MS,
  FILE_WAIT_MS,
  MAX_FILE_ATTEMPTS,
  MAX_SUBMIT_ATTEMPTS,
  nextAttemptDelayMs,
} from "./transmission-backoff";
import { CONNECTION_REPLACED_EVENT_REASON, EInvoiceConnectionService } from "./einvoice-connection.service";
import { TransmissionEventsWriter } from "./transmission-events.writer";
import { NON_RETRYABLE_FAILURE_REASONS, hasIssuedCreditNote, isNonRetryableFailureReason } from "./transmission-failure";

// TransmissionDispatchService : envoi des documents en file à la plateforme agréée (EINV-02, EINV-05, D-09, D-10).
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : la réclamation est une
// requête inter-org BORNÉE (lot de CLAIM_BATCH lignes, connexions ACTIVE seulement, gabarit $queryRaw paramétré, aucune
// concaténation). Ensuite chaque ligne est traitée avec son orgId explicite, et toute écriture d'état est conditionnée
// au bail (where { id, orgId, lockedUntil }) : un travailleur en retard n'écrase rien. Les lectures passent par forOrg.
//
// Sûreté de l'envoi : l'état SUBMITTING et l'heure de début sont écrits AVANT l'appel à la PA (qui n'offre aucune clé
// d'idempotence) ; les octets envoyés sont toujours la copie figée au premier envoi (frozenKey, empreinte revérifiée).

// Ligne réclamée : lockedUntil est le jeton de bail, relu de la base (jamais recalculé côté JS).
interface ClaimedRow {
  id: string;
  orgId: string;
  lockedUntil: Date;
}

type TransmissionRow = NonNullable<Awaited<ReturnType<TransmissionDispatchService["loadTransmission"]>>>;

const DISPATCHABLE_STATUSES: readonly string[] = ["PENDING", "SUBMITTING"];


@Injectable()
export class TransmissionDispatchService {
  private readonly logger = new Logger(TransmissionDispatchService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(PA_PORT) private readonly pa: PaPort,
    @Inject(EInvoiceConnectionService) private readonly connections: EInvoiceConnectionService,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
    @Inject(InvoiceFinalizationService) private readonly finalization: InvoiceFinalizationService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(TransmissionEventsWriter) private readonly events: TransmissionEventsWriter,
  ) {}

  // Réclame les transmissions dues et traite chaque ligne. Une erreur inattendue sur une ligne est journalisée
  // (nom et code seulement) : son bail expire et la ligne suivante est traitée. Retourne le nombre de lignes réclamées.
  async dispatchDue(now: Date): Promise<number> {
    const claimed = await this.claim(now);
    for (const row of claimed) {
      try {
        await this.processRow(row, now);
      } catch (error: unknown) {
        const { name, code } = describeError(error);
        this.logger.error(`Envoi d'une transmission en échec (${code ? `${name} ${code}` : name})`);
      }
    }
    return claimed.length;
  }

  // Renvoi par l'owner (A-21, D-11) : une transmission FAILED que la PA n'a JAMAIS acceptée (identifiant PA nul) repart
  // en file avec les mêmes octets figés. Un document que la PA a accepté ne se renvoie jamais (ni son numéro) : la
  // correction passe par un avoir. submitStartedAt est conservé : la recherche par external_id précède tout nouvel envoi
  // (la PA a pu accepter un envoi dont la réponse a été perdue). Lecture par forOrg, état et événement en une transaction.
  async requestRetry(orgId: string, transmissionId: string): Promise<void> {
    const transmission = await this.loadTransmission(orgId, transmissionId);
    if (!transmission) throw new NotFoundException({
      message: "Transmission introuvable dans l'organisation.",
      i18nKey: "api.einvoicing.transmission_not_found",
    });
    // CONNECTION_REPLACED et FILE_ALTERED : jamais de renvoi (voir NON_RETRYABLE_FAILURE_REASONS).
    if (
      transmission.status !== "FAILED" ||
      transmission.paInvoiceId !== null ||
      isNonRetryableFailureReason(transmission.reasonCode)
    ) {
      throw retryError(
        EINVOICE_ERROR_CODE.RETRY_NOT_ALLOWED,
        "Cette transmission ne peut pas être renvoyée : corrigez par un avoir.",
        "api.einvoicing.retry_not_allowed",
      );
    }
    // Facture déjà créditée : son avoir a été classé CORRECTS_UNACCEPTED (non transmis), l'origine ne repart jamais.
    if (await hasIssuedCreditNote(orgId, transmission.invoiceId)) {
      throw retryError(
        EINVOICE_ERROR_CODE.RETRY_NOT_ALLOWED,
        "Cette facture est déjà corrigée par un avoir : elle ne peut plus être renvoyée.",
        "api.einvoicing.retry_credited",
        RETRY_NOT_ALLOWED_REASON.CREDITED,
      );
    }
    if (transmission.reasonCode === "FILE_NOT_READY" && transmission.frozenKey === null) {
      const invoice = await this.invoicesRead.getForOrg(orgId, transmission.invoiceId);
      if (invoice?.facturxStatus !== "DONE") {
        throw retryError(
          EINVOICE_ERROR_CODE.FILE_NOT_READY,
          "Le Factur-X de cette facture n'est pas prêt : régénérez-le avant de renvoyer.",
          "api.einvoicing.file_not_ready",
        );
      }
    }

    const now = new Date();
    await basePrisma.$transaction(async (tx) => {
      // Conditionnée à l'état lu : un double clic ou une reprise concurrente ne rejoue pas le renvoi.
      const { count } = await tx.invoiceTransmission.updateMany({
        where: {
          id: transmissionId,
          orgId,
          status: "FAILED",
          paInvoiceId: null,
          // OR explicite : « notIn » seul écarterait aussi les reasonCode nuls (NULL <> x n'est pas vrai en SQL).
          OR: [{ reasonCode: null }, { reasonCode: { notIn: [...NON_RETRYABLE_FAILURE_REASONS] } }],
        },
        data: {
          status: "PENDING",
          attempts: 0,
          fileAttempts: 0,
          reasonCode: null,
          lockedUntil: null,
          nextAttemptAt: now,
          lastEventAt: now,
        },
      });
      if (count !== 1) {
        throw retryError(
          EINVOICE_ERROR_CODE.RETRY_NOT_ALLOWED,
          "Cette transmission ne peut pas être renvoyée : corrigez par un avoir.",
          "api.einvoicing.retry_not_allowed",
        );
      }
      await this.events.appendKesselEvent(tx, { orgId, transmissionId, kind: "RETRIED", at: now });
    });
  }

  // Une seule requête : les lignes dues (connexion ACTIVE, bail absent ou expiré) sont verrouillées sans attente
  // (SKIP LOCKED) puis marquées d'un bail de 5 minutes. Deux instances ne réclament jamais la même ligne.
  private async claim(now: Date): Promise<ClaimedRow[]> {
    const lease = new Date(now.getTime() + CLAIM_LEASE_MS);
    return basePrisma.$queryRaw<ClaimedRow[]>`
      WITH due AS (
        SELECT t."id"
        FROM "InvoiceTransmission" t
        JOIN "EInvoiceConnection" c ON c."orgId" = t."orgId" AND c."status" = 'ACTIVE'
        WHERE t."status" IN ('PENDING', 'SUBMITTING')
          AND t."nextAttemptAt" <= ${now}
          AND (t."lockedUntil" IS NULL OR t."lockedUntil" < ${now})
        ORDER BY t."nextAttemptAt"
        LIMIT ${CLAIM_BATCH}
        FOR UPDATE OF t SKIP LOCKED
      )
      UPDATE "InvoiceTransmission" u
      SET "lockedUntil" = ${lease}
      FROM due
      WHERE u."id" = due."id"
      RETURNING u."id", u."orgId", u."lockedUntil"`;
  }

  private loadTransmission(orgId: string, id: string) {
    return forOrg(orgId).invoiceTransmission.findFirst({ where: { id } });
  }

  private async processRow(row: ClaimedRow, now: Date): Promise<void> {
    const transmission = await this.loadTransmission(row.orgId, row.id);
    if (!transmission || !DISPATCHABLE_STATUSES.includes(transmission.status)) {
      await this.release(row);
      return;
    }

    // Sans identifiants lisibles (connexion changée entre-temps, clé perdue) ou sans facture : on repasse plus tard,
    // sans compter d'essai, et on décale la ligne pour qu'elle ne bloque pas la tête du lot des autres orgs.
    const creds = await this.connections.loadActiveCredentials(row.orgId);
    const invoice = await this.invoicesRead.getForOrg(row.orgId, transmission.invoiceId);
    if (!creds || !invoice) {
      await this.reschedule(row, new Date(now.getTime() + FILE_RECHECK_MS));
      return;
    }

    // Un envoi a déjà commencé sans identifiant PA connu (réponse perdue, plantage, renvoi après échec ambigu) :
    // on cherche la facture chez la PA par external_id AVANT tout nouvel envoi (jamais deux factures pour un document).
    if (transmission.submitStartedAt !== null && transmission.paInvoiceId === null) {
      const handled = await this.recover(row, transmission, creds, now);
      if (handled) return;
    }

    const bytes = await this.prepareFile(row, transmission, invoice, now);
    if (!bytes) return;

    await this.send(row, transmission, creds, bytes, processingRuleOf(invoice), now);
  }

  // true : la ligne a été traitée (adoptée, reprogrammée ou bloquée) ; false : la PA ne connaît pas ce document, on envoie.
  private async recover(
    row: ClaimedRow,
    transmission: TransmissionRow,
    creds: PaCredentials,
    now: Date,
  ): Promise<boolean> {
    if (transmission.submitStartedAt === null) return false;
    let lookup: Awaited<ReturnType<PaPort["findSubmitted"]>>;
    try {
      lookup = await this.pa.findSubmitted(creds, { externalId: transmission.id, notBefore: transmission.submitStartedAt });
    } catch (error: unknown) {
      this.logAdapterError("Recherche d'un envoi à la PA en erreur", error);
      lookup = { kind: "RETRYABLE", code: "ADAPTER_ERROR" };
    }

    if (lookup.kind === "OK") {
      if (lookup.value === null) return false;
      await this.adopt(row, lookup.value.paInvoiceId, creds, now);
      return true;
    }
    if (lookup.kind === "AUTH_FAILED") {
      await this.blockForAuth(row, transmission.attempts);
      return true;
    }
    // Recherche incomplète : aucun envoi. La recherche compte comme un essai pour que la boucle reste bornée.
    await this.scheduleRetry(row, transmission.attempts + 1, now);
    return true;
  }

  // La PA a déjà la facture : on adopte son identifiant, SANS second envoi, et on rattrape ses événements.
  private async adopt(row: ClaimedRow, paInvoiceId: string, creds: PaCredentials, now: Date): Promise<void> {
    const events = await this.fetchInvoiceEvents(creds, paInvoiceId);
    await this.markSubmitted(row, paInvoiceId, events, now);
  }

  private async fetchInvoiceEvents(creds: PaCredentials, paInvoiceId: string): Promise<PaEvent[]> {
    try {
      const result = await this.pa.listInvoiceEvents(creds, paInvoiceId);
      return result.kind === "OK" ? result.value : [];
    } catch (error: unknown) {
      // Les événements manquants seront rattrapés par le relevé (06-06) : l'adoption ne dépend pas d'eux.
      this.logAdapterError("Lecture des événements d'une facture PA en erreur", error);
      return [];
    }
  }

  private async markSubmitted(row: ClaimedRow, paInvoiceId: string, events: PaEvent[], now: Date): Promise<void> {
    await this.transition(
      row,
      {
        status: "SUBMITTED",
        paInvoiceId,
        reasonCode: null,
        lockedUntil: null,
        nextAttemptAt: null,
        lastEventAt: now,
      },
      async (tx) => {
        await this.events.appendKesselEvent(tx, { orgId: row.orgId, transmissionId: row.id, kind: "SENT", at: now });
        await this.events.applyPaEvents(tx, { orgId: row.orgId, transmissionId: row.id }, events);
      },
    );
  }

  // Octets à envoyer : la copie figée. Premier envoi : porte Factur-X puis copie de facturx.pdf et gel. null : la ligne
  // a été reprogrammée, mise en échec ou perdue (bail), rien à envoyer pour ce passage. Un document déjà figé ne repasse
  // jamais par la porte : ses octets sont définitifs.
  private async prepareFile(
    row: ClaimedRow,
    transmission: TransmissionRow,
    invoice: InvoiceDto,
    now: Date,
  ): Promise<Buffer | null> {
    let frozenKey = transmission.frozenKey;
    let frozenSha256 = transmission.frozenSha256;

    if (frozenKey === null) {
      if (!(await this.passFacturxGate(row, transmission, invoice, now))) return null;
      try {
        const frozen = await this.freeze(row, transmission, now);
        if (!frozen) return null;
        frozenKey = frozen.key;
        frozenSha256 = frozen.sha256;
      } catch (error: unknown) {
        // Stockage objet indisponible : essai compté, palier, jamais d'envoi sans copie figée.
        this.logAdapterError("Gel du fichier transmis impossible", error);
        await this.scheduleRetry(row, transmission.attempts + 1, now);
        return null;
      }
    }

    let bytes: Buffer;
    try {
      bytes = await this.storage.getTransmittedPdf(frozenKey);
    } catch (error: unknown) {
      this.logAdapterError("Lecture de la copie figée impossible", error);
      await this.scheduleRetry(row, transmission.attempts + 1, now);
      return null;
    }
    if (sha256Of(bytes) !== frozenSha256) {
      // Octets différents de ceux enregistrés au gel : on n'envoie jamais ce fichier, l'owner voit l'échec (EINV-05).
      // FILE_ALTERED (et non FILE_NOT_READY) : un renvoi ne peut pas réussir, la correction passe par un avoir.
      this.logger.error("Copie figée d'une transmission altérée : empreinte différente, envoi refusé");
      await this.fail(row, "FILE_ALTERED", {}, now);
      return null;
    }
    return bytes;
  }

  // Porte Factur-X (Pitfall 3) : jamais d'envoi d'un PDF sans XML. DONE passe ; PENDING récent attend ; sinon on
  // régénère (3 fois au plus), puis FAILED FILE_NOT_READY visible.
  private async passFacturxGate(
    row: ClaimedRow,
    transmission: TransmissionRow,
    invoice: InvoiceDto,
    now: Date,
  ): Promise<boolean> {
    if (invoice.facturxStatus === "DONE") return true;

    const isRecentlyPending =
      invoice.facturxStatus === "PENDING" && now.getTime() - transmission.createdAt.getTime() < FILE_WAIT_MS;
    if (isRecentlyPending) {
      await this.reschedule(row, new Date(now.getTime() + FILE_RECHECK_MS));
      return false;
    }
    if (transmission.fileAttempts >= MAX_FILE_ATTEMPTS) {
      await this.fail(row, "FILE_NOT_READY", {}, now);
      return false;
    }

    // ne lève jamais, sauf fichier figé par une transmission (impossible ici : celle-ci n'est pas figée).
    const regenerated = await this.finalization.regenerateFacturx(row.orgId, invoice);
    if (regenerated.facturxStatus === "DONE") return true;

    const fileAttempts = transmission.fileAttempts + 1;
    if (fileAttempts >= MAX_FILE_ATTEMPTS) {
      await this.fail(row, "FILE_NOT_READY", { fileAttempts }, now);
    } else {
      await this.transition(row, {
        fileAttempts,
        lockedUntil: null,
        nextAttemptAt: new Date(now.getTime() + nextAttemptDelayMs(fileAttempts)),
      });
    }
    return false;
  }

  // Copie les octets du Factur-X sous la clé propre de la transmission et enregistre leur empreinte (D-10), en UNE
  // transaction qui tient le verrou de la ligne : la régénération du Factur-X (invoice-finalization) prend le même verrou
  // pour écrire facturx.pdf, donc la copie figée est toujours celle que la facture télécharge. Le verrou est pris par une
  // écriture conditionnée au bail ET à frozenKey nul : un seul gel par transmission, et un travailleur qui a perdu son
  // bail n'écrit jamais d'objet (zéro ligne = rien n'est copié). La lecture d'une autre instance reste bloquée jusqu'au
  // commit (la réclamation saute les lignes verrouillées).
  private async freeze(
    row: ClaimedRow,
    transmission: TransmissionRow,
    now: Date,
  ): Promise<{ key: string; sha256: string } | null> {
    return basePrisma.$transaction(
      async (tx) => {
        const locked = await tx.invoiceTransmission.updateMany({
          where: { id: row.id, orgId: row.orgId, lockedUntil: row.lockedUntil, frozenKey: null },
          data: { lockedUntil: row.lockedUntil },
        });
        if (locked.count !== 1) return null;

        const source = await this.storage.getFacturxPdf(facturxPdfKey(row.orgId, transmission.invoiceId));
        const sha256 = sha256Of(source);
        const key = await this.storage.putTransmittedPdf(row.orgId, transmission.invoiceId, transmission.id, source);
        await tx.invoiceTransmission.updateMany({
          where: { id: row.id, orgId: row.orgId },
          data: { frozenKey: key, frozenSha256: sha256 },
        });
        await this.events.appendKesselEvent(tx, { orgId: row.orgId, transmissionId: row.id, kind: "FILE_FROZEN", at: now });
        return { key, sha256 };
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
  }

  // SUBMITTING et heure de début AVANT l'appel ; submitStartedAt garde sa première valeur (la recherche par external_id
  // doit remonter jusqu'au premier envoi possible).
  private async send(
    row: ClaimedRow,
    transmission: TransmissionRow,
    creds: PaCredentials,
    bytes: Buffer,
    processingRule: PaProcessingRule,
    now: Date,
  ): Promise<void> {
    const attempts = transmission.attempts + 1;
    const started = await this.transition(row, {
      status: "SUBMITTING",
      attempts,
      ...(transmission.submitStartedAt === null ? { submitStartedAt: now } : {}),
    });
    if (!started) return;

    let result: PaSubmitResult;
    try {
      result = await this.pa.submit(creds, { bytes, externalId: transmission.id, processingRule });
    } catch (error: unknown) {
      // Réponse perdue ou erreur réseau : l'envoi a pu aboutir, l'essai suivant cherche par external_id d'abord.
      this.logAdapterError("Envoi à la PA en erreur", error);
      await this.scheduleRetry(row, attempts, now);
      return;
    }

    switch (result.kind) {
      case "ACCEPTED":
        await this.markSubmitted(row, result.paInvoiceId, result.events, now);
        return;
      case "REFUSED":
        // Pré-contrôle synchrone : la PA n'a pas accepté le fichier. Jamais un rejet (seuls les événements de la PA en posent).
        await this.fail(row, "PRECHECK", {}, now);
        return;
      case "AUTH_FAILED":
        await this.blockForAuth(row, transmission.attempts);
        return;
      case "RETRYABLE":
        await this.scheduleRetry(row, attempts, now);
        return;
    }
  }

  // Identifiants refusés : la connexion passe BLOCKED (l'owner la rétablit) et la transmission repart en file sans
  // qu'un essai soit compté. La réclamation ne reprend la ligne qu'une fois la connexion de nouveau ACTIVE.
  private async blockForAuth(row: ClaimedRow, attemptsBefore: number): Promise<void> {
    await this.connections.markBlocked(row.orgId, "INVALID_CREDENTIALS");
    await this.transition(row, { status: "PENDING", attempts: attemptsBefore, lockedUntil: null });
  }

  // Essai réessayable : palier croissant, puis FAILED RETRIES_EXHAUSTED au 8e essai. Le statut ne change pas.
  private async scheduleRetry(row: ClaimedRow, attempts: number, now: Date): Promise<void> {
    if (attempts >= MAX_SUBMIT_ATTEMPTS) {
      await this.fail(row, "RETRIES_EXHAUSTED", { attempts }, now);
      return;
    }
    await this.transition(row, {
      attempts,
      lockedUntil: null,
      nextAttemptAt: new Date(now.getTime() + nextAttemptDelayMs(attempts)),
    });
  }

  // État d'échec visible : code machine en base et dans l'événement FAILED (le web le traduit, aucune phrase stockée).
  private async fail(
    row: ClaimedRow,
    reason: "PRECHECK" | "RETRIES_EXHAUSTED" | "FILE_NOT_READY" | "FILE_ALTERED",
    extra: Prisma.InvoiceTransmissionUpdateManyMutationInput,
    now: Date,
  ): Promise<void> {
    await this.transition(
      row,
      { ...extra, status: "FAILED", reasonCode: reason, lockedUntil: null, nextAttemptAt: null, lastEventAt: now },
      async (tx) => {
        await this.events.appendKesselEvent(tx, { orgId: row.orgId, transmissionId: row.id, kind: "FAILED", reason, at: now });
      },
    );
  }

  // Écriture d'état conditionnée au bail, et les événements associés dans la même transaction. false : le bail a été
  // perdu (une autre instance a repris la ligne), rien n'est écrit.
  private async transition(
    row: ClaimedRow,
    data: Prisma.InvoiceTransmissionUpdateManyMutationInput,
    after?: (tx: Prisma.TransactionClient) => Promise<void>,
    extraWhere: Prisma.InvoiceTransmissionWhereInput = {},
  ): Promise<boolean> {
    return basePrisma.$transaction(async (tx) => {
      const { count } = await tx.invoiceTransmission.updateMany({
        where: { ...extraWhere, id: row.id, orgId: row.orgId, lockedUntil: row.lockedUntil },
        data,
      });
      if (count !== 1) return false;
      if (after) await after(tx);
      return true;
    });
  }

  private async release(row: ClaimedRow): Promise<void> {
    await this.transition(row, { lockedUntil: null });
  }

  private async reschedule(row: ClaimedRow, at: Date): Promise<void> {
    await this.transition(row, { lockedUntil: null, nextAttemptAt: at });
  }

  // Journal : nom et code seulement, jamais d'identifiants, d'octets ni de corps de réponse de la PA (T-06-523).
  private logAdapterError(context: string, error: unknown): void {
    const { name, code } = describeError(error);
    this.logger.error(`${context} (${code ? `${name} ${code}` : name})`);
  }
}

function retryError(
  code: EInvoiceErrorBody["code"],
  message: string,
  i18nKey: string,
  reason?: EInvoiceErrorBody["reason"],
): ConflictException {
  return new ConflictException({ code, message, i18nKey, ...(reason ? { reason } : {}) });
}

// Régime de traitement envoyé à la PA (D-14, T-07-38) : lu sur l'instantané acheteur figé à l'émission, jamais sur le
// client vivant (modifiable). Un acheteur public n'arrive jusqu'ici que si la PA déclarait le B2G à l'émission.
function processingRuleOf(invoice: InvoiceDto): PaProcessingRule {
  const snapshot = invoice.buyerSnapshot;
  const isPublic =
    snapshot !== null && typeof snapshot === "object" && (snapshot as Record<string, unknown>).isPublicEntity === true;
  return isPublic ? "B2G" : "B2B";
}

function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
