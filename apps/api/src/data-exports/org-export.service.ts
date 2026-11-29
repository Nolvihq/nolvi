import { ConflictException, GoneException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Readable } from "node:stream";
import { sql, type RawBuilder, type Transaction } from "kysely";
import { I18nService } from "nestjs-i18n";
import { basePrisma, db, forOrg, type DB, type Prisma } from "@kessel/db";
import { formatLoggedError } from "@kessel/auth";
import { InvoicePdfService } from "@kessel/invoicing";
import { ProposalsService, StorageService } from "@kessel/proposals";
import {
  ACCOUNT_ERROR_CODE,
  DELETION_EXPORT_MAX_AGE_HOURS,
  previousParisMonth,
  type MonthlyExportSettingsDto,
  type OrgExportDto,
  type OrgExportListDto,
} from "@kessel/shared";
import { InstanceConfigService } from "../instance/instance-config.service";
import { InvoicesReadService } from "../invoices/invoices-read.service";
import { MAILER, type MailerPort } from "../mail/mailer.port";
import { renderOrgExportReadyEmail } from "../mail/templates/export-templates";
import { resolveMailLocale, type MailLocale } from "../mail/templates/mail-helpers";
import { addOrgDocuments, type MissingDocument } from "./export-documents";
import { EXPORT_MANIFEST, excludedModelReasons, type IncludedExportModel } from "./export-manifest";
import { ExportRunner } from "./export-runner";
import {
  EXPORT_STALE_AFTER_MS,
  GENERATION_TIMEOUT_MS,
  MAIL_TIMEOUT_MS,
  UPLOAD_SETTLE_GRACE_MS,
  staleAfterMs,
  type ExportTiming,
} from "./export-timing";
import { addJsonArrayEntry, addJsonValueEntry, createZipStream, endZip, failZip, type ZipStream } from "./export-zip";

const BATCH_SIZE = 500;
// Lots plus petits pour les tables à colonnes JSON : une ligne peut peser plusieurs Mo.
const JSON_BATCH_SIZE = 100;
const JSON_DATA_TYPES = new Set(["json", "jsonb"]);
export { EXPORT_STALE_AFTER_MS, GENERATION_TIMEOUT_MS, staleAfterMs, type ExportTiming };
export const HISTORY_LIMIT = 12;
const MONTHLY_PERIOD_COUNT = 12;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const GENERATION_FAILED = "GENERATION_FAILED";
const TIMED_OUT = "TIMED_OUT";
// Code unique de toute clôture pour péremption (liste, demande, récupération) : une ligne passé le seuil et absente de
// la file est un orphelin, quel que soit le chemin qui la ferme. TIMED_OUT reste réservé au délai réel de génération.
export const STALE_EXPORT_ERROR_CODE = "INTERRUPTED";
const READY_PAGE = "/settings/data";
// Bornes de la transaction de lecture. statement_timeout vise une requête (un lot), donc bien en deçà du délai
// global ; idle_in_transaction_session_timeout couvre l'attente du vidage du flux entre deux lots et dépasse le
// délai global, pour que ce soit lui qui ferme l'export (TIMED_OUT) et non la base, qui ne reste qu'un filet.
export const EXPORT_STATEMENT_TIMEOUT_MS = 2 * 60_000;
export const EXPORT_IDLE_TRANSACTION_TIMEOUT_MS = GENERATION_TIMEOUT_MS + 60_000;

/**
 * Export RGPD « prêt pour la suppression » (D-16) : DONE, non expiré, téléchargé en entier, créé depuis moins de
 * DELETION_EXPORT_MAX_AGE_HOURS. Seule définition : la liste (`deletionExportReady`) et la suppression l'appellent.
 */
