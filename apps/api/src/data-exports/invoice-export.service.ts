import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Inject, Injectable, Logger } from "@nestjs/common";
import { formatLoggedError } from "@kessel/auth";
import { basePrisma, forOrg } from "@kessel/db";
import { InvoicePdfService } from "@kessel/invoicing";
import { ProposalsService, StorageService } from "@kessel/proposals";
import {
  ACCOUNT_ERROR_CODE,
  parisMonthRange,
  previousParisMonth,
  type MonthlyExportSettingsDto,
  type OrgExportDto,
} from "@kessel/shared";
import { InstanceConfigService } from "../instance/instance-config.service";
import { InvoicesReadService } from "../invoices/invoices-read.service";
import { MAX_ATTACHMENT_BYTES } from "../invoices/invoice-email.service";
import { MAILER, type MailMessage, type MailerPort } from "../mail/mailer.port";
import {
  formatPeriodLabel,
  renderInvoicesMonthlyAttachmentEmail,
  renderInvoicesMonthlyLinkEmail,
} from "../mail/templates/invoice-export-templates";
import type { RenderedMail } from "../mail/templates/templates";
import { addOrgDocuments, readCapped } from "./export-documents";
import { ExportRunner } from "./export-runner";
import { addJsonValueEntry, endZip, type ZipStream } from "./export-zip";
import {
  generationErrorCode,
  OrgExportService,
  precedingMonths,
  rejectAfter,
  staleAfterMs,
  toDto,
  type OrgExportRow,
} from "./org-export.service";

const MS_PER_DAY = 86_400_000;
const PERIOD_FORMAT = /^\d{4}-(0[1-9]|1[0-2])$/;
// Un mois passé se relance parmi les 12 derniers mois complets (même liste que `monthly.periods`).
const RERUN_WINDOW_MONTHS = 12;
const MAIL_FAILED = "MAIL_FAILED";
const NO_RECIPIENT = "NO_RECIPIENT";
const SETTINGS_PAGE = "/settings/data";
const ZIP_CONTENT_TYPE = "application/zip";

// Échec de la livraison (lecture de l'archive, envoi, délai) ou de l'adressage : le code est celui qui se retrouve
// dans OrgExport.errorCode et dans le journal du runner. Jamais de message d'origine (adresse, clé d'objet).
class InvoiceExportError extends Error {
  constructor(readonly code: typeof MAIL_FAILED | typeof NO_RECIPIENT) {
    super(`invoice export ${code}`);
    this.name = "InvoiceExportError";
  }
}

function failureCode(error: unknown): string {
  return error instanceof InvoiceExportError ? error.code : generationErrorCode(error);
}

