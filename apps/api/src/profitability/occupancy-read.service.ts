import { Injectable } from "@nestjs/common";
import { db } from "@kessel/db";
import { sql } from "kysely";
import {
  DEFAULT_WEEKLY_CAPACITY_HOURS,
  type DateWindow,
  type MemberOccupancyDto,
  type OccupancyDto,
} from "@kessel/shared";
import { occupancyRates } from "./margins";
import { windowDays } from "./window";

// OccupancyReadService — occupation de l'équipe (PROFIT-03, D-12/D-13).
//
// Une ligne par membre de l'org (tous rôles), y compris sans aucune saisie : on part de la table
// Better Auth "member" (absente des types Kysely -> template `sql`) et le temps est pré-agrégé par
// userId puis LEFT JOIN. Capacité = hebdo x jours/7 (proratisation, non plafonnée) via occupancyRates.
// Sans MemberProfile : capacité par défaut 35 h (D-12) et coût inconnu (null, jamais 0 — D-06).
//
// LIMITE ASSUMÉE (Pitfall 11) : les saisies d'un ancien membre (plus de ligne "member") restent dans
// le coût projet mais n'apparaissent pas ici.
//
// ISOLATION (T-04-14) : SQL brut hors forOrg -> `m."organizationId" = ${orgId}`, MemberProfile joint
// sur orgId, sous-requête TimeEntry filtrée `"orgId" = ${orgId}` (un même userId peut être dans 2 orgs).
// REJECTED exclu (D-04). Paramètres liés via `sql` (T-04-16).
//
// costRate est renvoyé ici car l'endpoint est réservé à l'owner (contrôleur de rentabilité, plan 06).

type OccupancyRow = {
  user_id: string;
  name: string;
  email: string;
  weekly_capacity: string | null;
  cost_rate: string | null;
  is_default: boolean;
  billable_min: string;
  total_min: string;
};

@Injectable()
export class OccupancyReadService {
  async getOccupancy(orgId: string, window: DateWindow): Promise<OccupancyDto> {
    const { from, to } = window;
    const days = windowDays(from, to);
    const { rows } = await sql<OccupancyRow>`
      SELECT m."userId" AS user_id, u."name" AS name, u."email" AS email,
        mp."weeklyCapacityHours"::text AS weekly_capacity,
        mp."costRate"::text AS cost_rate,
        (mp."id" IS NULL) AS is_default,
        COALESCE(te.billable_min, 0)::text AS billable_min,
        COALESCE(te.total_min, 0)::text AS total_min
      FROM "member" m
      JOIN "user" u ON u."id" = m."userId"
      LEFT JOIN "MemberProfile" mp ON mp."orgId" = m."organizationId" AND mp."userId" = m."userId"
      LEFT JOIN (
        SELECT "userId",
          SUM("durationMinutes") FILTER (WHERE "billable") AS billable_min,
          SUM("durationMinutes") AS total_min
        FROM "TimeEntry"
        WHERE "orgId" = ${orgId} AND "status" <> 'REJECTED'
          AND "date" BETWEEN ${from}::date AND ${to}::date
        GROUP BY "userId"
      ) te ON te."userId" = m."userId"
      WHERE m."organizationId" = ${orgId}
      ORDER BY u."name", m."userId"`.execute(db);

    return { from, to, members: rows.map((row) => this.toDto(row, days)) };
  }

  private toDto(row: OccupancyRow, days: number): MemberOccupancyDto {
    const weeklyCapacityHours = row.weekly_capacity ?? String(DEFAULT_WEEKLY_CAPACITY_HOURS);
    const billableMinutes = Number(row.billable_min);
    const totalMinutes = Number(row.total_min);
    return {
      userId: row.user_id,
      name: row.name,
      email: row.email,
      weeklyCapacityHours,
      isDefaultCapacity: row.is_default,
      costRate: row.cost_rate,
      billableMinutes,
      totalMinutes,
      ...occupancyRates({ weeklyCapacityHours, windowDays: days, billableMinutes, totalMinutes }),
    };
  }
}
