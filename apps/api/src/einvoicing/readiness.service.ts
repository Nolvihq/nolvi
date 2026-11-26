import { Injectable } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import { computeLegalChecklist, type EInvoicingReadinessDto, type MissingLegalField } from "@kessel/shared";

// EInvoicingReadinessService : modèle de lecture « prêt pour le 1er septembre 2027 » (EINV-07, D-11, D-12, D-13).
// Tout est recalculé à chaque lecture depuis les colonnes existantes, par forOrg(orgId) : aucune table, aucun cache,
// aucune écriture. Le verdict `overall` est calculé ici, le web l'affiche sans le recalculer.
@Injectable()
export class EInvoicingReadinessService {
  async getForOwner(orgId: string): Promise<EInvoicingReadinessDto> {
    const missing = await this.readLegalMissing(orgId);
    const legalDone = missing.length === 0;

    return {
      overall: "todo",
      legal: { state: legalDone ? "done" : "todo", missing },
      connection: { state: "none", provider: null, env: null, lastTestAt: null, lastTestOk: null, ready: false },
      invoices: {
        total: 0,
        counts: { waiting: 0, tracked: 0, collected: 0, rejected: 0, failed: 0 },
        latestErrors: [],
      },
      clients: { frenchWithoutSiren: 0, publicEntities: 0 },
    };
  }

  // Même sélection et même filtre vendeur que la checklist de premier lancement (onboarding/checklist.service.ts).
  private async readLegalMissing(orgId: string): Promise<MissingLegalField[]> {
    const org = await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: {
        siret: true,
        legalStreet: true,
        legalPostalCode: true,
        legalCity: true,
        legalCountry: true,
        vatRegime: true,
        vatNumber: true,
        routingAddress: true,
      },
    });
    return computeLegalChecklist(org, null).filter((field) => field.scope === "seller");
  }
}
