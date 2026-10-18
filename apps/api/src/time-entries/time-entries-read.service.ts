import { Injectable } from "@nestjs/common";
import { db } from "@kessel/db";
import { sql, type RawBuilder } from "kysely";
import type { TeamMemberDto, TimeEntryStatus, TimeEntryViewDto } from "@kessel/shared";

// TimeEntriesReadService — lectures enrichies de la grille / liste / file d'approbation (D-10, D-14).
//
// SQL brut hors forOrg (jointures user / member Better Auth absentes des types Prisma) ->
// ISOLATION explicite : `te."orgId" = ${orgId}` partout, Project joint sur le même orgId.
// Colonnes ÉNUMÉRÉES uniquement, jamais de coût interne (donnée de salaire).
// Toutes les valeurs sont liées en paramètres via le template `sql` (aucune concaténation).

const LIST_LIMIT = 1000;
const APPROVALS_LIMIT = 200;

type TimeEntryViewRow = {
  id: string;
  projectId: string;
  taskId: string | null;
  userId: string;
  date_ymd: string;
  durationMinutes: number;
  description: string | null;
  billable: boolean;
  hourly_rate: string;
  status: TimeEntryStatus;
  approvedById: string | null;
  approvedAt: Date | null;
  invoicedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  project_title: string;
  task_title: string | null;
  user_name: string | null;
  user_email: string | null;
  invoice_status: "DRAFT" | "ISSUED" | "PAID" | null;
};

type MemberRow = { user_id: string; name: string | null; email: string | null };

export interface ListTimeEntriesFilter {
  userId: string;
  from?: string;
  to?: string;
  projectId?: string;
  status?: TimeEntryStatus;
}

const VIEW_SELECT = sql`
  SELECT te."id", te."projectId", te."taskId", te."userId",
    to_char(te."date", 'YYYY-MM-DD') AS date_ymd,
    te."durationMinutes", te."description", te."billable",
    te."hourlyRate"::text AS hourly_rate, te."status",
    te."approvedById", te."approvedAt", te."invoicedAt", te."createdAt", te."updatedAt",
    p."title" AS project_title, t."title" AS task_title,
    u."name" AS user_name, u."email" AS user_email,
    inv."status"::text AS invoice_status
  FROM "TimeEntry" te
  JOIN "Project" p ON p."id" = te."projectId" AND p."orgId" = te."orgId"
  LEFT JOIN "Task" t ON t."id" = te."taskId" AND t."projectId" = te."projectId"
  LEFT JOIN "user" u ON u."id" = te."userId"
  LEFT JOIN "Invoice" inv ON inv."id" = te."invoiceId" AND inv."orgId" = te."orgId"`;

function toIso(value: Date | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

@Injectable()
export class TimeEntriesReadService {
  /** Saisies d'UN utilisateur (D-10), filtrables par fenêtre / projet / statut. */
  async list(orgId: string, filter: ListTimeEntriesFilter): Promise<TimeEntryViewDto[]> {
    const conditions: RawBuilder<unknown>[] = [
      sql`te."orgId" = ${orgId}`,
      sql`te."userId" = ${filter.userId}`,
    ];
    if (filter.from !== undefined && filter.to !== undefined) {
      conditions.push(sql`te."date" BETWEEN ${filter.from}::date AND ${filter.to}::date`);
    }
    if (filter.projectId !== undefined) conditions.push(sql`te."projectId" = ${filter.projectId}`);
    if (filter.status !== undefined) conditions.push(sql`te."status" = ${filter.status}`);

    const { rows } = await sql<TimeEntryViewRow>`${VIEW_SELECT}
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY te."date" DESC, te."createdAt" DESC
      LIMIT ${sql.lit(LIST_LIMIT)}`.execute(db);
    return rows.map((row) => this.toDto(row));
  }

  /** File À approuver (D-14) : saisies SUBMITTED de toute l'org. */
  async approvals(orgId: string): Promise<TimeEntryViewDto[]> {
    const { rows } = await sql<TimeEntryViewRow>`${VIEW_SELECT}
      WHERE te."orgId" = ${orgId} AND te."status" = 'SUBMITTED'
      ORDER BY te."date" ASC, u."name" ASC
      LIMIT ${sql.lit(APPROVALS_LIMIT)}`.execute(db);
    return rows.map((row) => this.toDto(row));
  }

  /** Membres de l'org (sélecteur owner) : userId, name, email uniquement. */
  async members(orgId: string): Promise<TeamMemberDto[]> {
    const { rows } = await sql<MemberRow>`
      SELECT m."userId" AS user_id, u."name" AS name, u."email" AS email
      FROM "member" m
      JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ${orgId}
      ORDER BY u."name", m."userId"`.execute(db);
    return rows.map((row) => ({ userId: row.user_id, name: row.name, email: row.email }));
  }

  private toDto(row: TimeEntryViewRow): TimeEntryViewDto {
    return {
      id: row.id,
      projectId: row.projectId,
      taskId: row.taskId ?? null,
      userId: row.userId,
      date: `${row.date_ymd}T00:00:00.000Z`,
      durationMinutes: row.durationMinutes,
      description: row.description ?? null,
      billable: row.billable,
      hourlyRate: row.hourly_rate,
      status: row.status,
      approvedById: row.approvedById ?? null,
      approvedAt: toIso(row.approvedAt),
      invoicedAt: toIso(row.invoicedAt),
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
      projectTitle: row.project_title,
      taskTitle: row.task_title ?? null,
      userName: row.user_name ?? null,
      userEmail: row.user_email ?? null,
      invoiceStatus: row.invoice_status ?? null,
    };
  }
}
