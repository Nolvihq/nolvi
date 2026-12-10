import { ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { BankingService } from "@nolvi/banking";
import {
  BankTransactionStatus,
  InvoicePaymentMethod,
  parisToday,
  type BankTransactionDto,
} from "@nolvi/shared";
import { InvoicePayService } from "../invoices/invoice-pay.service";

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
  ) {}

  /**
   * Valide un crédit SUGGESTED. Ordre : facture payée d'abord (le verrou de ligne de la facture rend la validation
   * idempotente : un double clic ou deux crédits pour une facture donnent un 409 au perdant), puis annulation des
   * paiements en attente, puis crédit CONFIRMED. Si le processus s'arrête entre la deuxième et la troisième étape, la
   * facture est PAYÉE et le crédit reste SUGGESTED : la lecture le montre comme « facture déjà payée ».
   */
  async confirm(
    orgId: string,
    userId: string,
    transactionId: string,
    chosenInvoiceId?: string,
  ): Promise<BankTransactionDto> {
    const transaction = await this.banking.getTransaction(orgId, transactionId);
    if (transaction === null) {
      throw new NotFoundException({
        message: "Transaction bancaire introuvable.",
        i18nKey: "banking.transactions.not_found",
      });
    }
    const invoiceId = transaction.invoice?.id;
    // Cette étape ne valide que la suggestion enregistrée : une facture choisie autre que la suggestion est refusée.
    if (
      transaction.status !== BankTransactionStatus.SUGGESTED ||
      invoiceId === undefined ||
      (chosenInvoiceId !== undefined && chosenInvoiceId !== invoiceId)
    ) {
      throw this.notConfirmable();
    }

    // Un jour de valeur futur (relevé daté d'après aujourd'hui) est ramené à aujourd'hui : sinon le service de paiement
    // refuserait la date.
    const today = parisToday(new Date());
    const paidAt = transaction.valueDate < today ? transaction.valueDate : today;
    await this.invoicePay.markInvoicePaidManually(orgId, invoiceId, { paidAt, method: InvoicePaymentMethod.TRANSFER });
    await this.invoicePay.cancelPendingPayments(orgId, invoiceId);
    const confirmed = await this.banking.markConfirmed(orgId, transactionId, invoiceId, userId);
    this.logger.log(`Crédit validé org=${orgId} transaction=${transactionId} facture=${invoiceId} appliqué=${confirmed}`);

    const reloaded = await this.banking.getTransaction(orgId, transactionId);
    if (reloaded === null) {
      throw new NotFoundException({
        message: "Transaction bancaire introuvable.",
        i18nKey: "banking.transactions.not_found",
      });
    }
    return reloaded;
  }

  private notConfirmable(): ConflictException {
    return new ConflictException({
      message: "Ce crédit ne peut pas être confirmé dans son état actuel.",
      i18nKey: "banking.transactions.not_confirmable",
    });
  }
}
