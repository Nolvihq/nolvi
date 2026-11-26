import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import Decimal from "decimal.js";
import { DbNull, forOrg } from "@kessel/db";
import {
  INVOICE_ERROR_CODE,
  InvoiceDocType,
  InvoiceSource,
  InvoiceStatus,
  type AvailableDepositDto,
  type CreateInvoiceInput,
  type DeliveryAddress,
  type DepositEmailStatus,
  type DepositRef,
  type DepositSnapshot,
  type InvoiceDto,
  type InvoiceLineDto,
  type InvoiceLineInput,
  type InvoiceLineVatRateInput,
  type OperationCategory,
  type PriorInvoiceRef,
  type VatTotals,
  buildDepositInvoiceLines,
  depositLabelLocale,
  depositLineLabel,
  depositRateGroups,
  parisToday,
  resolveLineVatRate,
  timeEntryInvoiceLabel,
} from "@kessel/shared";
import {
  listAvailableDeposits as listProjectDeposits,
  lockDeposits,
  normalizeDepositRefs,
  syncDepositReprises,
  type OrgTransaction,
} from "./deposit-availability";
import { assertDraft } from "./invoice-guards";

// Délai de paiement supplétif de l'article L441-10 I du Code de commerce : 30 jours après la réception de la facture.
const DEFAULT_PAYMENT_TERM_DAYS = 30;

// Échéance préremplie à la création (D-16) : jour de Paris de `now` + 30 jours calendaires, à minuit UTC
// (même convention que le `paidAt` manuel). Une valeur saisie est conservée telle quelle, `updateDraft` ne la recalcule jamais.
function defaultDueDate(now: Date): Date {
  const due = new Date(`${parisToday(now)}T00:00:00.000Z`);
  due.setUTCDate(due.getUTCDate() + DEFAULT_PAYMENT_TERM_DAYS);
  return due;
}

// WR-06 : quantité TIME = minutes / 60 en heures, 4 décimales (EN 16931 BT-129 l'autorise).
// À 2 décimales, 1 min devenait 0.02 h (+20 %) ; à 4 : 0.0167 h.
const TIME_QUANTITY_DECIMALS = 4;

// G-03-10 : taux proposés à la correction d'un brouillon d'acompte de repli (mêmes choix que le sélecteur de la fiche).
// Liste fermée côté serveur : le client ne choisit jamais un taux hors de ces valeurs.
const DEPOSIT_RATE_CHOICES: readonly number[] = [0.2, 0.1, 0.055, 0.021, 0];
const DEPOSIT_RATE_INVALID = "Taux de l'acompte invalide.";

// Champs éditables d'une facture DRAFT. status/invoiceNumber/snapshots/totaux sont VOLONTAIREMENT
// exclus : ils ne sont posés qu'à l'émission (Plan 04) et figés (INV-05/06). freeLines remplace
// intégralement les lignes FREE existantes (les lignes BUDGET/TIME dérivées côté serveur sont préservées).
// lineVatRates (D-07) ajuste le taux des lignes BUDGET/TIME existantes, ligne par ligne.
export type UpdateInvoicePatch = {
  dueDate?: string | null;
  clientOrgId?: string | null;
  freeLines?: InvoiceLineInput[];
  lineVatRates?: InvoiceLineVatRateInput[];
  // v1.3 P2 (D-05, D-12) : nature de l'opération et adresse de livraison, modifiables en DRAFT seulement.
  operationCategory?: OperationCategory;
  deliveryAddress?: DeliveryAddress | null;
  // D-15 : numéro d'engagement Chorus Pro, modifiable en DRAFT seulement ; "" ou null l'efface.
  commitmentNumber?: string | null;
  // CR-01 : remplace la sélection d'acomptes du brouillon ; [] la vide. Les reprises sont régénérées.
  depositRefs?: DepositRef[];
};

// InvoicingService — write-path du moteur de facturation (@kessel/invoicing, type:domain scope:invoicing).
//
// FRONTIÈRES (FOUND-05) : ce service consomme @kessel/db via forOrg(orgId) UNIQUEMENT — jamais le
// client Prisma brut non scopé. Le contrat de DTO vient de @kessel/shared. L'orgId reçu =
// session.activeOrganizationId (source canonique de l'identité org).
//
// INVARIANT CENTRAL (TIME-07, anti double-billing) : createDraft réclame les entrées de temps dans la
// MÊME $transaction que la création de la facture, via un `updateMany where invoicedAt:null` gardé
// (POOL "bill-what-you-can", CONTEXT Q1). La facture est créée D'ABORD pour disposer d'un id UNIQUE,
// puis le lot est étiqueté `invoiceId = invoice.id` — ce id (jamais un timestamp) est le discriminant
// collision-safe du lot. Deux factures concurrentes sur le même pool obtiennent donc des lots DISJOINTS.
//
// MONNAIE (Pitfall 2) : toute arithmétique monétaire passe par decimal.js — JAMAIS Number() sur
// hourlyRate/unitPrice/quantity (dérive float IEEE-754). Au boundary, Decimal -> string.

// Forme brute d'une ligne de facture telle que renvoyée par Prisma (Decimal = objet .toString()).
type InvoiceLineRow = {
  id: string;
  sourceType: InvoiceSource;
  timeEntryId: string | null;
  description: string;
  quantity: { toString(): string };
  unitPrice: { toString(): string };
  vatRate: { toString(): string };
  position: number;
};

