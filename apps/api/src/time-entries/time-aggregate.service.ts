import { Injectable } from "@nestjs/common";
import { db } from "@kessel/db";
import { sql } from "kysely";
import type { ProjectTimeAggregateDto } from "@kessel/shared";

// TimeAggregateService — read-model d'agrégation du temps par projet (TIME-06, TIME-03).
//
// FRONTIÈRE (FOUND-05) : ce service vit dans apps/api (couche orchestration), lecture cross-domaine via
// Kysely `db` — PAS dans un package domaine, AUCUN import de @kessel/timetrack / @kessel/crm (pattern
// CrmOverviewService). Exclut les saisies REJECTED (D-18, aligné sur la rentabilité).
//
// SPLIT billable/non-billable (TIME-03) : une SEULE requête GROUP BY projectId avec des agrégats
// conditionnels Postgres `FILTER (WHERE billable)` — PAS de N+1 (T-01-15), pas de boucle findMany.
//
// COÛT EXACT (T-01-14, Pitfall 2) : SUM((durationMinutes::numeric / 60) * hourlyRate) est calculé en SQL
// numeric (jamais float JS), arrondi à 2 décimales, et renvoyé en STRING au boundary. Seules les minutes
// (entiers sûrs) passent par Number() ; les coûts restent des string Decimal.
//
// ISOLATION (T-01-13) : WHERE TimeEntry.orgId = orgId MANUEL sur chaque lecture Kysely — une entrée
// d'une autre org n'est jamais comptée (prouvé sur Postgres réel).

// Forme brute d'une ligne agrégée (le driver pg renvoie numeric/bigint en string).
type AggregateRow = {
  projectId: string;
  billableMinutes: string;
  nonBillableMinutes: string;
  billableCost: string;
  nonBillableCost: string;
};

@Injectable()
export class TimeAggregateService {
  // TIME-06 : agrégation de TOUS les projets de l'org active, split billable/non-billable.
  async aggregateByProject(orgId: string): Promise<ProjectTimeAggregateDto[]> {
    const rows = (await this.baseQuery(orgId).execute()) as AggregateRow[];
    return rows.map((row) => this.toDto(row));
  }

  // TIME-06 (vue projet unique, consommée par la fiche projet, Phase 7) : agrégat d'un seul projet scopé org.
  // null si le projet n'a aucune entrée dans l'org (ou n'appartient pas à l'org — double scoping).
  async aggregateForProject(
    orgId: string,
    projectId: string,
  ): Promise<ProjectTimeAggregateDto | null> {
    const row = (await this.baseQuery(orgId)
      .where("TimeEntry.projectId", "=", projectId)
      .executeTakeFirst()) as AggregateRow | undefined;
    return row ? this.toDto(row) : null;
  }

  // Requête de base : GROUP BY projectId, scopée org, 4 agrégats conditionnels via FILTER (WHERE billable).
  // Coûts arrondis à 2 décimales en SQL numeric ; coalesce(..., 0) pour les projets sans entrée d'un côté.
  private baseQuery(orgId: string) {
    return db
      .selectFrom("TimeEntry")
      .where("TimeEntry.orgId", "=", orgId) // ISOLATION org (T-01-13) — WHERE orgId manuel (lecture Kysely)
      .where("TimeEntry.status", "<>", "REJECTED") // D-18 / P4 D-04 : hors saisies rejetées, comme la rentabilité
      .groupBy("TimeEntry.projectId")
      .select([
        "TimeEntry.projectId",
        sql<string>`coalesce(sum("durationMinutes") filter (where "billable"), 0)`.as(
          "billableMinutes",
        ),
        sql<string>`coalesce(sum("durationMinutes") filter (where not "billable"), 0)`.as(
          "nonBillableMinutes",
        ),
        sql<string>`round(coalesce(sum(("durationMinutes"::numeric / 60) * "hourlyRate") filter (where "billable"), 0), 2)`.as(
          "billableCost",
        ),
        sql<string>`round(coalesce(sum(("durationMinutes"::numeric / 60) * "hourlyRate") filter (where not "billable"), 0), 2)`.as(
          "nonBillableCost",
        ),
      ]);
  }

  // Map ligne brute -> DTO. Minutes = entiers sûrs -> Number(). Coûts = numeric Postgres -> STRING
  // conservée telle quelle (T-01-14, Pitfall 2 : JAMAIS Number() sur un montant, perte de précision).
  private toDto(row: AggregateRow): ProjectTimeAggregateDto {
    return {
      projectId: row.projectId,
      billableMinutes: Number(row.billableMinutes),
      nonBillableMinutes: Number(row.nonBillableMinutes),
      billableCost: row.billableCost,
      nonBillableCost: row.nonBillableCost,
    };
  }
}
