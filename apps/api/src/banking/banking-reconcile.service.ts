import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { forOrg } from "@nolvi/db";
import { BankingService } from "@nolvi/banking";
import {
  BankMatchKind,
  BankTransactionStatus,
  InvoicePaymentMethod,
  parisToday,
  toCents,
  type BankConfirmBatchResultDto,
  type BankConfirmItemResultDto,
  type BankTransactionDto,
} from "@nolvi/shared";
import { I18nService } from "nestjs-i18n";
import type { ApiLocale } from "../i18n/locale";
import { translateExceptionBody, type I18nErrorBody } from "../i18n/translate-exception";
import { InvoicePayService, type BaseTransaction } from "../invoices/invoice-pay.service";

// Validation d'un crédit rapproché : la facture est marquée payée par virement par le chemin « marquer payée » existant
// (verrou de ligne, refus, avis de recouvrement 212), puis le crédit passe à CONFIRMED. Ce service n'appelle jamais le
// service d'avis de recouvrement : il part tout seul dans markInvoicePaidManually.
@Injectable()
export class BankingReconcileService {
  private readonly logger = new Logger(BankingReconcileService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(InvoicePayService) private readonly invoicePay: InvoicePayService,
    @Inject(BankingService) private readonly banking: BankingService,
    @Inject(I18nService) private readonly i18n: I18nService,
  ) {}

  /**
   * Valide un crédit ouvert contre la facture proposée, ou contre la facture choisie par l'owner (obligatoire pour un
   * crédit non rapproché). Un crédit à vérifier (REVIEW) se valide ici, jamais en lot : c'est une action explicite de
   * l'owner. Le crédit est réservé CONFIRMED dans la transaction qui paie la facture (verrou de ligne de la facture +
   * mise à jour conditionnelle du crédit) : un double clic, deux crédits pour une facture ou un crédit pour deux
   * factures donnent un 409 au perdant, qui ne paie rien. Les paiements carte en attente sont annulés ensuite.
   */
  async confirm(
    orgId: string,
    userId: string,
    transactionId: string,
    chosenInvoiceId?: string,
  ): Promise<BankTransactionDto> {
    const transaction = await this.loadTransaction(orgId, transactionId);
    await this.settle(orgId, userId, transaction, chosenInvoiceId);
    return this.loadTransaction(orgId, transactionId);
  }

  /** Passe un crédit à traiter à IGNORED. 409 si le crédit est déjà validé ou ignoré. */
  async ignore(orgId: string, userId: string, transactionId: string): Promise<BankTransactionDto> {
    await this.loadTransaction(orgId, transactionId);
    const ignored = await this.banking.markIgnored(orgId, transactionId, userId);
    if (!ignored) {
      throw new ConflictException({
        message: "Ce crédit ne peut pas être ignoré dans son état actuel.",
        i18nKey: "banking.transactions.not_ignorable",
      });
    }
    this.logger.log(`Crédit ignoré org=${orgId} transaction=${transactionId}`);
    return this.loadTransaction(orgId, transactionId);
  }

  /**
   * Valide en un clic les correspondances sûres : seul un crédit SUGGESTED de nature SAFE est pris, contre sa facture
   * enregistrée, jamais une facture choisie. Un crédit refusé (introuvable, pas sûr, facture réglée entre-temps...)
   * ressort avec sa raison traduite dans la langue de la requête (le filtre global ne traduit pas un corps 200) ; les
   * validations précédentes restent acquises : chacune est atomique. Séquentiel : le verrou de ligne de la facture
   * sérialise de toute façon, des appels parallèles n'ajouteraient que de la contention.
   */
  async confirmBatch(
    orgId: string,
    userId: string,
    ids: readonly string[],
    lang: ApiLocale,
  ): Promise<BankConfirmBatchResultDto> {
    const results: BankConfirmItemResultDto[] = [];
    let confirmed = 0;
    for (const id of ids) {
      try {
        const transaction = await this.loadTransaction(orgId, id);
        if (transaction.status !== BankTransactionStatus.SUGGESTED || transaction.matchKind !== BankMatchKind.SAFE) {
          throw new ConflictException({
            message: "Seules les correspondances sûres peuvent être validées en lot.",
            i18nKey: "banking.transactions.not_safe",
          });
        }
        const invoiceId = await this.settle(orgId, userId, transaction);
        results.push({ id, ok: true, invoiceId });
        confirmed += 1;
      } catch (error) {
        const refusal = this.refusalOf(id, error, lang);
        if (refusal === null) {
          this.logger.error(`Validation en lot interrompue org=${orgId} transaction=${id} validés=${confirmed}`);
          throw error;
        }
        results.push(refusal);
      }
    }
    return { results, confirmed, failed: results.length - confirmed };
  }