// Forme brute d'une facture (avec ses lignes incluses) renvoyée par forOrg(orgId).invoice.* .
type InvoiceRow = {
  id: string;
  orgId: string;
  projectId: string | null;
  clientOrgId: string | null;
  docType: string;
  series: string;
  status: string;
  invoiceNumber: string | null;
  issuedAt: Date | null;
  dueDate: Date | null;
  correctedInvoiceId: string | null;
  vatSnapshot: unknown;
  sellerSnapshot: unknown;
  buyerSnapshot: unknown;
  htTotal: { toString(): string } | null;
  vatTotal: { toString(): string } | null;
  ttcTotal: { toString(): string } | null;
  currency: string;
  facturxStatus: string | null;
  facturxError: string | null; // raison du dernier échec Factur-X, null si DONE (D-GAP-03)
  paidAt: Date | null;
  lastReminderAt: Date | null;
  reminderCount: number;
  depositPaymentId: string | null;
  depositSnapshot: unknown;
  priorInvoiceRefs: unknown;
  depositEmailStatus: string | null;
  depositEmailAt: Date | null;
  operationCategory: string | null;
  deliveryAddress: unknown;
  commitmentNumber?: string | null;
  createdAt: Date;
  updatedAt: Date;
  lines: InvoiceLineRow[];
};

// Entrée de temps réclamée (sous-ensemble nécessaire à la construction d'une ligne TIME).
type ClaimedTimeEntryRow = {
  id: string;
  projectId: string;
  taskId: string | null;
  date: Date;
  description: string | null;
  durationMinutes: number;
  hourlyRate: { toString(): string };
};

// Forme d'un budgetSnapshot JSONB (Project.budgetSnapshot) — seules les lignes nous intéressent ici.
type BudgetSnapshotShape = {
  lines?: { label: string; qty: string; unitPrice: string; lineTotal: string; vatRate?: string }[];
};

// Payload nested pour la création d'une ligne (montants string au boundary Prisma Decimal).
type LineCreate = {
  sourceType: InvoiceSource;
  timeEntryId: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  vatRate: number;
  position: number;
};

