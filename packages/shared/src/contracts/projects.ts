// @kessel/shared/contracts/projects — CONTRAT PARTAGÉ front/back du module Project (FOUND-05).
//
// SOURCE DE VÉRITÉ UNIQUE (anti-drift) : ProjectStatus + shapes d'input/réponse vivent ICI,
// en TypeScript PUR — AUCUN import de framework (pas de class-validator, pas de zod, pas de @prisma).
// Le serveur (apps/api) dérive ses DTO class-validator de ce contrat ; le web (apps/web) dérive ses
// schémas zod du même contrat. Les deux partent du même type => pas de divergence de champ.
// Ce package (type:shared) est dépendable par api ET web ; un domaine (projects) ne peut pas l'être.

// Enum ProjectStatus stable à 3 valeurs (ordre fixe — transitions ACTIVE→COMPLETED|CANCELLED, sans retour).
export const ProjectStatus = {
  ACTIVE: "ACTIVE",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
} as const;
export type ProjectStatus = (typeof ProjectStatus)[keyof typeof ProjectStatus];
export const PROJECT_STATUS_VALUES = Object.values(ProjectStatus) as ProjectStatus[];

// Shape d'une ligne du budget figé (JSONB snapshot) — immuable après signature.
export interface BudgetSnapshotLine {
  label: string;
  qty: string;
  unitPrice: string;
  lineTotal: string;
  // D-06 : copié de QuoteLine.vatRate (ex. "0.2000") ; absent sur les snapshots antérieurs, repli défaut org.
  vatRate?: string;
}

// Budget figé au moment de la signature — snapshot JSONB auto-suffisant.
// total, qty, unitPrice, lineTotal : tous string (decimal.js toFixed(2), Pitfall 5 jamais Decimal brut).
export interface BudgetSnapshot {
  total: string;
  // TTC du devis figé à la signature : base du solde (l'acompte est calculé sur le TTC, WR-01).
  // Absent sur les snapshots signés avant ce changement : le solde retombe alors sur total (HT).
  ttcTotal?: string;
  currency: string;
  signedAt: string;
  lines: BudgetSnapshotLine[];
}

// Shape d'un paiement dans le détail projet (PAY-05, dashboard agence).
// Exposé uniquement sur GET /api/projects/:id (détail) — pas sur la liste.
export interface PaymentDto {
  id: string;
  // INVOICE : règlement d'une facture liée au projet (pay-link), distinct du solde (WR-03).
  kind: "DEPOSIT" | "BALANCE" | "INVOICE";
  status: "PENDING" | "PAID" | "FAILED";
  amountCents: number;
  currency: string;
}

// Shape de réponse projet au boundary API.
export interface ProjectDto {
  id: string;
  title: string;
  status: ProjectStatus;
  // D-01 : "120.00", Decimal -> string 2 décimales au boundary.
  hourlyRate: string;
  budgetSnapshot: BudgetSnapshot;
  dealId: string;
  clientOrgId: string | null; // client du deal source (Phase 6, D-01 « Facturer ce projet »)
  createdAt: string;
  updatedAt: string;
  payments: PaymentDto[]; // PAY-05 : statuts de paiement pour le dashboard agence
}

// Shape de réponse tâche au boundary API.
export interface TaskDto {
  id: string;
  projectId: string;
  title: string;
  done: boolean;
  position: number;
}

// Shapes d'input (boundary d'écriture) — validés côté serveur (class-validator) et web (zod).
export interface UpdateProjectStatusInput {
  status: ProjectStatus;
}

export interface UpdateTaskInput {
  done: boolean;
}