  // Applique la validation d'un crédit déjà lu et renvoie l'id de la facture payée.
  private async settle(
    orgId: string,
    userId: string,
    transaction: BankTransactionDto,
    chosenInvoiceId?: string,
  ): Promise<string> {
    if (
      transaction.status !== BankTransactionStatus.SUGGESTED &&
      transaction.status !== BankTransactionStatus.UNMATCHED
    ) {
      throw this.notConfirmable();
    }
    const targetId = chosenInvoiceId ?? transaction.invoice?.id;
    if (targetId === undefined) {
      throw new BadRequestException({
        message: "Choisissez la facture à marquer payée.",
        i18nKey: "banking.transactions.invoice_required",
      });
    }
    const acceptedGapCents =
      chosenInvoiceId === undefined ? null : await this.assertChosenInvoice(orgId, chosenInvoiceId, transaction);

    // Un jour de valeur futur (relevé daté d'après aujourd'hui) est ramené à aujourd'hui : sinon le service de paiement
    // refuserait la date. Un jour de valeur avant l'émission reste refusé par ce service (paid_date_before_issue).
    const today = parisToday(new Date());
    const paidAt = transaction.valueDate < today ? transaction.valueDate : today;
    // Le crédit est réservé (CONFIRMED) dans la transaction qui paie la facture, sous le verrou de celle-ci : un second
    // appel sur le même crédit attend la fin du premier, ne trouve plus le crédit ouvert et échoue en 409 sans rien payer.
    await this.invoicePay.markInvoicePaidManually(
      orgId,
      targetId,
      { paidAt, method: InvoicePaymentMethod.TRANSFER },
      (tx) => this.claimCredit(tx, orgId, userId, transaction, targetId, chosenInvoiceId !== undefined),
    );
    await this.invoicePay.cancelPendingPayments(orgId, targetId);
    this.logger.log(`Crédit validé org=${orgId} transaction=${transaction.id} facture=${targetId}`);
    if (acceptedGapCents !== null && acceptedGapCents !== 0) {
      this.logger.log(
        `Écart accepté org=${orgId} transaction=${transaction.id} facture=${targetId} écart=${acceptedGapCents} centimes`,
      );
    }
    return targetId;
  }

  // Passe le crédit à CONFIRMED par une mise à jour conditionnelle : une seule ligne modifiée ou 409. Le SQL passe par le
  // client de la transaction de paiement, avec l'orgId explicite dans le where. Sans facture choisie, la validation repose
  // sur la proposition lue (facture et nature, SAFE ou REVIEW) : si un import l'a changée entre la lecture et ici, la
  // réservation échoue au lieu de payer une facture qui n'est plus celle que l'owner a vue. Une facture choisie par
  // l'owner ne dépend d'aucune proposition : seul le statut ouvert compte.
  private async claimCredit(
    tx: BaseTransaction,
    orgId: string,
    userId: string,
    read: BankTransactionDto,
    invoiceId: string,
    isChosen: boolean,
  ): Promise<void> {
    const readProposal = isChosen ? {} : { status: BankTransactionStatus.SUGGESTED, invoiceId, matchKind: read.matchKind };
    const claimed = await tx.bankTransaction.updateMany({
      where: {
        id: read.id,
        orgId,
        status: { in: [BankTransactionStatus.SUGGESTED, BankTransactionStatus.UNMATCHED] },
        ...readProposal,
      },
      data: { status: BankTransactionStatus.CONFIRMED, invoiceId, decidedById: userId, decidedAt: new Date() },
    });
    if (claimed.count !== 1) throw this.notConfirmable();
  }

  // La facture choisie est relue dans l'org (jamais un id étranger) et doit être dans la devise du crédit. Un écart de
  // montant n'est pas un refus : l'owner a choisi la facture, c'est une décision du plan. L'écart signé (crédit moins
  // facture, en centimes, null sans total) est renvoyé pour être journalisé après le paiement, jamais avec un libellé
  // ni un payeur.
  private async assertChosenInvoice(
    orgId: string,
    invoiceId: string,
    transaction: BankTransactionDto,
  ): Promise<number | null> {
    const invoice = await forOrg(orgId).invoice.findFirst({
      where: { id: invoiceId, orgId },
      select: { currency: true, ttcTotal: true },
    });
    if (invoice === null) {
      throw new NotFoundException({ message: "Facture introuvable.", i18nKey: "banking.transactions.invoice_not_found" });
    }
    if (invoice.currency !== transaction.currency) {
      throw new ConflictException({
        message: "La devise du crédit ne correspond pas à celle de la facture.",
        i18nKey: "banking.transactions.currency_mismatch",
      });
    }
    return invoice.ttcTotal === null ? null : toCents(transaction.amount) - toCents(invoice.ttcTotal.toString());
  }

  private async loadTransaction(orgId: string, transactionId: string): Promise<BankTransactionDto> {
    const transaction = await this.banking.getTransaction(orgId, transactionId);
    if (transaction === null) {
      throw new NotFoundException({
        message: "Transaction bancaire introuvable.",
        i18nKey: "banking.transactions.not_found",
      });
    }
    return transaction;
  }

  // Un refus métier (exception HTTP portant une clé de catalogue) devient un élément en échec ; toute autre erreur est
  // inattendue : null, l'appelant la journalise et la relance.
  private refusalOf(id: string, error: unknown, lang: ApiLocale): BankConfirmItemResultDto | null {
    if (!(error instanceof HttpException)) return null;
    const body = error.getResponse();
    if (typeof body !== "object" || body === null) return null;
    const { i18nKey } = body as Partial<I18nErrorBody>;
    if (typeof i18nKey !== "string") return null;
    // L'index de I18nErrorBody rend `message` indéfini côté type après Omit : le texte traduit est relu comme chaîne.
    const { message } = translateExceptionBody(this.i18n, body as I18nErrorBody, lang);
    return { id, ok: false, errorKey: i18nKey, message: String(message) };
  }

  private notConfirmable(): ConflictException {
    return new ConflictException({
      message: "Ce crédit ne peut pas être confirmé dans son état actuel.",
      i18nKey: "banking.transactions.not_confirmable",
    });
  }
}
