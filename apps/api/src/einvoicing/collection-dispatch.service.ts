import { ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { describeError } from "@kessel/auth";
import { basePrisma, forOrg, type Prisma } from "@kessel/db";
import {
  PA_PORT,
  type PaCollectionAmount,
  type PaCollectionResult,
  type PaCredentials,
  type PaPort,
} from "@kessel/einvoicing";
import { EINVOICE_ERROR_CODE } from "@kessel/shared";
import { NON_RESENDABLE_NOTICE_CODES } from "./collection-notice";
import { CLAIM_BATCH, CLAIM_LEASE_MS, FILE_RECHECK_MS, MAX_SUBMIT_ATTEMPTS, nextAttemptDelayMs } from "./transmission-backoff";
import { EInvoiceConnectionService } from "./einvoice-connection.service";
import { TransmissionEventsWriter } from "./transmission-events.writer";

// CollectionDispatchService : envoi des notices d'encaissement (212 « Encaissée ») en file à la plateforme agréée
// (EINV-04, D-01, D-05). Même mécanique que l'envoi des factures (TransmissionDispatchService) : aucun appel réseau dans
// une transaction de paiement, tout part d'ici, depuis un cron.
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : la réclamation est une
// requête inter-org BORNÉE (lot de CLAIM_BATCH lignes, transmission DEPOSITED et connexion ACTIVE de la MÊME org
// seulement, gabarit $queryRaw paramétré, aucune concaténation). Ensuite chaque ligne est traitée avec son orgId
// explicite, et toute écriture d'état est conditionnée au bail (where { id, orgId, lockedUntil }) : un travailleur en
// retard n'écrase rien. Les lectures passent par forOrg.
//
// Sûreté de l'envoi : SENDING et l'heure de début sont écrits AVANT l'appel à la PA (qui n'offre aucune clé
// d'idempotence). Avant tout nouvel envoi dont un essai a pu aboutir, on adopte le 212 déjà présent chez la PA.

// Marge avant sendStartedAt pour reconnaître un 212 enregistré par un essai ambigu (écart d'horloge PA / Kessel).
export const COLLECTION_ADOPT_MARGIN_MS = 300_000;

// Longueur maximale d'un code de refus de la PA conservé (donnée tierce : bornée avant toute persistance).
// Code de cycle de vie neutre de « Encaissée ».
const COLLECTION_LIFECYCLE_CODE = "212";
const MAX_REFUSAL_CODE_LENGTH = 64;
const ADAPTER_ERROR_CODE = "ADAPTER_ERROR";

// Ligne réclamée : lockedUntil est le jeton de bail, relu de la base (jamais recalculé côté JS).
interface ClaimedRow {
  id: string;
  orgId: string;
  lockedUntil: Date;
}

type NoticeRow = NonNullable<Awaited<ReturnType<CollectionDispatchService["loadNotice"]>>>;

@Injectable()
export class CollectionDispatchService {
  private readonly logger = new Logger(CollectionDispatchService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(PA_PORT) private readonly pa: PaPort,
    @Inject(EInvoiceConnectionService) private readonly connections: EInvoiceConnectionService,
    @Inject(TransmissionEventsWriter) private readonly events: TransmissionEventsWriter,
  ) {}

  // Réclame les notices dues et traite chaque ligne. Une erreur inattendue sur une ligne est journalisée (nom et code
  // seulement) : son bail expire et la ligne suivante est traitée. Retourne le nombre de lignes réclamées.
  async dispatchDue(now: Date): Promise<number> {
    const claimed = await this.claim(now);
    for (const row of claimed) {
      try {
        await this.processRow(row, now);
      } catch (error: unknown) {
        this.logError("Envoi d'une notice d'encaissement en échec", error);
      }
    }
    return claimed.length;
  }

  // Renvoi demandé par l'owner (UI-SPEC A-10) : une notice FAILED d'une transmission DEPOSITED repart en file, essais
  // remis à zéro. sendStartedAt est conservé : le garde de doublon (adoptIfAlreadyDeclared) cherche le 212 déjà présent
  // chez la PA avant tout nouvel envoi (T-07-35). Une anomalie de données (NON_RESENDABLE_NOTICE_CODES) n'est jamais relançable (même échec garanti).
  async requestResend(orgId: string, transmissionId: string): Promise<void> {
    const notice = await forOrg(orgId).invoiceCollectionNotice.findFirst({
      where: { transmissionId },
      select: { id: true },
    });
    if (!notice) {
      throw new NotFoundException({
        message: "Notification d'encaissement introuvable dans l'organisation.",
        i18nKey: "api.einvoicing.collection_not_found",
      });
    }

    const now = new Date();
    await basePrisma.$transaction(async (tx) => {
      // Conditionnée à l'état : un double clic ou une notice reprise entre-temps ne rejoue pas le renvoi.
      const { count } = await tx.invoiceCollectionNotice.updateMany({
        where: {
          id: notice.id,
          orgId,
          status: "FAILED",
          transmission: { status: "DEPOSITED" },
          // OR explicite : « not » seul écarterait aussi les lastErrorCode nuls (NULL <> x n'est pas vrai en SQL).
          OR: [{ lastErrorCode: null }, { lastErrorCode: { notIn: [...NON_RESENDABLE_NOTICE_CODES] } }],
        },
        data: { status: "QUEUED", attempts: 0, lastErrorCode: null, lockedUntil: null, nextAttemptAt: now },
      });
      if (count !== 1) {
        throw new ConflictException({
          code: EINVOICE_ERROR_CODE.RETRY_NOT_ALLOWED,
          message: "Cette notification d'encaissement ne peut pas être renvoyée.",
          i18nKey: "api.einvoicing.collection_resend_not_allowed",
        });
      }
      await this.events.appendKesselEvent(tx, { orgId, transmissionId, kind: "COLLECTION_QUEUED", at: now });
    });
  }

  // Une seule requête : les notices dues, dont la transmission est DEPOSITED (identifiant PA connu, facture acceptée) et
  // la connexion ACTIVE, sont verrouillées sans attente (SKIP LOCKED) puis marquées d'un bail. Les jointures portent
  // sur orgId : aucune notice n'est réclamée avec la transmission ou la connexion d'une autre org.
  private async claim(now: Date): Promise<ClaimedRow[]> {
    const lease = new Date(now.getTime() + CLAIM_LEASE_MS);
    return basePrisma.$queryRaw<ClaimedRow[]>`
      WITH due AS (
        SELECT n."id"
        FROM "InvoiceCollectionNotice" n
        JOIN "InvoiceTransmission" t
          ON t."id" = n."transmissionId" AND t."orgId" = n."orgId"
          AND t."status" = 'DEPOSITED' AND t."paInvoiceId" IS NOT NULL
        JOIN "EInvoiceConnection" c ON c."orgId" = n."orgId" AND c."status" = 'ACTIVE'
        WHERE n."status" IN ('QUEUED', 'SENDING')
          AND n."nextAttemptAt" <= ${now}
          AND (n."lockedUntil" IS NULL OR n."lockedUntil" < ${now})
        ORDER BY n."nextAttemptAt"
        LIMIT ${CLAIM_BATCH}
        FOR UPDATE OF n SKIP LOCKED
      )
      UPDATE "InvoiceCollectionNotice" u
      SET "lockedUntil" = ${lease}
      FROM due
      WHERE u."id" = due."id"
      RETURNING u."id", u."orgId", u."lockedUntil"`;
  }

  private loadNotice(orgId: string, id: string) {
    return forOrg(orgId).invoiceCollectionNotice.findFirst({
      where: { id },
      include: { transmission: { select: { status: true, paInvoiceId: true } } },
    });
  }

  private async processRow(row: ClaimedRow, now: Date): Promise<void> {
    const notice = await this.loadNotice(row.orgId, row.id);
    const paInvoiceId = notice?.transmission.paInvoiceId ?? null;
    if (
      !notice ||
      (notice.status !== "QUEUED" && notice.status !== "SENDING") ||
      notice.transmission.status !== "DEPOSITED" ||
      paInvoiceId === null
    ) {
      await this.release(row);
      return;
    }

    // Sans identifiants lisibles (connexion changée entre-temps, clé perdue) : on repasse plus tard, sans compter d'essai.
    const creds = await this.connections.loadActiveCredentials(row.orgId);
    if (!creds) {
      await this.transition(row, { lockedUntil: null, nextAttemptAt: new Date(now.getTime() + FILE_RECHECK_MS) });
      return;
    }

    if (await this.adoptIfAlreadyDeclared(row, notice, paInvoiceId, creds, now)) return;
    await this.send(row, notice, paInvoiceId, creds, now);
  }

  // true : la notice a été traitée (adoptée, reprogrammée ou bloquée), rien à envoyer. false : la PA n'a pas de 212 pour
  // cette facture, on envoie. Jamais d'envoi à l'aveugle quand un essai antérieur a pu aboutir (T-07-29, Pattern 2).
  private async adoptIfAlreadyDeclared(
    row: ClaimedRow,
    notice: NoticeRow,
    paInvoiceId: string,
    creds: PaCredentials,
    now: Date,
  ): Promise<boolean> {
    // (a) Le relevé a déjà stocké un 212 de cette transmission : la PA connaît l'encaissement.
    const stored = await forOrg(row.orgId).invoiceTransmissionEvent.findFirst({
      where: { transmissionId: notice.transmissionId, kind: "PA_LIFECYCLE", lifecycleCode: COLLECTION_LIFECYCLE_CODE },
      select: { paEventId: true },
    });
    if (stored) {
      await this.markSent(row, stored.paEventId, now);
      return true;
    }

    // (b) Un essai antérieur est ambigu (réponse perdue, plantage) : on cherche son 212 chez la PA avant de renvoyer.
    if (notice.sendStartedAt === null) return false;
    let listing: Awaited<ReturnType<PaPort["listInvoiceEvents"]>>;
    try {
      listing = await this.pa.listInvoiceEvents(creds, paInvoiceId);
    } catch (error: unknown) {
      this.logError("Lecture des événements d'une facture PA en erreur", error);
      listing = { kind: "RETRYABLE", code: ADAPTER_ERROR_CODE };
    }
    if (listing.kind === "AUTH_FAILED") {
      await this.blockForAuth(row);
      return true;
    }
    if (listing.kind === "RETRYABLE") {
      // Liste inconnue : jamais d'envoi à l'aveugle. La lecture compte comme un essai pour que la boucle reste bornée.
      await this.scheduleRetry(row, notice.attempts + 1, boundRefusalCode(listing.code), now);
      return true;
    }

    const notBefore = notice.sendStartedAt.getTime() - COLLECTION_ADOPT_MARGIN_MS;
    const existing = listing.value.find(
      (event) =>
        event.kind === "LIFECYCLE" &&
        event.lifecycleCode === COLLECTION_LIFECYCLE_CODE &&
        isOccurredFrom(event.occurredAt, notBefore),
    );
    if (!existing) return false;
    await this.markSent(row, existing.paEventId, now);
    return true;
  }

  // SENDING et heure de début AVANT l'appel ; sendStartedAt garde sa première valeur.
  private async send(
    row: ClaimedRow,
    notice: NoticeRow,
    paInvoiceId: string,
    creds: PaCredentials,
    now: Date,
  ): Promise<void> {
    const started = await this.transition(row, {
      status: "SENDING",
      ...(notice.sendStartedAt === null ? { sendStartedAt: now } : {}),
    });
    if (!started) return;

    let result: PaCollectionResult;
    try {
      result = await this.pa.sendCollection(creds, {
        paInvoiceId,
        paidOn: notice.paidOn,
        currency: "EUR",
        amounts: notice.reportedData as unknown as PaCollectionAmount[],
      });
    } catch (error: unknown) {
      // Réponse perdue ou erreur réseau : l'envoi a pu aboutir, l'essai suivant cherche le 212 chez la PA d'abord.
      this.logError("Envoi d'une notice d'encaissement à la PA en erreur", error);
      await this.scheduleRetry(row, notice.attempts + 1, ADAPTER_ERROR_CODE, now);
      return;
    }

    switch (result.kind) {
      case "ACCEPTED":
        await this.markSent(row, result.paEventId, now);
        return;
      case "REFUSED":
        // Refus définitif de la PA : jamais renvoyé, l'owner voit l'échec.
        await this.fail(row, boundRefusalCode(result.code), {}, now);
        return;
      case "AUTH_FAILED":
        await this.blockForAuth(row);
        return;
      case "RETRYABLE":
        await this.scheduleRetry(row, notice.attempts + 1, boundRefusalCode(result.code), now);
        return;
    }
  }

  // Identifiants refusés : la connexion passe BLOCKED (l'owner la rétablit) et la notice repart en file sans qu'un essai
  // soit compté. La réclamation ne la reprend qu'une fois la connexion de nouveau ACTIVE.
  private async blockForAuth(row: ClaimedRow): Promise<void> {
    await this.connections.markBlocked(row.orgId, "INVALID_CREDENTIALS");
    await this.transition(row, { status: "QUEUED", lockedUntil: null });
  }

  // Essai réessayable : palier croissant et événement COLLECTION_RETRYING, puis FAILED RETRIES_EXHAUSTED au 8e essai.
  private async scheduleRetry(row: ClaimedRow, attempts: number, code: string, now: Date): Promise<void> {
    if (attempts >= MAX_SUBMIT_ATTEMPTS) {
      await this.fail(row, "RETRIES_EXHAUSTED", { attempts }, now);
      return;
    }
    await this.transition(
      row,
      {
        status: "QUEUED",
        attempts,
        lastErrorCode: code,
        lockedUntil: null,
        nextAttemptAt: new Date(now.getTime() + nextAttemptDelayMs(attempts)),
      },
      async (tx) => {
        await this.collectionEvent(tx, row, "COLLECTION_RETRYING", now, code);
      },
    );
  }

  // État d'échec visible : code machine en base et dans l'événement COLLECTION_FAILED (le web le traduit).
  private async fail(
    row: ClaimedRow,
    code: string,
    extra: Prisma.InvoiceCollectionNoticeUpdateManyMutationInput,
    now: Date,
  ): Promise<void> {
    await this.transition(
      row,
      { ...extra, status: "FAILED", lastErrorCode: code, lockedUntil: null, nextAttemptAt: null },
      async (tx) => {
        await this.collectionEvent(tx, row, "COLLECTION_FAILED", now, code);
      },
    );
  }

  private async markSent(row: ClaimedRow, paEventId: string | null, now: Date): Promise<void> {
    await this.transition(
      row,
      { status: "SENT", paEventId, lockedUntil: null, nextAttemptAt: null, lastErrorCode: null },
      async (tx) => {
        await this.collectionEvent(tx, row, "COLLECTION_SENT", now);
      },
    );
  }

  private async collectionEvent(
    tx: Prisma.TransactionClient,
    row: ClaimedRow,
    kind: "COLLECTION_SENT" | "COLLECTION_RETRYING" | "COLLECTION_FAILED",
    at: Date,
    reason?: string,
  ): Promise<void> {
    const notice = await tx.invoiceCollectionNotice.findFirst({
      where: { id: row.id, orgId: row.orgId },
      select: { transmissionId: true },
    });
    if (!notice) return;
    await this.events.appendKesselEvent(tx, {
      orgId: row.orgId,
      transmissionId: notice.transmissionId,
      kind,
      reason,
      at,
    });
  }

  // Écriture d'état conditionnée au bail, et les événements associés dans la même transaction. false : le bail a été
  // perdu (une autre instance a repris la ligne), rien n'est écrit.
  private async transition(
    row: ClaimedRow,
    data: Prisma.InvoiceCollectionNoticeUpdateManyMutationInput,
    after?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<boolean> {
    return basePrisma.$transaction(async (tx) => {
      const { count } = await tx.invoiceCollectionNotice.updateMany({
        where: { id: row.id, orgId: row.orgId, lockedUntil: row.lockedUntil },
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

  // Journal : nom et code seulement, jamais d'identifiants, de montants ni de corps de réponse de la PA (T-07-32).
  private logError(context: string, error: unknown): void {
    const { name, code } = describeError(error);
    this.logger.error(`${context} (${code ? `${name} ${code}` : name})`);
  }
}

function boundRefusalCode(code: string): string {
  const bounded = Array.from(code.trim()).slice(0, MAX_REFUSAL_CODE_LENGTH).join("");
  return bounded === "" ? "REFUSED" : bounded;
}

// Date illisible : on la tient pour récente (adopter un 212 douteux vaut mieux qu'en déclarer deux).
function isOccurredFrom(occurredAt: string, notBeforeMs: number): boolean {
  const time = new Date(occurredAt).getTime();
  return Number.isNaN(time) || time >= notBeforeMs;
}
