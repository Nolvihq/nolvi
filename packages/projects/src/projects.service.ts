import { Injectable, NotFoundException, ConflictException, BadRequestException } from "@nestjs/common";
import Decimal from "decimal.js";
import { db, forOrg, basePrisma } from "@kessel/db";
import type { ProjectDto, PaymentDto, TaskDto, ProjectStatus, BudgetSnapshot } from "@kessel/shared";

// ProjectsService — domaine Project (@kessel/projects, type:domain scope:projects).
//
// CONVENTION DE STACK (CLAUDE.md + RESEARCH.md, NON NÉGOCIABLE) :
//  - Kysely (`db` de "@kessel/db") = requêtes typées / LECTURES.
//    `db.selectFrom("Project")…` — tables en PascalCase (casing prisma-kysely).
//  - Prisma (`forOrg` / `basePrisma` de "@kessel/db") = migrations + ÉCRITURES + $transaction
//    + gardes nécessitant le scope auto org (forOrg).
//
// SCOPING :
//  - Project : dans SCOPED_MODELS (orgId direct) → forOrg(orgId) pour les ÉCRITURES/gardes ;
//    Kysely `db.selectFrom("Project").where("orgId","=",orgId)` pour les LECTURES.
//  - Task : HORS SCOPED_MODELS (pas de colonne orgId) → isolation via Project parent.
//    LECTURE : Kysely JOIN Project sur Project.orgId.
//    ÉCRITURE : garde forOrg(orgId).project.findFirst({ where: { tasks: { some: { id } } } })
//    puis basePrisma.task.update (Task hors forOrg — Pitfall 3 RESEARCH.md).

@Injectable()
export class ProjectsService {
  // PROJ-04 : liste des projets de l'org (table/cards dashboard agence).
  // LECTURE Kysely — convention de stack (Prisma=migrations+writes, Kysely=requêtes typées).
  async listProjects(orgId: string): Promise<ProjectDto[]> {
    const rows = await db
      .selectFrom("Project")
      .leftJoin("Deal", (join) =>
        join.onRef("Deal.id", "=", "Project.dealId").onRef("Deal.orgId", "=", "Project.orgId"),
      )
      .where("Project.orgId", "=", orgId)
      .orderBy("Project.createdAt", "desc")
      .selectAll("Project")
      .select("Deal.clientOrgId as dealClientOrgId")
      .execute();
    return rows.map((row) => toProjectDto(row));
  }

  // PROJ-04 : un projet (détail) — null si cross-org (→ 404 au controller).
  // LECTURE Kysely : double WHERE orgId+id → cross-org renvoie undefined → null.
  // PAY-05 : inclut les payments org-scopés (WHERE orgId + projectId) pour le dashboard agence.
  // T-3-iso-dash : lecture Kysely scopée WHERE orgId — cross-org retourne 0 payments, pas de leak.
  async getProject(orgId: string, id: string): Promise<ProjectDto | null> {
    const row = await db
      .selectFrom("Project")
      // Phase 6 (T-6-01) : jointure Deal scopée org, pas de fuite cross-org du client.
      .leftJoin("Deal", (join) =>
        join.onRef("Deal.id", "=", "Project.dealId").onRef("Deal.orgId", "=", "Project.orgId"),
      )
      .where("Project.orgId", "=", orgId)
      .where("Project.id", "=", id)
      .selectAll("Project")
      .select("Deal.clientOrgId as dealClientOrgId")
      .executeTakeFirst();
    if (!row) return null;

    // PAY-05 : paiements org-scopés triés par date de création.
    // Double WHERE orgId + projectId = isolation multi-tenant prouvée (T-3-iso-dash).
    const paymentRows = await db
      .selectFrom("Payment")
      .where("projectId", "=", id)
      .where("orgId", "=", orgId)
      // D-17 : les BALANCE PENDING (soldes automatiques d'avant D-16) restent en base mais ne sont plus exposés.
      .where((eb) => eb.not(eb.and([eb("kind", "=", "BALANCE"), eb("status", "=", "PENDING")])))
      .orderBy("createdAt", "asc")
      .selectAll()
      .execute();

    const payments: PaymentDto[] = paymentRows.map((p) => ({
      id: p.id,
      kind: p.kind as "DEPOSIT" | "BALANCE" | "INVOICE",
      status: p.status as "PENDING" | "PAID" | "FAILED",
      amountCents: p.amountCents,
      currency: p.currency,
    }));

    return toProjectDto(row, payments);
  }

