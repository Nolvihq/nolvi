import { Injectable } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import {
  computeLegalChecklist,
  isFrenchLegalCountry,
  type EInvoiceConnectionState,
  type EInvoiceEnvironment,
  type EInvoicingReadinessDto,
  type MissingLegalField,
} from "@kessel/shared";
import { TransmissionReadService } from "./transmission-read.service";

// EInvoicingReadinessService : modèle de lecture « prêt pour le 1er septembre 2027 » (EINV-07, D-11, D-12, D-13).
// Tout est recalculé à chaque lecture depuis les colonnes existantes, par forOrg(orgId) : aucune table, aucun cache,
// aucune écriture. Le verdict `overall` est calculé ici, le web l'affiche sans le recalculer.

type ConnectionBlock = EInvoicingReadinessDto["connection"];
type InvoicesBlock = EInvoicingReadinessDto["invoices"];
type ClientsBlock = EInvoicingReadinessDto["clients"];

// Nombre d'erreurs récentes renvoyées (UI-SPEC S2).
const LATEST_ERRORS_LIMIT = 3;

// Statuts d'erreur : rejet de la PA, refus de l'acheteur, échec d'envoi.
const ERROR_STATUSES = ["REJECTED", "REFUSED", "FAILED"] as const;

// Une transmission en erreur corrigée par un avoir émis n'est plus un problème à traiter (WR-04) : l'erreur est terminale
// et l'avoir est la correction documentée (hasIssuedCreditNote, transmission-failure.ts). Elle reste dans le total.
const ISSUED_CREDIT_NOTE_WHERE = { docType: "CREDIT_NOTE", status: { not: "DRAFT" } } as const;

// Statuts qui peuvent porter un événement 212 « encaissée » : transmise à la PA, pas encore terminale côté Kessel.
const COLLECTABLE_STATUSES = ["SUBMITTED", "DEPOSITED"] as const;

// Code de cycle de vie « encaissée » de la réforme.
const COLLECTED_LIFECYCLE_CODE = "212";

function isBlank(value: string | null): boolean {
  return value === null || value.trim() === "";
}

@Injectable()
export class EInvoicingReadinessService {
  async getForOwner(orgId: string): Promise<EInvoicingReadinessDto> {
    const [missing, connection, invoices, clients] = await Promise.all([
      this.readLegalMissing(orgId),
      this.readConnection(orgId),
      this.readInvoices(orgId),
      this.readClients(orgId),
    ]);
    const legalDone = missing.length === 0;
    const hasInvoiceProblem = invoices.counts.rejected + invoices.counts.failed > 0;
    // Le verdict suit les mêmes blocs que l'affichage : un client français sans SIREN reste « à faire » (WR-04).
    const clientsDone = clients.frenchWithoutSiren === 0;

    return {
      overall: legalDone && connection.ready && !hasInvoiceProblem && clientsDone ? "ready" : "todo",
      legal: { state: legalDone ? "done" : "todo", missing },
      connection,
      invoices,
      clients,
    };
  }