@Injectable()
export class InvoicingService {
  // INV-01/02/03 — crée une facture DRAFT depuis 3 sources (budget projet, temps facturable, lignes
  // libres) et réclame atomiquement les entrées de temps encore libres, le tout dans UNE $transaction.
  //
  // POOL "bill-what-you-can" (CONTEXT Q1) : AUCUN 409. Parmi les timeEntryIds demandés, seules les
  // entrées encore libres (APPROVED + billable + invoicedAt:null) sont réclamées ; celles déjà prises
  // par une facture concurrente/antérieure sont simplement ignorées. La facture est bâtie sur le lot
  // que CETTE transaction a réellement réclamé.
  //
  // userId est reçu pour cohérence avec le contrat du controller (traçabilité future) ; Invoice ne
  // porte pas encore de colonne createdBy — il n'est donc pas persisté ici.
  async createDraft(
    orgId: string,
    userId: string,
    input: CreateInvoiceInput,
  ): Promise<InvoiceDto> {
    void userId;
    const depositRefs = normalizeDepositRefs(input.depositRefs);
    if (depositRefs === null) {
      throw new BadRequestException({
        message: "Références d'acompte invalides.",
        i18nKey: "domain.invoicing.deposit_refs_invalid",
      });
    }
    if (depositRefs.length > 0 && !input.projectId) {
      throw new BadRequestException({
        message: "Une facture sans projet ne peut reprendre aucun acompte.",
        i18nKey: "domain.invoicing.no_project_no_deposit",
      });
    }
    return forOrg(orgId).$transaction(async (tx) => {
      // 1. Validation d'appartenance projet (findFirst scopé forOrg -> 404 si cross-org / inexistant).
      let project: { budgetSnapshot: unknown } | null = null;
      if (input.projectId) {
        project = (await tx.project.findFirst({
          where: { id: input.projectId },
        })) as { budgetSnapshot: unknown } | null;
        if (!project) {
          throw new NotFoundException({
            message: "Projet introuvable dans l'organisation.",
            i18nKey: "domain.invoicing.project_not_found",
          });
        }
      }

      // D-10 : les saisies de temps appartiennent strictement au projet de la facture (avant toute écriture).
      const ids = input.timeEntryIds ?? [];
      if (ids.length) {
        await this.assertEntriesBelongToProject(tx, input.projectId ?? null, ids);
      }

      // D-09 : le budget d'un projet ne se facture qu'une fois tant qu'aucun avoir ne l'a libéré.
      if (input.budgetLines && input.projectId) {
        await this.assertBudgetNotBilled(tx, orgId, input.projectId);
      }

      // D-09 : la sélection d'acomptes est explicite. Verrou AVANT lecture du reste (C-06), puis refus unique si une
      // référence n'est pas proposable : inconnue, consommée, avoirée, d'un autre projet ou d'une autre org (T-3-18).
      if (depositRefs.length > 0 && input.projectId) {
        await this.assertDepositsAvailable(tx, orgId, input.projectId, depositRefs);
      }

      // TVA réelle (D-06/D-07/D-08, A4) : régime et taux par défaut lus sur l'org. Organization est hors
      // SCOPED_MODELS (pas d'orgId injecté) : filtre par id explicite.
      const org = await tx.organization.findUnique({
        where: { id: orgId },
        select: { vatRegime: true, defaultVatRate: true, defaultOperationCategory: true },
      });
      if (!org) {
        throw new NotFoundException({
          message: "Organisation introuvable.",
          i18nKey: "domain.invoicing.organization_not_found",
        });
      }
      const orgDefaultRate = org.defaultVatRate.toString();

      // 2. Lignes BUDGET + FREE : connues SANS rien réclamer -> construites en amont de la facture.
      const lines: LineCreate[] = [];
      let position = 0;

      // Lignes BUDGET : taux du snapshot du devis (repli taux par défaut org pour les anciens snapshots),
      // 0 hors régime NORMAL.
      if (input.budgetLines && project) {
        const snap = (project.budgetSnapshot ?? {}) as BudgetSnapshotShape;
        for (const l of snap.lines ?? []) {
          lines.push({
            sourceType: InvoiceSource.BUDGET,
            timeEntryId: null,
            description: l.label,
            quantity: l.qty,
            unitPrice: l.unitPrice,
            vatRate: resolveLineVatRate(org.vatRegime, l.vatRate, orgDefaultRate),
            position: position++,
          });
        }
      }

      // Lignes FREE : taux saisi en NORMAL, 0 hors NORMAL (D-20, A4/D-08).
      if (input.freeLines) {
        for (const fl of input.freeLines) {
          lines.push({
            sourceType: InvoiceSource.FREE,
            timeEntryId: null,
            description: fl.description,
            quantity: fl.quantity,
            unitPrice: fl.unitPrice,
            vatRate: resolveLineVatRate(org.vatRegime, fl.vatRate, orgDefaultRate),
            position: position++,
          });
        }
      }

      // 3. Créer la facture D'ABORD (DRAFT, invoiceNumber null) : son id UNIQUE devient le discriminant
      //    collision-safe du lot de temps. orgId est injecté par forOrg (withOrgData) — jamais dans data.
      const invoice = (await tx.invoice.create({
        data: {
          status: InvoiceStatus.DRAFT,
          projectId: input.projectId ?? null,
          clientOrgId: input.clientOrgId ?? null,
          dueDate: input.dueDate ? new Date(input.dueDate) : defaultDueDate(new Date()),
          // D-05 : catégorie par défaut de l'org à la création, modifiable ensuite sur le brouillon.
          operationCategory: org.defaultOperationCategory,
          ...(depositRefs.length > 0 ? { depositSelection: depositRefs } : {}),
          lines: { create: lines },
        } as never,
        include: { lines: true },
      })) as InvoiceRow;

      // 4. Claim atomique POOL (TIME-07). Le filtre `invoicedAt: null` + les verrous de ligne rendent
      //    deux claims concurrents disjoints. On étiquette avec invoice.id (UNIQUE) DANS le même update.
      // ids non vide implique projectId non nul (assertEntriesBelongToProject, plus haut).
      if (ids.length && input.projectId) {
        await tx.timeEntry.updateMany({
          where: { id: { in: ids }, projectId: input.projectId, status: "APPROVED", billable: true, invoicedAt: null },
          data: { invoicedAt: new Date(), invoiceId: invoice.id } as never,
        });

        // Relire UNIQUEMENT les entrées que CETTE facture possède (invoiceId === invoice.id) : une
        // facture concurrente a étiqueté SON lot avec un id DIFFÉRENT -> lots prouvablement disjoints.
        const entries = (await tx.timeEntry.findMany({
          where: { invoiceId: invoice.id },
          orderBy: { createdAt: "asc" },
        })) as ClaimedTimeEntryRow[];

        // Libellé de repli (D-08) : titres lus via la tx forOrg (projets scopés org) ; les tâches sont
        // filtrées par les projectIds déjà scopés -> aucune fuite cross-tenant.
        const projectIds = [...new Set(entries.map((e) => e.projectId))];
        const taskIds = [...new Set(entries.flatMap((e) => (e.taskId ? [e.taskId] : [])))];
        const projects = projectIds.length
          ? ((await tx.project.findMany({
              where: { id: { in: projectIds } },
              select: { id: true, title: true },
            })) as { id: string; title: string }[])
          : [];
        const tasks = taskIds.length
          ? ((await tx.task.findMany({
              where: { id: { in: taskIds }, projectId: { in: projectIds } },
              select: { id: true, title: true },
            })) as { id: string; title: string }[])
          : [];
        const projectTitles = new Map(projects.map((p) => [p.id, p.title]));
        const taskTitles = new Map(tasks.map((t) => [t.id, t.title]));

        const timeLines = entries.map((e) => ({
          invoiceId: invoice.id,
          sourceType: InvoiceSource.TIME,
          timeEntryId: e.id,
          description: timeEntryInvoiceLabel({
            description: e.description,
            projectTitle: projectTitles.get(e.projectId) ?? "",
            taskTitle: e.taskId ? (taskTitles.get(e.taskId) ?? null) : null,
            date: e.date.toISOString(),
          }),
          // quantité = minutes / 60 arrondi 2 décimales via decimal.js — JAMAIS Number().
          quantity: new Decimal(e.durationMinutes).div(60).toDecimalPlaces(TIME_QUANTITY_DECIMALS).toString(),
          unitPrice: e.hourlyRate.toString(),
          vatRate: resolveLineVatRate(org.vatRegime, null, orgDefaultRate),
          position: position++,
        }));

        if (timeLines.length) {
          // InvoiceLine hors SCOPED_MODELS (scoped-via-parent) : createMany direct sans injection orgId.
          await tx.invoiceLine.createMany({ data: timeLines as never });
        }
      }

      // Reprises dérivées de la sélection, après la dernière ligne de base (budget, libres, temps).
      if (depositRefs.length > 0) {
        await syncDepositReprises(tx, orgId, invoice.id);
      }

      const full = (await tx.invoice.findFirst({
        where: { id: invoice.id },
        include: { lines: true },
      })) as InvoiceRow;
      return this.toDto(full);
    });
  }

