import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { formatLoggedError } from "@kessel/auth";
import { basePrisma } from "@kessel/db";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { InvoiceEmailService } from "./invoice-email.service";

const LOCK_KEY = "deposit-email-sweep";
const MS_PER_MINUTE = 60_000;

// Âge au-delà duquel un e-mail d'acompte resté PENDING est tenu pour perdu. La réservation de l'envoi
// (DEPOSIT_DELIVERY_CLAIM_MS, 10 min) est plus courte : une livraison vivante est finie ou reprise avant ce seuil.
export const DEPOSIT_EMAIL_STALE_MINUTES = 15;
// Borne par passage : le balayage ne charge jamais plus de lignes que cela (T-07.1-19-03).
export const DEPOSIT_EMAIL_SWEEP_BATCH = 100;

// 07.1-19 R3 : un arrêt du processus entre la réservation de l'envoi et l'écriture du statut laisse
// depositEmailStatus à PENDING sans issue (Stripe a déjà reçu son 200 et ne rejoue pas). Ce balayage passe ces
// lignes périmées à FAILED : la fiche affiche alors l'avis d'échec et le renvoi existants. Aucune migration.
//
// Âge : depositEmailAt (posé par la réservation de l'envoi), à défaut updatedAt (statut PENDING posé à l'émission,
// arrêt avant toute réservation). Toutes les 10 minutes sous verrou consultatif : une seule instance balaie ; un
// second passage ne change rien (FAILED n'est plus PENDING).
@Injectable()
export class DepositEmailSweepJob {
  private readonly logger = new Logger(DepositEmailSweepJob.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(InvoiceEmailService) private readonly email: InvoiceEmailService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
  ) {}

  // Ne lève jamais (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("*/10 * * * *", { name: LOCK_KEY, timeZone: "Europe/Paris", waitForCompletion: true })
  async run(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive(LOCK_KEY, () => this.sweep());
      if (outcome.ran && outcome.result > 0) {
        this.logger.warn(`${outcome.result} e-mail(s) d'acompte resté(s) en attente passé(s) en échec`);
      }
    } catch (error: unknown) {
      this.logger.error(`Balayage des e-mails d'acompte en échec (${formatLoggedError(error)})`);
    }
  }

  /** Passe en FAILED les e-mails d'acompte PENDING périmés (au plus DEPOSIT_EMAIL_SWEEP_BATCH). Retourne leur nombre. */
  async sweep(now: Date = new Date()): Promise<number> {
    const staleBefore = new Date(now.getTime() - DEPOSIT_EMAIL_STALE_MINUTES * MS_PER_MINUTE);
    // basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : lecture inter-org
    // BORNÉE (lot, statut PENDING périmé) ; chaque écriture repasse par forOrg(orgId) via recordFailedDelivery.
    const stale = await basePrisma.invoice.findMany({
      where: {
        depositEmailStatus: "PENDING",
        OR: [{ depositEmailAt: { lt: staleBefore } }, { depositEmailAt: null, updatedAt: { lt: staleBefore } }],
      },
      select: { id: true, orgId: true },
      orderBy: { updatedAt: "asc" },
      take: DEPOSIT_EMAIL_SWEEP_BATCH,
    });
    let swept = 0;
    for (const invoice of stale) {
      // Écriture conditionnelle à PENDING (WR-01) : on ne compte que les vraies transitions.
      if (await this.email.recordFailedDelivery(invoice.orgId, invoice.id)) swept += 1;
    }
    return swept;
  }
}
