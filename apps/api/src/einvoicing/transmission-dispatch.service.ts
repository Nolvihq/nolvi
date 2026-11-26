import { createHash } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { describeError } from "@kessel/auth";
import { basePrisma, forOrg, type Prisma } from "@kessel/db";
import { PA_PORT, type PaCredentials, type PaPort } from "@kessel/einvoicing";
import { StorageService, facturxPdfKey } from "@kessel/proposals";
import type { InvoiceDto } from "@kessel/shared";
import { InvoicesReadService } from "../invoices/invoices-read.service";
import { CLAIM_BATCH, CLAIM_LEASE_MS, FILE_RECHECK_MS } from "./transmission-backoff";
import { EInvoiceConnectionService } from "./einvoice-connection.service";
import { TransmissionEventsWriter } from "./transmission-events.writer";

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

    const bytes = await this.prepareFile(row, transmission, invoice, now);
    if (!bytes) return;

    await this.send(row, transmission, creds, bytes, now);
  }

  // Octets à envoyer : la copie figée. Premier envoi : copie de facturx.pdf puis gel. null : la ligne a été reprogrammée.
  private async prepareFile(
    row: ClaimedRow,
    transmission: TransmissionRow,
    invoice: InvoiceDto,
    now: Date,
  ): Promise<Buffer | null> {
    let frozenKey = transmission.frozenKey;
    let frozenSha256 = transmission.frozenSha256;

    if (frozenKey === null) {
      if (invoice.facturxStatus !== "DONE") {
        await this.reschedule(row, new Date(now.getTime() + FILE_RECHECK_MS));
        return null;
      }
      const frozen = await this.freeze(row, transmission, now);
      if (!frozen) return null;
      frozenKey = frozen.key;
      frozenSha256 = frozen.sha256;
    }

    const bytes = await this.storage.getTransmittedPdf(frozenKey);
    if (sha256Of(bytes) !== frozenSha256) throw new Error("Copie figée altérée : empreinte différente");
    return bytes;
  }

  // Copie les octets du Factur-X sous la clé propre de la transmission et enregistre leur empreinte (D-10). L'écriture
  // est conditionnée au bail ET à frozenKey nul : un seul gel par transmission.
  private async freeze(
    row: ClaimedRow,
    transmission: TransmissionRow,
    now: Date,
  ): Promise<{ key: string; sha256: string } | null> {
    const source = await this.storage.getFacturxPdf(facturxPdfKey(row.orgId, transmission.invoiceId));
    const sha256 = sha256Of(source);
    const key = await this.storage.putTransmittedPdf(row.orgId, transmission.invoiceId, transmission.id, source);
    const done = await this.transition(row, { frozenKey: key, frozenSha256: sha256 }, async (tx) => {
      await this.events.appendKesselEvent(tx, {
        orgId: row.orgId,
        transmissionId: row.id,
        kind: "FILE_FROZEN",
        at: now,
      });
    }, { frozenKey: null });
    return done ? { key, sha256 } : null;
  }

  // SUBMITTING et heure de début AVANT l'appel ; submitStartedAt garde sa première valeur (la recherche par external_id
  // doit remonter jusqu'au premier envoi possible).
  private async send(
    row: ClaimedRow,
    transmission: TransmissionRow,
    creds: PaCredentials,
    bytes: Buffer,
    now: Date,
  ): Promise<void> {
    const started = await this.transition(row, {
      status: "SUBMITTING",
      attempts: { increment: 1 },
      ...(transmission.submitStartedAt === null ? { submitStartedAt: now } : {}),
    });
    if (!started) return;

    const result = await this.pa.submit(creds, { bytes, externalId: transmission.id });
    if (result.kind !== "ACCEPTED") return;

    await this.transition(
      row,
      {
        status: "SUBMITTED",
        paInvoiceId: result.paInvoiceId,
        reasonCode: null,
        lockedUntil: null,
        nextAttemptAt: null,
        lastEventAt: now,
      },
      async (tx) => {
        await this.events.appendKesselEvent(tx, { orgId: row.orgId, transmissionId: row.id, kind: "SENT", at: now });
        await this.events.applyPaEvents(tx, { orgId: row.orgId, transmissionId: row.id }, result.events);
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
}

function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