  // PROJ-03/04 : tâches d'un projet — vérifie l'appartenance org via le projet parent.
  // Task hors SCOPED_MODELS : isolation via Project.orgId (JOIN Kysely — cf. schema.spec.ts innerJoin).
  // Distingue "projet inconnu/cross-org → 404" de "projet vide → []".
  async getProjectTasks(orgId: string, projectId: string): Promise<TaskDto[]> {
    // Vérifier que le projet appartient à l'org (anti-IDOR).
    const project = await db
      .selectFrom("Project")
      .where("orgId", "=", orgId)
      .where("id", "=", projectId)
      .select("id")
      .executeTakeFirst();
    if (!project) {
      throw new NotFoundException({
        message: "Projet introuvable dans l'organisation.",
        i18nKey: "domain.projects.not_found_in_org",
      });
    }

    // Task hors SCOPED_MODELS : isolation via le projet parent (Project.orgId).
    // JOIN Project assure que seules les tâches du bon org remontent (T-2-iso tâche).
    const rows = await db
      .selectFrom("Task")
      .innerJoin("Project", "Project.id", "Task.projectId")
      .where("Project.orgId", "=", orgId)
      .where("Task.projectId", "=", projectId)
      .orderBy("Task.position", "asc")
      .selectAll("Task")
      .execute();
    return rows.map(toTaskDto);
  }

  // PROJ-05 : transition de statut (ACTIVE→COMPLETED|CANCELLED, sans retour).
  // ÉCRITURE Prisma — garde de transition + update atomique.
  async updateProjectStatus(orgId: string, id: string, status: ProjectStatus): Promise<ProjectDto> {
    // Charger via forOrg pour garantir l'appartenance org (T-2-iso).
    const project = await forOrg(orgId).project.findFirst({ where: { id } });
    if (!project) throw new NotFoundException({ message: "Projet introuvable.", i18nKey: "domain.projects.not_found" });

    // Garde de transition : seul un projet ACTIVE peut être fermé (T-2-transition).
    if (project.status !== "ACTIVE") {
      throw new ConflictException({
        message: "Seul un projet ACTIVE peut être fermé. Transition inverse interdite.",
        i18nKey: "domain.projects.only_active_closable",
      });
    }

    // Cible autorisée : COMPLETED ou CANCELLED uniquement (T-2-transition).
    if (status !== "COMPLETED" && status !== "CANCELLED") {
      throw new BadRequestException({
        message: `Statut cible "${status}" non autorisé. Valeurs acceptées : COMPLETED, CANCELLED.`,
        i18nKey: "domain.projects.target_status_not_allowed",
        i18nArgs: { status },
      });
    }

    const updated = await forOrg(orgId).project.update({
      where: { id },
      data: { status },
    });

    const deal = await db
      .selectFrom("Deal")
      .where("orgId", "=", orgId)
      .where("id", "=", updated.dealId)
      .select("clientOrgId")
      .executeTakeFirst();

    return toProjectDto({
      ...(updated as unknown as ProjectRow),
      dealClientOrgId: deal?.clientOrgId ?? null,
    });
  }