export function deletionExportReady(
  rgpd: readonly Pick<OrgExportRow, "status" | "expiresAt" | "downloadedAt" | "createdAt">[],
  now: Date,
): boolean {
  const cutoff = now.getTime() - DELETION_EXPORT_MAX_AGE_HOURS * MS_PER_HOUR;
  return rgpd.some(
    (row) =>
      row.status === "DONE" &&
      row.expiresAt !== null &&
      row.expiresAt.getTime() > now.getTime() &&
      row.downloadedAt !== null &&
      row.createdAt.getTime() >= cutoff,
  );
}

/** `referenceMs` = startedAt, à défaut createdAt. */
export function isStaleExport(referenceMs: number, nowMs: number, timing: ExportTiming): boolean {
  return nowMs - referenceMs >= staleAfterMs(timing);
}

/**
 * Lignes PENDING/RUNNING périmées : âge depuis startedAt, à défaut createdAt, supérieur ou égal au seuil (`lte`, comme
 * `isStaleExport`), hors un PENDING encore dans la file de ce processus (`queuedIds`) qui attend son tour. Seule
 * définition en base de la péremption : la liste et la récupération (démarrage, passage quotidien) l'appellent.
 * Exception assumée (07.1 IN-04) : le garde de suppression d'organisation (`assertNoActiveExport`) ne lit que l'âge
 * (`isStaleExport`), sans l'exemption de file : il tourne dans une transaction `pg` brute, sans accès à la file de ce
 * processus, et un PENDING resté en file au-delà du seuil entier ne bloque donc pas la suppression, qui l'emporte.
 */
export function staleExportWhere(staleBefore: Date, queuedIds: readonly string[]): Prisma.OrgExportWhereInput {
  return {
    status: { in: ["PENDING", "RUNNING"] },
    OR: [{ startedAt: { lte: staleBefore } }, { startedAt: null, createdAt: { lte: staleBefore } }],
    NOT: { status: "PENDING", id: { in: [...queuedIds] } },
  };
}

export class ExportTimeoutError extends Error {
  readonly code = TIMED_OUT;
  constructor() {
    super("export generation timed out");
    this.name = "ExportTimeoutError";
  }
}
/** Code d'échec d'une génération d'archive : TIMED_OUT pour le délai global, GENERATION_FAILED sinon. */
export function generationErrorCode(error: unknown): string {
  return error instanceof ExportTimeoutError ? TIMED_OUT : GENERATION_FAILED;
}
// Défense en profondeur : une colonne sensible ajoutée plus tard sans passer par le manifeste ne sort pas non plus.
const SENSITIVE_COLUMN_PATTERN = /hash|secret|token|password/i;
const NAIVE_TIMESTAMP = "timestamp without time zone";

interface TableColumn {
  column_name: string;
  data_type: string;
}

interface BatchRow {
  row: Record<string, unknown>;
  id: string;
  createdAt: string | null;
}

export interface OrgExportRow {
  id: string;
  kind: OrgExportDto["kind"];
  period: string | null;
  status: OrgExportDto["status"];
  delivery: OrgExportDto["delivery"];
  objectKey: string | null;
  sizeBytes: bigint | null;
  errorCode: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  expiresAt: Date | null;
  downloadedAt: Date | null;
}

export interface ExportDownload {
  stream: Readable;
  filename: string;
}

