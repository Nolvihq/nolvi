import { Inject, Injectable, Logger } from "@nestjs/common";
import { describeError } from "@kessel/auth";
import { basePrisma, forOrg } from "@kessel/db";
import { PA_PORT, type PaCredentials, type PaEvent, type PaEventPage, type PaFetchResult, type PaPort } from "@kessel/einvoicing";
import { EInvoiceConnectionService } from "./einvoice-connection.service";
import { TransmissionEventsWriter } from "./transmission-events.writer";

// TransmissionPollService : relevé des événements de la plateforme agréée (EINV-03, D-06, D-09).
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : la liste des connexions
// ACTIVE est inter-org (lecture du cron, aucune donnée de facture) ; chaque page est ensuite écrite dans UNE transaction
// non scopée avec orgId explicite dans chaque where et chaque data. Les autres lectures passent par forOrg.
//
// La PA n'est pas une machine à états : tous ses événements sont stockés, le statut dérive de applyEvents (rédacteur
// partagé avec l'envoi, 06-05) et ne régresse jamais. Réponse de la PA non fiable : identifiants rapprochés par
// (orgId, paInvoiceId) seulement, journaux limités à describeError.

// Pages courtes : une page s'écrit dans UNE transaction (environ quatre requêtes par transmission suivie), elle doit
// rester bien en dessous du délai de la transaction. 25 x 200 garde la même capacité de rattrapage par passage.
export const MAX_POLL_PAGES = 25;
export const POLL_PAGE_SIZE = 200;
const PAGE_TX_OPTIONS = { timeout: 30_000, maxWait: 5_000 };
export const BACKFILL_AFTER_MS = 30 * 60_000;
export const BACKFILL_RECHECK_MS = 6 * 60 * 60_000;
export const BACKFILL_BATCH = 20;

// Statuts rapprochés d'un événement : les lignes d'un ancien compte sont passées FAILED CONNECTION_REPLACED (06-04)
// et ne sont plus suivies.
const POLLED_STATUSES = ["SUBMITTED", "DEPOSITED"] as const;

// Compte de la PA remplacé pendant le passage : la page en cours est annulée, le curseur n'est pas réécrit.
class AccountChangedError extends Error {}

@Injectable()
export class TransmissionPollService {
  private readonly logger = new Logger(TransmissionPollService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(PA_PORT) private readonly pa: PaPort,
    @Inject(EInvoiceConnectionService) private readonly connections: EInvoiceConnectionService,
    @Inject(TransmissionEventsWriter) private readonly events: TransmissionEventsWriter,
  ) {}

  // Relève chaque connexion ACTIVE. Une erreur d'une org est journalisée sans arrêter les autres.
  async pollAll(now: Date): Promise<number> {
    const active = await basePrisma.eInvoiceConnection.findMany({ where: { status: "ACTIVE" }, select: { orgId: true } });
    let applied = 0;
    for (const { orgId } of active) {
      try {
        applied += await this.pollOrg(orgId, now);
      } catch (error: unknown) {
        this.logError("Relevé des événements d'une org en échec", error);
      }
    }
    return applied;
  }

  // Relevé par curseur puis rattrapage par facture. Identifiants, env, SIREN et curseur viennent d'UNE lecture : jamais
  // les identifiants de l'ancien compte avec le curseur du nouveau. Retourne le nombre d'événements rattachés.
  async pollOrg(orgId: string, now: Date): Promise<number> {
    const active = await this.connections.loadActiveConnection(orgId);
    if (!active) return 0;
    const { creds, env, companySiren } = active;

    let cursor = active.lastEventId === null ? null : active.lastEventId.toString();
    let applied = 0;

    for (let pageNumber = 0; pageNumber < MAX_POLL_PAGES; pageNumber += 1) {
      const result = await this.listPage(creds, cursor);
      if (result.kind === "AUTH_FAILED") {
        await this.connections.markBlocked(orgId, "INVALID_CREDENTIALS");
        return applied;
      }
      if (result.kind === "RETRYABLE") {
        // Aucun silence : un relevé qui ne progresse plus doit laisser une trace (code machine de la PA seulement).
        this.logger.warn(`Relevé PA incomplet (${result.code})`);
        break;
      }

      const page = result.value;
      if (page.unreadableEvents) this.logger.warn(`Relevé PA : ${page.unreadableEvents} événement(s) illisible(s) ignoré(s)`);
      // Page vide ou curseur inchangé : une PA qui annonce « encore » sans données ne fait jamais boucler.
      if (page.events.length === 0 || page.lastCursor === null || page.lastCursor === cursor) break;

      try {
        applied += await this.applyPage(orgId, { env, companySiren, cursor }, page);
      } catch (error: unknown) {
        if (error instanceof AccountChangedError) return applied;
        throw error;
      }
      cursor = page.lastCursor;
      if (!page.hasMore) break;
    }

    return applied + (await this.backfillOrg(orgId, creds, now));
  }

