import { Inject, Injectable } from "@nestjs/common";
import { sql } from "kysely";
import { db, forOrg } from "@kessel/db";
import {
  computeLegalChecklist,
  type FirstRunChecklistDto,
  type InstanceStatusDto,
  type SellerLegalIdentity,
} from "@kessel/shared";
import { InstanceConfigService } from "../instance/instance-config.service";

const CHECKLIST_TOTAL = 4;

interface ActivityFlags {
  hasClient: boolean;
  hasSentProposal: boolean;
  hasIssuedInvoice: boolean;
}

// Checklist de premier lancement (ONB-06, D-14) : état recalculé à chaque lecture depuis les données
// réelles de l'org, jamais stocké ni coché à la main. Aucune écriture dans ce service.
@Injectable()
export class ChecklistService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(InstanceConfigService) private readonly instance: InstanceConfigService) {}

  async get(orgId: string, role: string): Promise<FirstRunChecklistDto> {
    const [org, activity] = await Promise.all([this.readSeller(orgId), this.readActivity(orgId)]);

    // Client null : on ne garde que les champs du vendeur ; ceux de l'acheteur dépendent d'un client précis.
    const missing = computeLegalChecklist(org, null).filter((field) => field.scope === "seller");
    const steps = {
      legalIdentity: { done: missing.length === 0, missing },
      firstClient: { done: activity.hasClient },
      firstProposalSent: { done: activity.hasSentProposal },
      firstInvoiceIssued: { done: activity.hasIssuedInvoice },
    };
    const doneCount = Object.values(steps).filter((step) => step.done).length;

    return { orgId, steps, doneCount, total: CHECKLIST_TOTAL, instance: this.instanceStatus(role) };
  }

  private async readSeller(orgId: string): Promise<SellerLegalIdentity | null> {
    return forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      // vatRegime, vatNumber et routingAddress alimentent les règles R5 et R6 du vendeur (07-06) : une org NORMAL
      // existante sans numéro de TVA voit l'étape d'identité légale repasser à « à faire ». C'est voulu (RESEARCH section 5).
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
  }

  // Trois EXISTS bornés par le "orgId" de la session (T-04-44). Une proposition DRAFT n'est pas envoyée ;
  // une facture DRAFT n'est pas émise ; un avoir (CREDIT_NOTE) ne compte pas comme facture.
  private async readActivity(orgId: string): Promise<ActivityFlags> {
    const { rows } = await sql<ActivityFlags>`
      SELECT
        EXISTS (SELECT 1 FROM "ClientOrg" WHERE "orgId" = ${orgId}) AS "hasClient",
        EXISTS (SELECT 1 FROM "Proposal" WHERE "orgId" = ${orgId} AND "status" <> 'DRAFT') AS "hasSentProposal",
        EXISTS (
          SELECT 1 FROM "Invoice"
          WHERE "orgId" = ${orgId} AND "docType" = 'INVOICE' AND "status" IN ('ISSUED', 'PAID')
        ) AS "hasIssuedInvoice"`.execute(db);
    return rows[0];
  }

  // D-14, U-04 : l'état de l'instance n'est montré qu'à l'owner d'une instance en mode fermé. Sur une
  // instance ouverte chaque inscrit est owner de son org sans pouvoir rien régler sur l'instance.
  private instanceStatus(role: string): InstanceStatusDto | null {
    const config = this.instance.get();
    if (role !== "owner" || config.signupMode !== "closed") return null;
    return {
      smtp: config.smtpConfigured,
      stripe: config.stripeConfigured,
      ai: { configured: config.aiConfigured, provider: config.ai.provider, model: config.ai.model, modelStatus: config.ai.modelStatus },
      publicUrlIsLocal: config.publicUrlIsLocal,
    };
  }
}