@Injectable()
export class OrgExportService {
  private readonly logger = new Logger(OrgExportService.name);
  // Modifiable pour les tests seulement : jamais écrit hors des specs.
  readonly timing: ExportTiming = {
    generationTimeoutMs: GENERATION_TIMEOUT_MS,
    uploadSettleGraceMs: UPLOAD_SETTLE_GRACE_MS,
    mailTimeoutMs: MAIL_TIMEOUT_MS,
  };

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(ExportRunner) private readonly runner: ExportRunner,
    @Inject(InstanceConfigService) private readonly instance: InstanceConfigService,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
    @Inject(InvoicePdfService) private readonly invoicePdf: InvoicePdfService,
    @Inject(ProposalsService) private readonly proposals: ProposalsService,
    @Inject(MAILER) private readonly mailer: MailerPort,
    @Inject(I18nService) private readonly i18n: I18nService,
  ) {}

  async requestRgpd(orgId: string, userId: string): Promise<OrgExportDto> {
    // Un seul export en cours par org, de façon atomique : le verrou consultatif transactionnel sérialise les
    // demandes de la même org, et la vérification et l'insertion partagent la transaction (aucune course
    // lecture-puis-insertion ; l'index unique d'OrgExport ne protège pas l'export RGPD car period y est NULL).
    // Transaction interactive : basePrisma, avec orgId posé explicitement à chaque requête.
    const created = await basePrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`org-export:${orgId}`}))`;
      const active = await tx.orgExport.findMany({
        where: { orgId, kind: "RGPD", status: { in: ["PENDING", "RUNNING"] } },
        select: { id: true, status: true, createdAt: true, startedAt: true },
      });
      // Péremption : un export actif depuis plus que `staleAfterMs` (processus mort, base indisponible au moment
      // de l'échec) ne bloque plus. Le seuil couvre génération, grâce de l'envoi et email : une génération qui
      // expire à l'échéance a encore jusqu'à la fin de ces délais pour se défaire (flux détruit, objet retiré), et
      // une nouvelle demande ne doit pas démarrer pendant ce temps. Référence : startedAt, à défaut createdAt
      // (PENDING). Un PENDING encore en file dans ce processus attend son tour (le plafond du runner le fait
      // partir ou le sortir de la file) : il n'est ni clos ni remplacé, la demande répond 409 comme la liste le
      // montre en préparation (04 WR-01).
      const now = Date.now();
      const queued = new Set(this.runner.inFlightIds());
      const isStale = (row: { id: string; status: string; createdAt: Date; startedAt: Date | null }): boolean =>
        !(row.status === "PENDING" && queued.has(row.id)) &&
        isStaleExport((row.startedAt ?? row.createdAt).getTime(), now, this.timing);
      if (active.some((row) => !isStale(row))) {
        throw new ConflictException({
          code: ACCOUNT_ERROR_CODE.EXPORT_IN_PROGRESS,
          message: "Un export est déjà en cours.",
          i18nKey: "api.exports.in_progress",
        });
      }
      if (active.length > 0) {
        await tx.orgExport.updateMany({
          where: { orgId, id: { in: active.map((row) => row.id) }, status: { in: ["PENDING", "RUNNING"] } },
          data: { status: "FAILED", errorCode: STALE_EXPORT_ERROR_CODE, finishedAt: new Date(now) },
        });
      }
      return tx.orgExport.create({ data: { orgId, kind: "RGPD", requestedBy: userId, status: "PENDING" } });
    });
    // File d'attente seulement après la validation de la transaction.
    this.runner.enqueue({ id: created.id, run: () => this.generate(orgId, created.id) });
    return toDto(created as OrgExportRow, new Date());
  }

  async list(orgId: string, now: Date = new Date()): Promise<OrgExportListDto> {
    // Nettoyage opportuniste : son échec ne casse pas la page (le même rattrapage existe au démarrage et chaque nuit).
    // Journal : nom et code, jamais le message (04 WR-02).
    try {
      await this.closeStale(orgId, now);
    } catch (error: unknown) {
      this.logger.error(`Org ${orgId} : clôture des exports périmés en échec (${formatLoggedError(error)})`);
    }
    const [rgpd, invoices, monthly] = await Promise.all([
      this.history(orgId, "RGPD"),
      this.history(orgId, "INVOICES"),
      this.monthlySettings(orgId, now),
    ]);
    return {
      rgpd: rgpd.map((row) => toDto(row, now)),
      invoices: invoices.map((row) => toDto(row, now)),
      deletionExportReady: deletionExportReady(rgpd, now),
      monthly,
    };
  }

  /**
   * Clôt FAILED INTERRUPTED les exports PENDING/RUNNING périmés de l'org (RGPD et mensuels) avant de les lister : la
   * liste dit la même chose que les gardes (`requestRgpd`, suppression d'org), et l'interface n'a aucune règle de
   * péremption propre. Même exception que la récupération au démarrage : un PENDING encore dans la file de ce
   * processus attend son tour, il n'est pas orphelin. Conditionnelle sur le statut : une ligne qui vient de finir
   * n'est pas rouverte. Référence : startedAt, à défaut createdAt (comme `isStaleExport`).
   */
  private async closeStale(orgId: string, now: Date): Promise<void> {
    const staleBefore = new Date(now.getTime() - staleAfterMs(this.timing));
    await forOrg(orgId).orgExport.updateMany({
      where: staleExportWhere(staleBefore, this.runner.inFlightIds()),
      data: { status: "FAILED", errorCode: STALE_EXPORT_ERROR_CODE, finishedAt: now },
    });
  }

  /** Règle D-16 de la suppression d'org : la même que `deletionExportReady` de la liste (une seule définition). */
  async isDeletionExportReady(orgId: string, now: Date = new Date()): Promise<boolean> {
    return deletionExportReady(await this.history(orgId, "RGPD"), now);
  }

  async openDownload(orgId: string, exportId: string, now: Date = new Date()): Promise<ExportDownload> {
    const row = await forOrg(orgId).orgExport.findFirst({ where: { id: exportId } });
    if (!row) throw notFound();
    // L'expiration d'abord : une archive expirée déjà nettoyée n'a plus de clé d'objet, elle doit répondre 410
    // (expirée), pas 409 (pas encore prête).
    if (row.status === "DONE" && row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime()) {
      throw new GoneException({
        code: ACCOUNT_ERROR_CODE.EXPORT_EXPIRED,
        message: "L'export a expiré : demandez-en un nouveau.",
        i18nKey: "api.exports.expired",
      });
    }
    if (row.status !== "DONE" || !row.objectKey) {
      throw new ConflictException({
        code: ACCOUNT_ERROR_CODE.EXPORT_NOT_READY,
        message: "L'export n'est pas encore prêt.",
        i18nKey: "api.exports.not_ready",
      });
    }
    let stream: Readable;
    try {
      stream = await this.storage.getExportStream(row.objectKey);
    } catch {
      throw notFound();
    }
    return { stream, filename: `kessel-export-${row.createdAt.toISOString().slice(0, 10)}.zip` };
  }

  // D-16 : « export téléchargé » = transfert terminé. Appelé par le contrôleur à l'événement `finish` de la
  // réponse HTTP, jamais à l'ouverture ni à la fin de lecture de la source. L'échec de l'écriture ne casse pas un
  // transfert réussi : journalisé (nom et code), l'owner peut retélécharger.
  async markDownloaded(orgId: string, exportId: string): Promise<void> {
    try {
      await forOrg(orgId).orgExport.update({ where: { id: exportId }, data: { downloadedAt: new Date() } });
    } catch (error: unknown) {
      this.logger.error(`Export ${exportId} : écriture de downloadedAt en échec (${formatLoggedError(error)})`);
    }
  }

  /**
   * Écrit dans `zip` les fichiers de données de l'org : members.json, un JSON par modèle inclus du manifeste.
   * Lecture dans une transaction en lecture répétable : tous les fichiers viennent du même instantané.
   * Réutilisé par les exports des plans 16 et 18.
   */
  async buildDataEntries(orgId: string, zip: ZipStream): Promise<string[]> {
    const files: string[] = [];
    await db
      .transaction()
      .setIsolationLevel("repeatable read")
      .execute(async (trx) => {
        await limitExportTransaction(trx);
        await addJsonArrayEntry(zip, "members.json", singleBatch(await readMembers(trx, orgId)));
        files.push("members.json");
        for (const [model, entry] of Object.entries(EXPORT_MANIFEST)) {
          if (!entry.include) continue;
          const table = entry.scope.kind === "self" ? "organization" : model;
          await addJsonArrayEntry(zip, `${entry.file}.json`, readModelBatches(trx, orgId, entry, table));
          files.push(`${entry.file}.json`);
        }
      });
    return files;
  }

  private history(orgId: string, kind: OrgExportRow["kind"]): Promise<OrgExportRow[]> {
    return forOrg(orgId).orgExport.findMany({
      where: { kind },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: HISTORY_LIMIT,
    }) as Promise<OrgExportRow[]>;
  }

  async monthlySettings(orgId: string, now: Date): Promise<MonthlyExportSettingsDto> {
    const org = await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: { invoiceExportEnabled: true },
    });
    return {
      enabled: org?.invoiceExportEnabled ?? false,
      available: this.instance.get().smtpConfigured,
      recipient: await this.firstOwnerEmail(orgId),
      periods: precedingMonths(previousParisMonth(now), MONTHLY_PERIOD_COUNT),
    };
  }

  /** Langue des emails de l'organisation (defaultLocale, I18N-01) ; français si l'org est introuvable. */
  async orgMailLocale(orgId: string): Promise<MailLocale> {
    const org = await forOrg(orgId).organization.findUnique({ where: { id: orgId }, select: { defaultLocale: true } });
    return resolveMailLocale(org?.defaultLocale);
  }

  /** Email du premier owner de l'org par date d'adhésion : destinataire de l'export mensuel (D-20). Null si aucun. */
  async firstOwnerEmail(orgId: string): Promise<string | null> {
    const { rows } = await sql<{ email: string }>`
      SELECT u."email" AS "email"
      FROM "member" m JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ${orgId} AND m."role" = 'owner'
      ORDER BY m."createdAt", m."id"
      LIMIT 1`.execute(db);
    return rows[0]?.email ?? null;
  }

  private async generate(orgId: string, exportId: string): Promise<void> {
    const key = this.storage.exportObjectKey(orgId, exportId);
    let completion: { expiresAt: Date } | null = null;
    try {
      // Transitions conditionnelles : un export déjà clos par la péremption (FAILED INTERRUPTED) n'est ni relancé
      // ni repassé DONE par une tâche restée en file.
      const started = await forOrg(orgId).orgExport.updateMany({
        where: { id: exportId, status: "PENDING" },
        data: { status: "RUNNING", startedAt: new Date() },
      });
      if (started.count === 0) return;
      await this.writeArchive(key, (zip, upload) => this.fillArchive(orgId, zip, upload));
      const sizeBytes = await this.storage.statObjectSize(key);
      const finishedAt = new Date();
      const expiresAt = new Date(finishedAt.getTime() + this.instance.get().exportTtlDays * MS_PER_DAY);
      const done = await forOrg(orgId).orgExport.updateMany({
        where: { id: exportId, status: "RUNNING" },
        data: { status: "DONE", objectKey: key, sizeBytes: BigInt(sizeBytes), finishedAt, expiresAt },
      });
      if (done.count === 0) await this.removePartialObject(exportId, key);
      else completion = { expiresAt };
    } catch (error: unknown) {
      // Objet partiel retiré (échec journalisé), puis l'export passe FAILED.
      await this.removePartialObject(exportId, key);
      await this.markFailed(orgId, exportId, generationErrorCode(error));
      throw error;
    }
    // Hors du try : l'export est DONE, rien de ce qui suit ne doit retirer l'archive ni changer le statut.
    if (completion) await this.notifyReady(orgId, exportId, completion.expiresAt);
  }

  // Email « export prêt » au demandeur, avec SMTP seulement (lu par la configuration d'instance : le MAILER du
  // harnais se dit toujours configuré). Ne lève jamais et reste borné : un échec ou un SMTP muet n'affecte ni le
  // statut DONE ni la file. Le lien mène à la page authentifiée, jamais à l'archive. Journal : nom et code.
  private async notifyReady(orgId: string, exportId: string, expiresAt: Date): Promise<void> {
    if (!this.instance.get().smtpConfigured) return;
    const deadline = rejectAfter(this.timing.mailTimeoutMs);
    try {
      const origin = (process.env.APP_ORIGIN || process.env.BETTER_AUTH_URL || "").replace(/\/+$/, "");
      if (!origin) {
        this.logger.warn(`Export ${exportId} : origine publique absente, email de fin non envoyé`);
        return;
      }
      const recipient = await this.requesterEmail(exportId);
      if (!recipient) return;
      const mail = renderOrgExportReadyEmail(
        { expiresAt, url: `${origin}${READY_PAGE}` },
        await this.orgMailLocale(orgId),
      );
      const sending = this.mailer.send({
        to: recipient,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        meta: { kind: "org-export-ready", resourceId: exportId },
      });
      sending.catch(() => undefined);
      await Promise.race([sending, deadline.promise]);
    } catch (error: unknown) {
      this.logger.error(`Export ${exportId} : email de fin non envoyé (${formatLoggedError(error)})`);
    } finally {
      deadline.clear();
    }
  }

  // Adresse du demandeur (table `user` de Better Auth, hors schéma Prisma : SQL paramétré). Null si l'export n'a
  // pas de demandeur ou que le compte n'existe plus.
  private async requesterEmail(exportId: string): Promise<string | null> {
    const { rows } = await sql<{ email: string }>`
      SELECT u."email" AS "email"
      FROM "OrgExport" e JOIN "user" u ON u."id" = e."requestedBy"
      WHERE e."id" = ${exportId}`.execute(db);
    return rows[0]?.email ?? null;
  }

  // Ne lève jamais (l'échec d'origine reste la cause remontée). Journal : nom et code, jamais la clé d'objet.
  async removePartialObject(exportId: string, key: string): Promise<void> {
    try {
      await this.storage.removeObjectKeys("signed", [key]);
    } catch (error: unknown) {
      this.logger.error(`Export ${exportId} : retrait de l'objet partiel en échec (${formatLoggedError(error)})`);
    }
  }

  // Ne lève jamais : l'erreur d'origine de la génération reste celle que remonte l'appelant. Si la base est
  // indisponible, l'export reste RUNNING et la péremption (requestRgpd) le libère. Journal : nom et code seulement,
  // jamais le message (valeur de colonne, clé d'objet).
  async markFailed(orgId: string, exportId: string, errorCode: string): Promise<void> {
    try {
      await forOrg(orgId).orgExport.updateMany({
        where: { id: exportId, status: { in: ["PENDING", "RUNNING"] } },
        data: { status: "FAILED", errorCode, finishedAt: new Date() },
      });
    } catch (error: unknown) {
      this.logger.error(`Export ${exportId} : passage FAILED en échec (${formatLoggedError(error)})`);
    }
  }

  // Partagé avec l'export mensuel des factures (plan 04-18) : `fill` écrit les entrées, ferme le ZIP (endZip) puis
  // attend `upload`. Le flux part vers le stockage dès le premier octet : l'envoi est lancé avant la génération et attendu après.
  // Toute sortie d'échec (génération, envoi, délai global) détruit le flux ZIP avec une erreur : le consommateur
  // ne voit jamais de fin propre, donc aucun ZIP tronqué n'est enregistré comme une archive complète, et la
  // génération en attente de vidage s'arrête. L'attente du règlement de l'envoi est bornée (un envoi bloqué ne
  // gèle pas la file) ; l'objet partiel est ensuite retiré par l'appelant.
  async writeArchive(
    key: string,
    fill: (zip: ZipStream, upload: Promise<void>) => Promise<void>,
  ): Promise<void> {
    const zip = createZipStream();
    const upload = this.storage.putExportObject(key, zip.output).catch((error: unknown) => {
      zip.output.destroy(error instanceof Error ? error : new Error(GENERATION_FAILED));
      throw error;
    });
    upload.catch(() => undefined);
    const work = fill(zip, upload);
    work.catch(() => undefined);
    const deadline = rejectAfter(this.timing.generationTimeoutMs);
    try {
      await Promise.race([work, deadline.promise]);
    } catch (error: unknown) {
      failZip(zip, error instanceof Error ? error : new Error(GENERATION_FAILED));
      await waitAtMost(upload, this.timing.uploadSettleGraceMs);
      throw error;
    } finally {
      deadline.clear();
    }
  }

  private async fillArchive(orgId: string, zip: ZipStream, upload: Promise<void>): Promise<void> {
    const dataFiles = await this.buildDataEntries(orgId, zip);
    // Documents après les données, hors de la transaction de lecture : un rendu PDF ne garde pas de snapshot ouvert.
    const documents = await addOrgDocuments(zip, orgId, {
      storage: this.storage,
      invoicesRead: this.invoicesRead,
      invoicePdf: this.invoicePdf,
      proposals: this.proposals,
    });
    const files = [...dataFiles, ...documents.files];
    // Raisons d'exclusion du manifeste dans la langue de l'organisation, défaut de l'archive asynchrone (A-B26).
    const lang = await this.orgMailLocale(orgId);
    const excludedModels = excludedModelReasons((key) => String(this.i18n.translate(key, { lang })));
    await addJsonValueEntry(zip, "manifest.json", buildManifest(orgId, files, excludedModels, documents.missing, new Date()));
    endZip(zip);
    await upload;
  }
}