  // INV-05 — édition d'une facture DRAFT uniquement (assertDraft -> 403 si ISSUED). Remplace les
  // lignes FREE en bloc et met à jour dueDate/clientOrgId. Les lignes BUDGET/TIME (dérivées serveur)
  // et les champs légaux (status/invoiceNumber/snapshots) ne sont jamais patchables ici.
  async updateDraft(orgId: string, id: string, patch: UpdateInvoicePatch): Promise<InvoiceDto> {
    const existing = await forOrg(orgId).invoice.findFirst({ where: { id } });
    if (!existing) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "domain.invoicing.not_found",
      });
    }
    assertDraft(existing as { status: string });
    this.assertDepositDraftEditable(
      existing as { depositPaymentId: string | null; depositSnapshot: DepositSnapshot | null },
      patch,
    );
    const depositRefs = this.normalizePatchDepositRefs(patch.depositRefs, (existing as { projectId: string | null }).projectId);

    return forOrg(orgId).$transaction(async (tx) => {
      // CR-06 : re-contrôle DRAFT sous verrou de ligne. Un issue commité entre la lecture ci-dessus et cette
      // transaction ne doit pas recevoir de nouvelles lignes (vatSnapshot/totaux déjà figés). orgId explicite :
      // le SQL brut n'est pas scopé par forOrg.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Invoice"
        WHERE "id" = ${id} AND "orgId" = ${orgId} AND "status" = 'DRAFT'
        FOR UPDATE`;
      if (locked.length === 0) {
        throw new ForbiddenException({ message: "Facture émise : immuable.", i18nKey: "domain.invoicing.immutable" });
      }

      // CR-03 / D-20 : invariant A4/D-08 (taux 0 hors régime NORMAL) tenu côté serveur, y compris pour un brouillon
      // dont l'org a changé de régime après création. Lecture unique sous verrou, avant toute écriture : le refus
      // lineVatRates est atomique ; les freeLines sont coercées à 0 sans erreur pour qu'un brouillon FRANCHISE s'enregistre.
      let org: { vatRegime: "FRANCHISE" | "NORMAL" | "INTRACOM"; defaultVatRate: { toString(): string } } | null = null;
      if (patch.lineVatRates?.length || patch.freeLines !== undefined) {
        // Organization est hors SCOPED_MODELS : filtre par id explicite (orgId du contexte de session).
        org = await tx.organization.findUnique({
          where: { id: orgId },
          select: { vatRegime: true, defaultVatRate: true },
        });
        if (!org) {
          throw new NotFoundException({
            message: "Organisation introuvable.",
            i18nKey: "domain.invoicing.organization_not_found",
          });
        }
      }
      if (patch.lineVatRates?.length && org && org.vatRegime !== "NORMAL") {
        throw new BadRequestException({
          message: "Le taux de TVA par ligne n'est modifiable qu'en régime de TVA normal.",
          i18nKey: "domain.invoicing.line_vat_rate_normal_only",
        });
      }

      // CR-01 : verrou des acomptes AVANT toute lecture de disponibilité (C-06), puis refus unique. La disponibilité
      // exclut les reprises de ce brouillon, sinon un renvoi de la même sélection se jugerait indisponible.
      if (depositRefs && depositRefs.length > 0) {
        const projectId = (existing as { projectId: string | null }).projectId as string;
        await this.assertDepositsAvailable(tx, orgId, projectId, depositRefs, id);
      }

      const data: Record<string, unknown> = {};
      if (depositRefs) {
        data.depositSelection = depositRefs;
      }
      if (patch.dueDate !== undefined) {
        data.dueDate = patch.dueDate ? new Date(patch.dueDate) : null;
      }
      if (patch.clientOrgId !== undefined) {
        data.clientOrgId = patch.clientOrgId ?? null;
      }
      if (patch.commitmentNumber !== undefined) {
        // D-15 : chaîne vide ou null = effacement (stocké null).
        data.commitmentNumber = patch.commitmentNumber?.trim() ? patch.commitmentNumber.trim() : null;
      }
      Object.assign(data, await this.legalDraftFields(tx, id, patch));
      if (Object.keys(data).length) {
        await tx.invoice.update({ where: { id }, data: data as never });
      }

      let linesChanged = false;
      if (patch.lineVatRates?.length) {
        if ((existing as { depositPaymentId: string | null }).depositPaymentId != null) {
          // Brouillon d'acompte de repli : la ligne est recalculée depuis l'encaissé, pas ajustée ligne à ligne,
          // et les reprises n'ont rien à suivre (une facture d'acompte n'en porte pas).
          await this.correctDepositDraftRate(tx, orgId, id, patch.lineVatRates);
        } else {
          await this.applyLineVatRates(tx, id, patch.lineVatRates);
          linesChanged = true;
        }
      }

      if (patch.freeLines !== undefined) {
        // Remplacement intégral des lignes FREE ; BUDGET/TIME conservées et repositionnées après.
        await tx.invoiceLine.deleteMany({ where: { invoiceId: id, sourceType: InvoiceSource.FREE } });
        const remaining = (await tx.invoiceLine.findMany({
          where: { invoiceId: id },
        })) as { position: number }[];
        let position = remaining.reduce((max, l) => Math.max(max, l.position), -1) + 1;
        if (!org) {
          throw new NotFoundException({
            message: "Organisation introuvable.",
            i18nKey: "domain.invoicing.organization_not_found",
          });
        }
        const freeLines = patch.freeLines.map((fl) => ({
          invoiceId: id,
          sourceType: InvoiceSource.FREE,
          timeEntryId: null,
          description: fl.description,
          quantity: fl.quantity,
          unitPrice: fl.unitPrice,
          vatRate: resolveLineVatRate(org.vatRegime, fl.vatRate, org.defaultVatRate.toString()),
          position: position++,
        }));
        if (freeLines.length) {
          await tx.invoiceLine.createMany({ data: freeLines as never });
        }
        linesChanged = true;
      }

      // Pitfall 13 : les reprises suivent les bases par taux, jamais un verrou de taux qui bloquerait l'utilisateur.
      if (linesChanged || depositRefs !== undefined) {
        await syncDepositReprises(tx, orgId, id);
      }

      const full = (await tx.invoice.findFirst({
        where: { id },
        include: { lines: true },
      })) as InvoiceRow;
      return this.toDto(full);
    });
  }

  // Normalise la sélection d'un PATCH avec les mêmes refus que createDraft. undefined = sélection inchangée.
  private normalizePatchDepositRefs(raw: unknown, projectId: string | null): DepositRef[] | undefined {
    if (raw === undefined) return undefined;
    const refs = normalizeDepositRefs(raw);
    if (refs === null) {
      throw new BadRequestException({
        message: "Références d'acompte invalides.",
        i18nKey: "domain.invoicing.deposit_refs_invalid",
      });
    }
    if (refs.length > 0 && !projectId) {
      throw new BadRequestException({
        message: "Une facture sans projet ne peut reprendre aucun acompte.",
        i18nKey: "domain.invoicing.no_project_no_deposit",
      });
    }
    return refs;
  }

  // D-09 : verrou AVANT lecture du reste (C-06), puis refus unique si une référence n'est pas proposable : inconnue,
  // consommée, avoirée, d'un autre projet ou d'une autre org (T-3-18, T-3-51). Pas d'oracle d'existence.
  private async assertDepositsAvailable(
    tx: OrgTransaction,
    orgId: string,
    projectId: string,
    refs: readonly DepositRef[],
    excludeInvoiceId?: string,
  ): Promise<void> {
    await lockDeposits(tx, orgId, refs);
    const available = new Set(
      (await listProjectDeposits(tx, orgId, projectId, excludeInvoiceId ? { excludeInvoiceId } : undefined)).map(
        (d) => `${d.ref.kind}:${d.ref.id}`,
      ),
    );
    if (refs.some((ref) => !available.has(`${ref.kind}:${ref.id}`))) {
      throw new ConflictException({
        message: "Un acompte sélectionné n'est plus disponible.",
        i18nKey: "domain.invoicing.deposit_unavailable",
        code: INVOICE_ERROR_CODE.DEPOSIT_UNAVAILABLE,
      });
    }
  }

  // D-06 / T-3-13 : le brouillon d'une facture d'acompte porte un montant issu d'un paiement encaissé. Seul le client
  // rattaché se complète ; toute autre clé du patch est refusée, côté service et indépendamment du front.
  // D-06 révisée le 2026-11-20 (G-03-10) : seule exception, `lineVatRates` sur un brouillon au taux par défaut
  // (`depositSnapshot.rateFallback`, budget illisible). Le montant ne vient jamais de la requête.
  private assertDepositDraftEditable(
    existing: { depositPaymentId: string | null; depositSnapshot: DepositSnapshot | null },
    patch: UpdateInvoicePatch,
  ): void {
    if (existing.depositPaymentId == null) return;
    const rateEditable = existing.depositSnapshot?.rateFallback === true;
    const touchesLockedField = Object.entries(patch).some(
      ([key, value]) =>
        value !== undefined && key !== "clientOrgId" && !(rateEditable && key === "lineVatRates"),
    );
    if (touchesLockedField) throw this.depositDraftLocked();
  }

  // G-03-10 : change le taux d'un brouillon d'acompte de repli. Appelée sous le verrou DRAFT de updateDraft, en
  // régime NORMAL. Une seule entrée, visant l'unique ligne DEPOSIT du brouillon, avec un taux de la liste fermée.
  // La ligne est recalculée par la règle D-23 de la création, depuis `collectedCents` du snapshot relu en base :
  // aucun montant ne vient de la requête (T-3-64).
  private async correctDepositDraftRate(
    tx: OrgTransaction,
    orgId: string,
    id: string,
    rates: InvoiceLineVatRateInput[],
  ): Promise<void> {
    const invalid = (): BadRequestException =>
      new BadRequestException({ message: DEPOSIT_RATE_INVALID, i18nKey: "domain.invoicing.deposit_rate_invalid" });
    const [entry] = rates;
    if (rates.length !== 1 || !DEPOSIT_RATE_CHOICES.includes(entry.vatRate)) throw invalid();

    const draft = (await tx.invoice.findFirst({
      where: { id },
      select: { projectId: true, depositSnapshot: true, lines: { select: { id: true, sourceType: true } } },
    })) as {
      projectId: string | null;
      depositSnapshot: DepositSnapshot | null;
      lines: { id: string; sourceType: string }[];
    } | null;
    const snapshot = draft?.depositSnapshot ?? null;
    const depositLines = draft?.lines.filter((l) => l.sourceType === InvoiceSource.DEPOSIT) ?? [];
    if (!draft || snapshot?.rateFallback !== true || depositLines.length !== 1 || depositLines[0].id !== entry.lineId) {
      throw invalid();
    }
    const project = draft.projectId
      ? ((await tx.project.findFirst({ where: { id: draft.projectId }, select: { title: true } })) as {
          title: string;
        } | null)
      : null;
    if (!project) throw invalid();

    // Langue de l'organisation : le brouillon de repli est régénéré maintenant (I18N-01). Organization est hors
    // SCOPED_MODELS : filtre par id explicite.
    const org = await tx.organization.findUnique({ where: { id: orgId }, select: { defaultLocale: true } });
    const locale = depositLabelLocale(org?.defaultLocale);
    const breakdown = buildDepositInvoiceLines({
      amountCents: snapshot.collectedCents,
      groups: depositRateGroups([], entry.vatRate),
      regime: "NORMAL",
      label: (vatRate) => depositLineLabel(project.title, "NORMAL", vatRate, locale),
    });
    if (breakdown.lines.length === 0) throw invalid();

    await tx.invoiceLine.deleteMany({ where: { invoiceId: id, sourceType: InvoiceSource.DEPOSIT } });
    await tx.invoiceLine.createMany({
      data: breakdown.lines.map((line, position) => ({
        invoiceId: id,
        sourceType: InvoiceSource.DEPOSIT,
        description: line.description,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        vatRate: line.vatRate,
        position,
      })) as never,
    });
    await tx.invoice.update({
      where: { id },
      data: { depositSnapshot: { ...snapshot, gapCents: breakdown.gapCents } } as never,
    });
  }

  private depositDraftLocked(): ForbiddenException {
    return new ForbiddenException({
      message: "Brouillon d'acompte verrouillé.",
      i18nKey: "domain.invoicing.deposit_draft_locked",
      code: INVOICE_ERROR_CODE.DEPOSIT_DRAFT_LOCKED,
    });
  }

  // D-05/D-12 : catégorie d'opération et adresse de livraison d'un brouillon (appelée sous le verrou DRAFT).
  // Une prestation de services n'a pas d'adresse de livraison : elle est effacée dès que la catégorie finale
  // est SERVICES, jamais d'adresse orpheline. L'adresse est reconstruite champ par champ (pas l'instance DTO).
  private async legalDraftFields(
    tx: OrgTransaction,
    id: string,
    patch: UpdateInvoicePatch,
  ): Promise<Record<string, unknown>> {
    if (patch.operationCategory === undefined && patch.deliveryAddress === undefined) {
      return {};
    }
    if ((patch.operationCategory as unknown) === null) {
      throw new BadRequestException({
        message: "La catégorie d'opération ne peut pas être vide.",
        i18nKey: "domain.invoicing.operation_category_required",
      });
    }
    const address = patch.deliveryAddress === undefined || patch.deliveryAddress === null
      ? null
      : this.rebuildDeliveryAddress(patch.deliveryAddress);
    const current = (await tx.invoice.findFirst({
      where: { id },
      select: { operationCategory: true },
    })) as { operationCategory: string | null } | null;
    const category = patch.operationCategory ?? current?.operationCategory ?? null;

    const fields: Record<string, unknown> = {};
    if (patch.operationCategory !== undefined) {
      fields.operationCategory = patch.operationCategory;
    }
    if (category === "SERVICES" || patch.deliveryAddress === null) {
      fields.deliveryAddress = DbNull;
    } else if (address) {
      fields.deliveryAddress = address;
    }
    return fields;
  }

  // Défense en profondeur (BR-57) : objet non tableau dont les 4 champs sont des chaînes non vides.
  private rebuildDeliveryAddress(raw: unknown): DeliveryAddress {
    const source = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const { street, postalCode, city, country } = source;
    for (const value of [street, postalCode, city, country]) {
      if (typeof value !== "string" || value.trim() === "") {
        throw new BadRequestException({
          message: "L'adresse de livraison doit comporter rue, code postal, ville et pays.",
          i18nKey: "domain.invoicing.delivery_address_incomplete",
        });
      }
    }
    return { street, postalCode, city, country } as DeliveryAddress;
  }

  // D-10 : refuse (400) toute saisie d'un autre projet que celui de la facture, et toute saisie sur une facture
  // sans projet. findMany est scopé forOrg : un id inconnu ou d'une autre org n'est pas retourné, donc ignoré
  // silencieusement (aucun oracle d'existence cross-tenant). Les saisies déjà réclamées restent un skip POOL.
  private async assertEntriesBelongToProject(
    tx: OrgTransaction,
    projectId: string | null,
    timeEntryIds: string[],
  ): Promise<void> {
    if (!projectId) {
      throw new BadRequestException({
        message: "Une facture sans projet ne peut contenir aucune saisie de temps.",
        i18nKey: "domain.invoicing.no_project_no_time",
      });
    }
    const entries = await tx.timeEntry.findMany({
      where: { id: { in: timeEntryIds } },
      select: { id: true, projectId: true },
    });
    if (entries.some((e) => e.projectId !== projectId)) {
      throw new BadRequestException({
        message: "Certaines saisies n'appartiennent pas au projet de la facture.",
        i18nKey: "domain.invoicing.entries_not_in_project",
      });
    }
  }

  // D-09 : verrou de ligne Project (sérialise deux créations budget concurrentes ; orgId explicite, le SQL
  // brut n'est pas scopé par forOrg) puis 409 si une facture INVOICE non annulée porte déjà des lignes
  // BUDGET. docType INVOICE obligatoire : les lignes miroir BUDGET d'un avoir ne comptent pas (Pitfall 1).
  private async assertBudgetNotBilled(tx: OrgTransaction, orgId: string, projectId: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "Project"
      WHERE "id" = ${projectId} AND "orgId" = ${orgId}
      FOR UPDATE`;
    const existing = await tx.invoice.findFirst({
      where: {
        projectId,
        docType: InvoiceDocType.INVOICE,
        status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED, InvoiceStatus.PAID] },
        lines: { some: { sourceType: InvoiceSource.BUDGET } },
        creditNotes: { none: {} },
      },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException({
        message: "Le budget du projet est déjà facturé.",
        i18nKey: "domain.invoicing.budget_already_billed",
        code: INVOICE_ERROR_CODE.BUDGET_ALREADY_BILLED,
        invoiceId: existing.id,
      });
    }
  }

  // D-07 : taux par ligne BUDGET/TIME d'un brouillon (appelé sous le verrou DRAFT d'updateDraft).
  // Une ligne de reprise (DEPOSIT) est dérivée et jamais modifiable. Forme héritée d'avant la phase 3 : une ligne
  // de déduction BUDGET à quantité < 0 sans lien n'est jamais modifiable non plus, et tant qu'elle existe les
  // lignes BUDGET sont verrouillées (Pitfall 11). Les lignes d'une autre facture ne sont pas trouvées, donc ignorées.
  private async applyLineVatRates(
    tx: OrgTransaction,
    invoiceId: string,
    rates: InvoiceLineVatRateInput[],
  ): Promise<void> {
    const targeted = await tx.invoiceLine.findMany({
      where: { id: { in: rates.map((r) => r.lineId) }, invoiceId },
      select: { id: true, sourceType: true, quantity: true },
    });
    if (targeted.some((l) => l.sourceType === InvoiceSource.DEPOSIT)) {
      throw new BadRequestException({
        message: "Le taux d'une ligne de reprise d'acompte n'est pas modifiable.",
        i18nKey: "domain.invoicing.deposit_line_rate_locked",
      });
    }
    const isDeduction = (l: { sourceType: string; quantity: { toString(): string } }): boolean =>
      l.sourceType === InvoiceSource.BUDGET && new Decimal(l.quantity.toString()).lt(0);

    if (targeted.some(isDeduction)) {
      throw new BadRequestException({
        message: "Le taux d'une ligne de déduction d'acompte n'est pas modifiable.",
        i18nKey: "domain.invoicing.deposit_deduction_rate_locked",
      });
    }
    if (targeted.some((l) => l.sourceType === InvoiceSource.BUDGET)) {
      const deductions = await tx.invoiceLine.count({
        where: { invoiceId, sourceType: InvoiceSource.BUDGET, quantity: { lt: 0 } },
      });
      if (deductions > 0) {
        throw new BadRequestException({
          message: "Le taux des lignes budget est verrouillé : des acomptes déduits en dépendent.",
          i18nKey: "domain.invoicing.budget_lines_rate_locked",
        });
      }
    }

    for (const r of rates) {
      // Les lignes FREE passent par freeLines.
      await tx.invoiceLine.updateMany({
        where: { id: r.lineId, invoiceId, sourceType: { in: [InvoiceSource.BUDGET, InvoiceSource.TIME] } },
        data: { vatRate: r.vatRate },
      });
    }
  }

  // D-09 : acomptes proposables à la reprise sur une facture du projet (reste par taux, avoirs et brouillons déduits).
  async listAvailableDeposits(orgId: string, projectId: string): Promise<AvailableDepositDto[]> {
    return forOrg(orgId).$transaction(async (tx) => {
      // Projet inconnu ou d'une autre org : liste vide, comme le pool de temps facturable (T-3-26).
      const project = await tx.project.findFirst({ where: { id: projectId }, select: { id: true } });
      if (!project) return [];
      return listProjectDeposits(tx, orgId, projectId);
    });
  }

  // INV-05 / Pitfall 3 / CR-03 — suppression d'une facture DRAFT uniquement.
  // Tout se passe dans UNE transaction. La garde de statut est dans le WHERE de deleteMany : une
  // émission concurrente tient le verrou de ligne ; en READ COMMITTED le WHERE est réévalué après
  // son commit -> count 0 -> ForbiddenException -> rollback du relâchement des verrous.
  // ORDRE imposé par la FK TimeEntry.invoiceId (onDelete: SetNull) : relâcher les verrous AVANT de
  // supprimer, sinon la FK efface invoiceId, l'updateMany ne trouve plus rien et invoicedAt reste
  // posé (saisies définitivement non-facturables).
  async deleteDraft(orgId: string, id: string): Promise<void> {
    await forOrg(orgId).$transaction(async (tx) => {
      const existing = await tx.invoice.findFirst({ where: { id } });
      if (!existing) {
        throw new NotFoundException({
          message: "Facture introuvable dans l'organisation.",
          i18nKey: "domain.invoicing.not_found",
        });
      }
      assertDraft(existing as { status: string });
      if ((existing as { depositPaymentId: string | null }).depositPaymentId != null) {
        throw this.depositDraftLocked();
      }

      await tx.timeEntry.updateMany({
        where: { invoiceId: id },
        data: { invoicedAt: null, invoiceId: null } as never,
      });
      const res = await tx.invoice.deleteMany({ where: { id, status: InvoiceStatus.DRAFT } });
      if (res.count === 0) {
        throw new ForbiddenException({
          message: "Seule une facture brouillon peut être supprimée.",
          i18nKey: "domain.invoicing.only_draft_deletable",
        });
      }
    });
  }

  // Map ligne brute -> DTO : Decimal -> string (Pitfall 2, précision monétaire).
  private toLineDto(l: InvoiceLineRow): InvoiceLineDto {
    return {
      id: l.id,
      sourceType: l.sourceType,
      timeEntryId: l.timeEntryId ?? null,
      description: l.description,
      quantity: l.quantity.toString(),
      unitPrice: l.unitPrice.toString(),
      vatRate: l.vatRate.toString(),
      position: l.position,
    };
  }

  // Map facture brute -> DTO au boundary : Decimal -> string, dates -> ISO, overdue DÉRIVÉ (jamais stocké).
  private toDto(inv: InvoiceRow): InvoiceDto {
    const overdue =
      inv.status === InvoiceStatus.ISSUED &&
      inv.dueDate != null &&
      inv.dueDate.getTime() < Date.now();

    return {
      id: inv.id,
      orgId: inv.orgId,
      projectId: inv.projectId ?? null,
      clientOrgId: inv.clientOrgId ?? null,
      docType: inv.docType as InvoiceDto["docType"],
      series: inv.series as InvoiceDto["series"],
      status: inv.status as InvoiceDto["status"],
      invoiceNumber: inv.invoiceNumber ?? null,
      issuedAt: inv.issuedAt != null ? inv.issuedAt.toISOString() : null,
      dueDate: inv.dueDate != null ? inv.dueDate.toISOString() : null,
      correctedInvoiceId: inv.correctedInvoiceId ?? null,
      vatSnapshot: (inv.vatSnapshot as VatTotals | null) ?? null,
      sellerSnapshot: inv.sellerSnapshot ?? null,
      buyerSnapshot: inv.buyerSnapshot ?? null,
      htTotal: inv.htTotal != null ? inv.htTotal.toString() : null,
      vatTotal: inv.vatTotal != null ? inv.vatTotal.toString() : null,
      ttcTotal: inv.ttcTotal != null ? inv.ttcTotal.toString() : null,
      currency: inv.currency,
      facturxStatus: inv.facturxStatus ?? null,
      facturxError: inv.facturxError ?? null,
      paidAt: inv.paidAt != null ? inv.paidAt.toISOString() : null,
      lastReminderAt: inv.lastReminderAt != null ? inv.lastReminderAt.toISOString() : null,
      reminderCount: inv.reminderCount,
      depositPaymentId: inv.depositPaymentId ?? null,
      depositSnapshot: (inv.depositSnapshot as DepositSnapshot | null) ?? null,
      priorInvoiceRefs: (inv.priorInvoiceRefs as PriorInvoiceRef[] | null) ?? [],
      depositEmailStatus: (inv.depositEmailStatus as DepositEmailStatus | null) ?? null,
      depositEmailAt: inv.depositEmailAt != null ? inv.depositEmailAt.toISOString() : null,
      operationCategory: (inv.operationCategory as OperationCategory | null) ?? null,
      deliveryAddress: (inv.deliveryAddress as DeliveryAddress | null) ?? null,
      commitmentNumber: inv.commitmentNumber ?? null,
      overdue,
      lines: [...inv.lines].sort((a, b) => a.position - b.position).map((l) => this.toLineDto(l)),
      createdAt: inv.createdAt.toISOString(),
      updatedAt: inv.updatedAt.toISOString(),
    };
  }
}