  // Rattrapage d'un événement manqué (Pitfall 7) : une ligne SUBMITTED ou DEPOSITED sans événement depuis
  // BACKFILL_AFTER_MS est relue par identifiant PA, BACKFILL_BATCH lignes par org et par passage, chacune au plus toutes
  // les BACKFILL_RECHECK_MS. Les lignes DEPOSITED sont relues aussi : un rejet que la PA envoie après la mise à
  // disposition (06 IN-06) peut passer sous le curseur, et seule cette relecture le retrouve.
  // Marqueur : nextAttemptAt, sûr sur une ligne SUBMITTED ou DEPOSITED car la réclamation d'envoi (06-05) ne prend que
  // PENDING et SUBMITTING ; la colonne est libre ici et ne déclenche aucun envoi. Aucune colonne ni migration en plus.
  async backfillOrg(orgId: string, creds: PaCredentials, now: Date): Promise<number> {
    const threshold = new Date(now.getTime() - BACKFILL_AFTER_MS);
    const due = await forOrg(orgId).invoiceTransmission.findMany({
      where: {
        status: { in: [...POLLED_STATUSES] },
        paInvoiceId: { not: null },
        AND: [
          { OR: [{ lastEventAt: { lte: threshold } }, { lastEventAt: null, submitStartedAt: { lte: threshold } }] },
          { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        ],
      },
      orderBy: { submitStartedAt: "asc" },
      take: BACKFILL_BATCH,
      select: { id: true, paInvoiceId: true },
    });

    let applied = 0;
    for (const row of due) {
      if (row.paInvoiceId === null) continue;
      const result = await this.listInvoiceEvents(creds, row.paInvoiceId);
      if (result.kind === "AUTH_FAILED") {
        await this.connections.markBlocked(orgId, "INVALID_CREDENTIALS");
        return applied;
      }
      if (result.kind === "RETRYABLE") return applied;

      applied += await this.applyInvoiceEvents(orgId, row.id, result.value, now);
    }
    return applied;
  }

  // Marqueur de relecture puis événements, en une transaction : conditionnée à SUBMITTED ou DEPOSITED (une ligne passée
  // à un statut terminal, par exemple FAILED après un remplacement de compte, pendant la lecture ne reçoit rien).
  private async applyInvoiceEvents(orgId: string, transmissionId: string, events: PaEvent[], now: Date): Promise<number> {
    return basePrisma.$transaction(async (tx) => {
      const { count } = await tx.invoiceTransmission.updateMany({
        where: { id: transmissionId, orgId, status: { in: [...POLLED_STATUSES] } },
        data: { nextAttemptAt: new Date(now.getTime() + BACKFILL_RECHECK_MS) },
      });
      if (count !== 1) return 0;
      await this.events.applyPaEvents(tx, { orgId, transmissionId }, events);
      return events.length;
    });
  }

  // Une page : événements rattachés aux transmissions suivies de l'org, puis curseur, dans la même transaction (Pitfall 6).
  // Le curseur est écrit par comparaison-échange sur (lastEventId, env, SIREN) lus au début du passage : zéro ligne
  // touchée signifie que le compte a changé, la page entière est annulée.
  private async applyPage(
    orgId: string,
    scope: { env: string; companySiren: string; cursor: string | null },
    page: PaEventPage,
  ): Promise<number> {
    const lastCursor = page.lastCursor;
    if (lastCursor === null) return 0;

    return basePrisma.$transaction(async (tx) => {
      const byPaInvoice = groupByPaInvoice(page.events);
      const tracked = await tx.invoiceTransmission.findMany({
        where: { orgId, status: { in: [...POLLED_STATUSES] }, paInvoiceId: { in: [...byPaInvoice.keys()] } },
        // Même ordre de verrous pour deux relevés concurrents : applyPaEvents verrouille chaque ligne FOR UPDATE dans l'ordre
        // de cette boucle, un ordre différent d'une transaction à l'autre pourrait provoquer un deadlock Postgres (06 POSTFIX M5).
        orderBy: { id: "asc" },
        select: { id: true, paInvoiceId: true },
      });

      let applied = 0;
      for (const transmission of tracked) {
        const events = transmission.paInvoiceId === null ? undefined : byPaInvoice.get(transmission.paInvoiceId);
        if (!events) continue;
        await this.events.applyPaEvents(tx, { orgId, transmissionId: transmission.id }, events);
        applied += events.length;
      }

      const { count } = await tx.eInvoiceConnection.updateMany({
        where: {
          orgId,
          lastEventId: scope.cursor === null ? null : BigInt(scope.cursor),
          env: scope.env,
          companySiren: scope.companySiren,
        },
        data: { lastEventId: BigInt(lastCursor) },
      });
      if (count !== 1) throw new AccountChangedError();
      return applied;
    }, PAGE_TX_OPTIONS);
  }

  // Un adaptateur qui lève (hors résultat codé) devient RETRYABLE ; le message d'origine n'est jamais relayé.
  private async listPage(creds: PaCredentials, cursor: string | null): Promise<PaFetchResult<PaEventPage>> {
    try {
      return await this.pa.listEvents(creds, { afterCursor: cursor, limit: POLL_PAGE_SIZE });
    } catch (error: unknown) {
      this.logError("Relevé des événements de la PA en erreur", error);
      return { kind: "RETRYABLE", code: "ADAPTER_ERROR" };
    }
  }

  private async listInvoiceEvents(creds: PaCredentials, paInvoiceId: string): Promise<PaFetchResult<PaEvent[]>> {
    try {
      return await this.pa.listInvoiceEvents(creds, paInvoiceId);
    } catch (error: unknown) {
      this.logError("Lecture des événements d'une facture PA en erreur", error);
      return { kind: "RETRYABLE", code: "ADAPTER_ERROR" };
    }
  }

  // Journal : nom et code seulement, jamais d'identifiants ni de corps de réponse de la PA.
  private logError(context: string, error: unknown): void {
    const { name, code } = describeError(error);
    this.logger.error(`${context} (${code ? `${name} ${code}` : name})`);
  }
}

function groupByPaInvoice(events: PaEvent[]): Map<string, PaEvent[]> {
  const grouped = new Map<string, PaEvent[]>();
  for (const event of events) {
    const bucket = grouped.get(event.paInvoiceId);
    if (bucket) bucket.push(event);
    else grouped.set(event.paInvoiceId, [event]);
  }
  return grouped;
}