  // G1 (D-01, D-04) : taux horaire du projet + rattrapage des saisies sentinelles.
  // UNE transaction forOrg : update du taux ET updateMany des saisies, atomiques.
  // Ligne rouge TIME-04 : seules les saisies hourlyRate = 0 ET invoicedAt null sont réécrites ; une saisie
  // déjà valorisée ou facturée ne change jamais. Taux 0 = « non défini » : aucune saisie écrite.
  // Pas de court-circuit « valeur inchangée » : un second PATCH rattrape les saisies créées entre-temps.
  async updateHourlyRate(orgId: string, id: string, hourlyRate: string): Promise<ProjectDto> {
    const rate = new Decimal(hourlyRate);
    const updated = await forOrg(orgId).$transaction(async (tx) => {
      const project = await tx.project.findFirst({ where: { id } });
      if (!project) {
        throw new NotFoundException({
          message: "Projet introuvable.",
          i18nKey: "domain.projects.not_found",
        });
      }

      const next = await tx.project.update({ where: { id }, data: { hourlyRate: rate.toFixed(2) } });
      if (rate.gt(0)) {
        await tx.timeEntry.updateMany({
          where: { projectId: id, invoicedAt: null, hourlyRate: "0" },
          data: { hourlyRate: rate.toFixed(2) },
        });
      }
      return next;
    });

    const deal = await db
      .selectFrom("Deal")
      .where("orgId", "=", orgId)
      .where("id", "=", updated.dealId)
      .select("clientOrgId")
      .executeTakeFirst();

    return toProjectDto({
      ...(updated as unknown as ProjectRow),
      dealClientOrgId: deal?.clientOrgId ?? null,
    });
  }

  // PROJ-05 : cocher/décocher une tâche (projet ACTIVE uniquement, IDOR via projet parent).
  // Pitfall 3 (RESEARCH.md) : Task hors SCOPED_MODELS → `forOrg(orgId).task.update` ÉCHOUE.
  // Garde d'appartenance via parent : `forOrg(orgId).project.findFirst({ where: { tasks: { some: { id } } } })`.
  // Écriture via `basePrisma.task.update` (Task hors forOrg — seul chemin correct).
  async updateTask(orgId: string, taskId: string, done: boolean): Promise<TaskDto> {
    // Garde IDOR via projet parent (Pitfall 3 — forOrg garantit l'appartenance org).
    const project = await forOrg(orgId).project.findFirst({
      where: { tasks: { some: { id: taskId } } } as never,
    });
    if (!project) {
      throw new NotFoundException({
        message: "Tâche introuvable dans l'organisation.",
        i18nKey: "domain.projects.task_not_found",
      });
    }

    // Une tâche ne peut être modifiée que si le projet est ACTIVE (T-2-status-task).
    if (project.status !== "ACTIVE") {
      throw new ConflictException({
        message: "Les tâches d'un projet terminé ou annulé ne peuvent pas être modifiées.",
        i18nKey: "domain.projects.tasks_locked",
      });
    }

    // Écriture via basePrisma (Task hors forOrg — l'appartenance est vérifiée ci-dessus).
    const updated = await basePrisma.task.update({
      where: { id: taskId },
      data: { done },
    });

    return toTaskDto(updated as unknown as TaskRow);
  }
}

// ─── Helpers de mapping ───────────────────────────────────────────────────────

type ProjectRow = {
  id: string;
  title: string;
  status: string;
  budgetSnapshot: unknown;
  hourlyRate: unknown;
  dealId: string;
  dealClientOrgId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type TaskRow = {
  id: string;
  projectId: string;
  title: string;
  done: boolean;
  position: number;
};

function toProjectDto(row: ProjectRow, payments: PaymentDto[] = []): ProjectDto {
  return {
    id: row.id,
    title: row.title,
    status: row.status as ProjectStatus,
    budgetSnapshot: row.budgetSnapshot as BudgetSnapshot,
    // Prisma renvoie "100", Kysely "100.00" : normalisé à 2 décimales (Pitfall 4).
    hourlyRate: new Decimal(String(row.hourlyRate)).toFixed(2),
    dealId: row.dealId,
    clientOrgId: row.dealClientOrgId ?? null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    payments,
  };
}

function toTaskDto(row: TaskRow): TaskDto {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    done: row.done,
    position: row.position,
  };
}
