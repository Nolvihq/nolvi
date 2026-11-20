import type { APIRequestContext } from "@playwright/test";
import { createClientOrg, createProject, uniqueTitle, type ProjectRef } from "./composition-data";
import { payDeposit } from "./harness";

// Données du plan 03-14 : un acompte encaissé, produit par le code réel de l'orchestrateur (route pay-deposit du
// harnais, même chemin que le webhook), sans réseau Stripe. L'identité du client pilote la suite : complète, la
// facture d'acompte est émise et envoyée d'office ; incomplète, elle reste en brouillon (D-02, D-04).

const DEFAULT_BUDGET_UNIT_PRICE = 100;
const DEFAULT_AMOUNT_CENTS = 6_000;

export interface SeedPaidDepositOptions {
  title?: string;
  /** Prix unitaire HT de l'unique ligne du budget (défaut 100). */
  budgetUnitPrice?: number;
  /** Encaissé TTC en centimes (défaut 6 000 = 60,00 €). */
  amountCents?: number;
  /** Client sans SIREN ni adresse : la facture d'acompte reste en brouillon sans numéro. */
  incompleteIdentity?: boolean;
  /** Budget du projet rendu illisible avant l'encaissement : brouillon d'acompte de repli (G-03-10). */
  unreadableBudget?: boolean;
}

export interface SeededDeposit {
  project: ProjectRef;
  paymentId: string;
  /** Facture d'acompte (émise ou brouillon) ; null si le serveur n'en a créé aucune. */
  invoiceId: string | null;
  /** Client incomplet créé pour l'occasion ; undefined avec le client du seed. */
  incompleteClient?: { id: string; name: string };
}

export async function seedPaidDeposit(owner: APIRequestContext, options: SeedPaidDepositOptions = {}): Promise<SeededDeposit> {
  const incompleteClient = options.incompleteIdentity ? await createClientOrg(owner, uniqueTitle("Client incomplet")) : undefined;
  const project = await createProject(owner, {
    title: options.title ?? uniqueTitle("Acompte encaissé"),
    budgetUnitPrice: options.budgetUnitPrice ?? DEFAULT_BUDGET_UNIT_PRICE,
    hourlyRate: "80.00",
    clientOrgId: incompleteClient?.id,
  });
  const { paymentId, invoiceId } = await payDeposit(
    project.id,
    options.amountCents ?? DEFAULT_AMOUNT_CENTS,
    options.unreadableBudget ?? false,
  );
  return { project, paymentId, invoiceId, incompleteClient };
}