  // Même sélection et même filtre vendeur que la checklist de premier lancement (onboarding/checklist.service.ts).
  private async readLegalMissing(orgId: string): Promise<MissingLegalField[]> {
    const org = await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: {
        siret: true,
        legalStreet: true,
        legalPostalCode: true,
        legalCity: true,
        legalCountry: true,
        vatRegime: true,
        vatNumber: true,
        routingAddress: true,
      },
    });
    return computeLegalChecklist(org, null).filter((field) => field.scope === "seller");
  }

  // Même mappage d'état que EInvoiceConnectionService.getForOwner. Prête = connectée en production sans test échoué :
  // le bac à sable compte comme « à faire » (UI-SPEC A-07).
  private async readConnection(orgId: string): Promise<ConnectionBlock> {
    const row = await forOrg(orgId).eInvoiceConnection.findFirst();
    const state: EInvoiceConnectionState =
      row?.status === "ACTIVE" ? "connected" : row?.status === "BLOCKED" ? "blocked" : "none";
    if (!row || state === "none") {
      return { state: "none", provider: row?.provider ?? null, env: null, lastTestAt: null, lastTestOk: null, ready: false };
    }
    const env = row.env as EInvoiceEnvironment | null;
    return {
      state,
      provider: row.provider,
      env,
      lastTestAt: row.lastTestAt?.toISOString() ?? null,
      lastTestOk: row.lastTestOk,
      ready: state === "connected" && env === "production" && row.lastTestOk !== false,
    };
  }

  private async readInvoices(orgId: string): Promise<InvoicesBlock> {
    const [{ counts, total }, latestErrors] = await Promise.all([this.countGroups(orgId), this.readLatestErrors(orgId)]);
    return { total, counts, latestErrors };
  }

  // Cinq groupes disjoints. « Encaissée » se lit sur un événement 212 conservé, jamais sur lifecycleCode (dernier
  // arrivé gagne : un 205 tardif après un 212 masquerait l'encaissement, RESEARCH Pitfall 3). NOT_APPLICABLE n'est pas compté.
  private async countGroups(orgId: string): Promise<{ counts: InvoicesBlock["counts"]; total: number }> {
    const scoped = forOrg(orgId);
    const [grouped, correctedGrouped, collected] = await Promise.all([
      scoped.invoiceTransmission.groupBy({ by: ["status"], _count: { _all: true } }),
      scoped.invoiceTransmission.groupBy({
        by: ["status"],
        where: {
          status: { in: [...ERROR_STATUSES] },
          invoice: { creditNotes: { some: { ...ISSUED_CREDIT_NOTE_WHERE } } },
        },
        _count: { _all: true },
      }),
      scoped.invoiceTransmission.count({
        where: {
          status: { in: [...COLLECTABLE_STATUSES] },
          events: { some: { kind: "PA_LIFECYCLE", lifecycleCode: COLLECTED_LIFECYCLE_CODE } },
        },
      }),
    ]);
    const byStatus = new Map<string, number>(grouped.map((row) => [row.status, row._count._all]));
    const corrected = new Map<string, number>(correctedGrouped.map((row) => [row.status, row._count._all]));
    const of = (...statuses: string[]): number => statuses.reduce((sum, status) => sum + (byStatus.get(status) ?? 0), 0);
    const correctedOf = (...statuses: string[]): number =>
      statuses.reduce((sum, status) => sum + (corrected.get(status) ?? 0), 0);

    const counts = {
      waiting: of("PENDING", "SUBMITTING"),
      tracked: of(...COLLECTABLE_STATUSES) - collected,
      collected,
      rejected: of("REJECTED", "REFUSED") - correctedOf("REJECTED", "REFUSED"),
      failed: of("FAILED") - correctedOf("FAILED"),
    };
    const total = counts.waiting + counts.tracked + counts.collected + of("REJECTED", "REFUSED", "FAILED");
    return { counts, total };
  }

  // Trois erreurs les plus récentes. Seuls le numéro, la pastille et la date sortent : ni motif de la PA, ni code brut (T-07-20).
  private async readLatestErrors(orgId: string): Promise<InvoicesBlock["latestErrors"]> {
    const scoped = forOrg(orgId);
    const [rows, connection] = await Promise.all([
      scoped.invoiceTransmission.findMany({
        where: { status: { in: [...ERROR_STATUSES] }, invoice: { creditNotes: { none: { ...ISSUED_CREDIT_NOTE_WHERE } } } },
        orderBy: [{ lastEventAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
        take: LATEST_ERRORS_LIMIT,
        select: {
          invoiceId: true,
          status: true,
          lifecycleCode: true,
          reasonCode: true,
          lastEventAt: true,
          updatedAt: true,
          invoice: { select: { invoiceNumber: true } },
        },
      }),
      scoped.eInvoiceConnection.findFirst({ select: { status: true } }),
    ]);
    return rows.map((row) => ({
      invoiceId: row.invoiceId,
      invoiceNumber: row.invoice.invoiceNumber,
      badge: TransmissionReadService.toBadge(row, connection?.status ?? null),
      at: (row.lastEventAt ?? row.updatedAt).toISOString(),
    }));
  }

  // Clients français reconnus par isFrenchLegalCountry (« FR », « FRA », « France », vide), jamais par country = 'FR'.
  // Un client public se pointe par son SIRET (règle propre) : il n'entre pas dans « sans SIREN ».
  private async readClients(orgId: string): Promise<ClientsBlock> {
    const clients = await forOrg(orgId).clientOrg.findMany({ select: { country: true, siren: true, isPublicEntity: true } });
    return {
      frenchWithoutSiren: clients.filter(
        (client) => !client.isPublicEntity && isFrenchLegalCountry(client.country) && isBlank(client.siren),
      ).length,
      publicEntities: clients.filter((client) => client.isPublicEntity).length,
    };
  }
}