// Export mensuel des factures (RGPD-04, D-20, D-21) : archive des factures, avoirs et Factur-X émis dans le mois
// civil de Paris, envoyée par email à l'owner (jointe, ou lien vers /settings/data au-delà du seuil).
// Mêmes règles que l'export RGPD (délai global, flux détruit en échec, objet partiel retiré, transitions
// conditionnelles) : la génération passe par `OrgExportService.writeArchive`. Une seule génération à la fois : les
// exécutions passent par ExportRunner. Ordre : archive, taille, email, puis PENDING->RUNNING->DONE ; aucun email
// (ni pièce jointe, ni lien) si la génération échoue ou dépasse le délai, et un envoi en échec ne laisse pas DONE.
@Injectable()
export class InvoiceExportService {
  private readonly logger = new Logger(InvoiceExportService.name);
  // Modifiable pour les tests seulement (frontière de 10 Mo sans fabriquer 10 Mo) : jamais écrit hors des specs.
  readonly limits = { maxAttachmentBytes: MAX_ATTACHMENT_BYTES };

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(OrgExportService) private readonly exports: OrgExportService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(ExportRunner) private readonly runner: ExportRunner,
    @Inject(InstanceConfigService) private readonly instance: InstanceConfigService,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
    @Inject(InvoicePdfService) private readonly invoicePdf: InvoicePdfService,
    @Inject(ProposalsService) private readonly proposals: ProposalsService,
    @Inject(MAILER) private readonly mailer: MailerPort,
  ) {}

  /** Activation (409 SMTP_NOT_CONFIGURED sans SMTP) ou désactivation (toujours acceptée), D-20. */
  async setEnabled(orgId: string, enabled: boolean): Promise<MonthlyExportSettingsDto> {
    if (enabled && !this.isSmtpConfigured()) throw smtpNotConfigured();
    await forOrg(orgId).organization.update({ where: { id: orgId }, data: { invoiceExportEnabled: enabled } });
    return this.exports.monthlySettings(orgId, new Date());
  }

  /**
   * Passage planifié : pour chaque org active, l'export du mois précédent (Paris), une seule fois par période
   * (unicité en base). Retourne le nombre d'exports créés puis exécutés ; sans SMTP, 0.
   */
  async processDue(now: Date): Promise<number> {
    if (!this.isSmtpConfigured()) return 0;
    const period = previousParisMonth(now);
    const orgs = await basePrisma.organization.findMany({
      where: { invoiceExportEnabled: true },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const created: string[] = [];
    for (const org of orgs) {
      const id = await this.insertPending(org.id, period);
      if (id) created.push(id);
    }
    // Toutes les lignes entrent dans la file d'un coup (elle est en série) : une ligne qui attend son tour y est
    // visible, donc ni récupérée ni jugée périmée tant que les précédentes tournent.
    await Promise.all(created.map((id) => this.runQueued(id)));
    return created.length;
  }

  /** Relance manuelle d'un mois passé : la ligne de la période est réécrite (409 si une génération est en cours). */
  async rerun(orgId: string, period: string, now: Date = new Date()): Promise<OrgExportDto> {
    if (!this.isSmtpConfigured()) throw smtpNotConfigured();
    if (!isRerunnablePeriod(period, now)) {
      throw new BadRequestException({
        code: ACCOUNT_ERROR_CODE.PERIOD_INVALID,
        message: "Cette période ne peut pas être relancée.",
        i18nKey: "api.exports.period_not_rerunnable",
      });
    }
    const id = await this.claimRerun(orgId, period);
    this.runner.enqueue({ id, run: () => this.run(id) });
    const row = await basePrisma.orgExport.findUniqueOrThrow({ where: { id } });
    return toDto(row as OrgExportRow, new Date());
  }

  /** Génère et envoie l'export `exportId` (ligne INVOICES PENDING). Lève après avoir passé la ligne FAILED. */
  async run(exportId: string): Promise<void> {
    const row = await basePrisma.orgExport.findUnique({
      where: { id: exportId },
      select: { orgId: true, kind: true, period: true },
    });
    if (!row || row.kind !== "INVOICES" || !row.period) return;
    const { orgId, period } = row;
    const key = this.storage.exportObjectKey(orgId, exportId);
    // Transition conditionnelle : un export déjà clos (relance concurrente, récupération) n'est pas rejoué.
    const started = await forOrg(orgId).orgExport.updateMany({
      where: { id: exportId, status: "PENDING" },
      data: { status: "RUNNING", startedAt: new Date() },
    });
    if (started.count === 0) return;
    try {
      await this.exports.writeArchive(key, (zip, upload) => this.fillArchive(orgId, period, zip, upload));
      const sizeBytes = await this.storage.statObjectSize(key);
      const delivery = sizeBytes <= this.limits.maxAttachmentBytes ? "ATTACHMENT" : "LINK";
      const expiresAt = new Date(Date.now() + this.instance.get().exportTtlDays * MS_PER_DAY);
      await this.deliver({ orgId, exportId, period, key, delivery, expiresAt });
      const done = await forOrg(orgId).orgExport.updateMany({
        where: { id: exportId, status: "RUNNING" },
        data: { status: "DONE", delivery, objectKey: key, sizeBytes: BigInt(sizeBytes), finishedAt: new Date(), expiresAt },
      });
      if (done.count === 0) await this.exports.removePartialObject(exportId, key);
    } catch (error: unknown) {
      await this.exports.removePartialObject(exportId, key);
      await this.exports.markFailed(orgId, exportId, failureCode(error));
      throw error;
    }
  }

  private isSmtpConfigured(): boolean {
    // Lu par la configuration d'instance : le MAILER du harnais se dit toujours configuré.
    return this.instance.get().smtpConfigured;
  }

  // ON CONFLICT DO NOTHING : l'unicité (orgId, kind, period) fait de la ligne insérée le seul ticket d'envoi de
  // la période, même avec deux passages simultanés. `id` est généré ici (le défaut uuid() de Prisma est côté client).
  // Org supprimée entre la lecture de la liste des orgs et l'insertion (suppression de compte en cours : la clé
  // étrangère échoue après son COMMIT) : rien à envoyer, ni échec du passage des autres orgs. Toute autre erreur
  // remonte ; l'org est relue pour les distinguer, sans lire le code d'erreur du pilote.
  private async insertPending(orgId: string, period: string): Promise<string | null> {
    try {
      const rows = await basePrisma.$queryRaw<{ id: string }[]>`
        INSERT INTO "OrgExport" ("id", "orgId", "kind", "period", "status")
        VALUES (${randomUUID()}, ${orgId}, 'INVOICES'::"OrgExportKind", ${period}, 'PENDING'::"OrgExportStatus")
        ON CONFLICT ("orgId", "kind", "period") DO NOTHING
        RETURNING "id"`;
      return rows[0]?.id ?? null;
    } catch (error: unknown) {
      const stillExists = await basePrisma.organization.findUnique({ where: { id: orgId }, select: { id: true } });
      if (stillExists) throw error;
      return null;
    }
  }

  // Atomique sans verrou : la mise à jour conditionnelle ne prend que les lignes terminées ou mortes ; sinon
  // l'insertion bute sur l'unicité si une génération est vivante (409). `createdAt` est remis à maintenant : la
  // péremption d'une ligne PENDING se mesure depuis sa dernière réécriture.
  private async claimRerun(orgId: string, period: string): Promise<string> {
    const staleBefore = new Date(Date.now() - staleAfterMs(this.exports.timing));
    const claimed = await basePrisma.orgExport.updateMany({
      where: {
        orgId,
        kind: "INVOICES",
        period,
        OR: [
          { status: { in: ["DONE", "FAILED"] } },
          // Un PENDING encore dans la file de ce processus attend son tour : jamais périmé (W10-41).
          { status: "PENDING", createdAt: { lt: staleBefore }, id: { notIn: this.runner.inFlightIds() } },
          { status: "RUNNING", startedAt: { lt: staleBefore } },
        ],
      },
      data: {
        status: "PENDING",
        delivery: null,
        objectKey: null,
        sizeBytes: null,
        errorCode: null,
        createdAt: new Date(),
        startedAt: null,
        finishedAt: null,
        expiresAt: null,
        downloadedAt: null,
      },
    });
    const existing =
      claimed.count > 0
        ? await basePrisma.orgExport.findUnique({
            where: { orgId_kind_period: { orgId, kind: "INVOICES", period } },
            select: { id: true },
          })
        : null;
    const id = existing?.id ?? (await this.insertPending(orgId, period));
    if (!id) {
      throw new ConflictException({
        code: ACCOUNT_ERROR_CODE.EXPORT_IN_PROGRESS,
        message: "Un export de cette période est déjà en cours.",
        i18nKey: "api.exports.period_in_progress",
      });
    }
    return id;
  }

  // File commune avec les exports RGPD (une génération à la fois) ; le runner avale les erreurs. L'appelant attend
  // la fin de l'exécution par le runner (plafond compris, pas la fin de la tâche) et lit l'état en base.
  private runQueued(id: string): Promise<void> {
    return this.runner.enqueue({ id, run: () => this.run(id) });
  }

  private async fillArchive(orgId: string, period: string, zip: ZipStream, upload: Promise<void>): Promise<void> {
    const { start, end } = parisMonthRange(period);
    const documents = await addOrgDocuments(
      zip,
      orgId,
      { storage: this.storage, invoicesRead: this.invoicesRead, invoicePdf: this.invoicePdf, proposals: this.proposals },
      { issuedFrom: start, issuedTo: end, invoicesOnly: true },
    );
    await addJsonValueEntry(zip, "manifest.json", {
      generatedAt: new Date().toISOString(),
      orgId,
      period,
      documentCount: documents.files.length,
      files: [...documents.files, "manifest.json"],
      missing: documents.missing,
    });
    endZip(zip);
    await upload;
  }

  // Envoi de l'email, borné (lecture de l'archive comprise) : un SMTP muet ne gèle pas la file. Lève
  // InvoiceExportError ; journal : nom et code, jamais l'adresse ni la clé.
  private async deliver(args: {
    orgId: string;
    exportId: string;
    period: string;
    key: string;
    delivery: "ATTACHMENT" | "LINK";
    expiresAt: Date;
  }): Promise<void> {
    const recipient = await this.exports.firstOwnerEmail(args.orgId);
    if (!recipient) throw new InvoiceExportError(NO_RECIPIENT);
    const deadline = rejectAfter(this.exports.timing.mailTimeoutMs);
    try {
      const sending = this.send(recipient, args);
      sending.catch(() => undefined);
      await Promise.race([sending, deadline.promise]);
    } catch (error: unknown) {
      this.logger.error(`Export ${args.exportId} : envoi de l'export mensuel en échec (${formatLoggedError(error)})`);
      throw new InvoiceExportError(MAIL_FAILED);
    } finally {
      deadline.clear();
    }
  }

  private async send(
    recipient: string,
    args: { orgId: string; exportId: string; period: string; key: string; delivery: "ATTACHMENT" | "LINK"; expiresAt: Date },
  ): Promise<void> {
    const locale = await this.exports.orgMailLocale(args.orgId);
    const periodLabel = formatPeriodLabel(args.period, locale);
    const base = { to: recipient, meta: { kind: "invoices-monthly", resourceId: args.exportId } } as const;
    if (args.delivery === "LINK") {
      const origin = (process.env.APP_ORIGIN || process.env.BETTER_AUTH_URL || "").replace(/\/+$/, "");
      if (!origin) throw new Error("public origin missing");
      const mail = renderInvoicesMonthlyLinkEmail(
        { periodLabel, expiresAt: args.expiresAt, url: `${origin}${SETTINGS_PAGE}` },
        locale,
      );
      await this.mailer.send(withContent(base, mail));
      return;
    }
    // Lecture plafonnée au seuil de pièce jointe : la taille annoncée a décidé du mode ATTACHMENT, mais un objet
    // plus gros (remplacé, tronqué à tort) ne doit pas être chargé en entier en mémoire. Dépassement : MAIL_FAILED.
    const content = await readCapped(await this.storage.getExportStream(args.key), this.limits.maxAttachmentBytes);
    if (content === null) throw new Error("archive larger than the attachment limit");
    const mail = renderInvoicesMonthlyAttachmentEmail({ periodLabel }, locale);
    await this.mailer.send({
      ...withContent(base, mail),
      attachments: [{ filename: `kessel-factures-${args.period}.zip`, content, contentType: ZIP_CONTENT_TYPE }],
    });
  }
}

function withContent(base: Pick<MailMessage, "to" | "meta">, mail: RenderedMail): MailMessage {
  return { ...base, subject: mail.subject, text: mail.text, html: mail.html };
}

function isRerunnablePeriod(period: string, now: Date): boolean {
  return (
    typeof period === "string" &&
    PERIOD_FORMAT.test(period) &&
    precedingMonths(previousParisMonth(now), RERUN_WINDOW_MONTHS).includes(period)
  );
}

function smtpNotConfigured(): ConflictException {
  return new ConflictException({
    code: ACCOUNT_ERROR_CODE.SMTP_NOT_CONFIGURED,
    message: "L'export mensuel nécessite l'envoi d'emails, non configuré sur cette instance.",
    i18nKey: "api.exports.smtp_not_configured",
  });
}