// Rejette avec ExportTimeoutError après `ms` ; le minuteur n'empêche pas l'arrêt du processus et s'annule.
export function rejectAfter(ms: number): { promise: Promise<never>; clear: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ExportTimeoutError()), ms);
    timer.unref();
  });
  promise.catch(() => undefined);
  return { promise, clear: () => clearTimeout(timer) };
}

async function waitAtMost(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref();
  });
  try {
    await Promise.race([promise.then(() => undefined, () => undefined), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** `SET LOCAL` : valable pour la transaction seulement. Les valeurs sont des constantes numériques nommées. */
export async function limitExportTransaction(trx: Transaction<DB>): Promise<void> {
  await sql`SET LOCAL statement_timeout = ${sql.lit(EXPORT_STATEMENT_TIMEOUT_MS)}`.execute(trx);
  await sql`SET LOCAL idle_in_transaction_session_timeout = ${sql.lit(EXPORT_IDLE_TRANSACTION_TIMEOUT_MS)}`.execute(trx);
}

function notFound(): NotFoundException {
  return new NotFoundException({
    code: ACCOUNT_ERROR_CODE.EXPORT_NOT_FOUND,
    message: "Export introuvable dans l'organisation.",
    i18nKey: "api.exports.not_found",
  });
}

export function toDto(row: OrgExportRow, now: Date): OrgExportDto {
  const iso = (date: Date | null): string | null => (date ? date.toISOString() : null);
  return {
    id: row.id,
    kind: row.kind,
    period: row.period,
    status: row.status,
    delivery: row.delivery,
    sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
    createdAt: row.createdAt.toISOString(),
    finishedAt: iso(row.finishedAt),
    expiresAt: iso(row.expiresAt),
    expired: row.status === "DONE" && row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime(),
    downloadedAt: iso(row.downloadedAt),
    errorCode: row.errorCode,
  };
}

/** Les `count` mois finissant à `latest` (AAAA-MM) inclus, du plus récent au plus ancien. */
export function precedingMonths(latest: string, count: number): string[] {
  const [year, month] = latest.split("-").map(Number);
  return Array.from({ length: count }, (_, offset) => {
    const index = year * 12 + (month - 1) - offset;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
  });
}

function buildManifest(
  orgId: string,
  files: string[],
  excludedModels: { model: string; reason: string }[],
  missing: MissingDocument[],
  generatedAt: Date,
) {
  return { generatedAt: generatedAt.toISOString(), orgId, files: [...files, "manifest.json"], excludedModels, missing };
}

async function* singleBatch<T>(rows: T[]): AsyncGenerator<T[]> {
  yield rows;
}

// Colonnes explicites sur les tables Better Auth, jamais de SELECT * (hash de mot de passe, jetons voisins).
async function readMembers(trx: Transaction<DB>, orgId: string): Promise<unknown[]> {
  const { rows } = await sql<{ row: unknown }>`
    SELECT to_jsonb(r) AS "row" FROM (
      SELECT u."name" AS "name", u."email" AS "email", m."role" AS "role", m."createdAt" AS "joinedAt"
      FROM "member" m JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ${orgId}
      ORDER BY m."createdAt", m."id"
    ) r`.execute(trx);
  return rows.map((item) => item.row);
}

// Lecture par lots de 500 en pagination par clé (createdAt puis id, ou id seul) : ordre stable d'un export
// à l'autre. Les identifiants SQL viennent uniquement du manifeste statique, jamais d'une entrée client.
async function* readModelBatches(
  trx: Transaction<DB>,
  orgId: string,
  entry: IncludedExportModel,
  table: string,
): AsyncGenerator<unknown[]> {
  const { rows: columns } = await sql<TableColumn>`
    SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table}`.execute(trx);
  const names = columns.map((column) => column.column_name);
  const omitted = [...new Set([...entry.omit, ...names.filter((name) => SENSITIVE_COLUMN_PATTERN.test(name))])];
  const naiveTimestamps = columns.filter((column) => column.data_type === NAIVE_TIMESTAMP).map((c) => c.column_name);
  const hasCreatedAt = names.includes("createdAt");
  const batchSize = columns.some((column) => JSON_DATA_TYPES.has(column.data_type)) ? JSON_BATCH_SIZE : BATCH_SIZE;

  const scope =
    entry.scope.kind === "parent"
      ? sql`JOIN ${sql.id(entry.scope.parentTable)} p ON p."id" = t.${sql.id(entry.scope.fk)} WHERE p."orgId" = ${orgId}`
      : entry.scope.kind === "self"
        ? sql`WHERE t."id" = ${orgId}`
        : sql`WHERE t."orgId" = ${orgId}`;
  const order = hasCreatedAt ? sql`t."createdAt", t."id"` : sql`t."id"`;
  const createdAtText = hasCreatedAt ? sql`t."createdAt"::text` : sql`NULL`;

  let after: { id: string; createdAt: string | null } | null = null;
  for (;;) {
    const cursor: RawBuilder<unknown> = after
      ? hasCreatedAt
        ? sql`AND (t."createdAt", t."id") > (${after.createdAt}::timestamp, ${after.id})`
        : sql`AND t."id" > ${after.id}`
      : sql``;
    const { rows }: { rows: BatchRow[] } = await sql<BatchRow>`
      SELECT to_jsonb(t) - ${omitted}::text[] AS "row", t."id" AS "id", ${createdAtText} AS "createdAt"
      FROM ${sql.id(table)} t ${scope} ${cursor}
      ORDER BY ${order} LIMIT ${batchSize}`.execute(trx);
    if (rows.length === 0) return;
    yield rows.map((item) => withUtcTimestamps(item.row, naiveTimestamps));
    if (rows.length < batchSize) return;
    const last = rows[rows.length - 1];
    after = { id: last.id, createdAt: last.createdAt };
  }
}

// Prisma écrit les dates en UTC dans des colonnes `timestamp` sans fuseau : to_jsonb les rend sans « Z ».
function withUtcTimestamps(row: Record<string, unknown>, columns: string[]): Record<string, unknown> {
  const copy = { ...row };
  for (const column of columns) {
    const value = copy[column];
    if (typeof value === "string") copy[column] = `${value}Z`;
  }
  return copy;
}
