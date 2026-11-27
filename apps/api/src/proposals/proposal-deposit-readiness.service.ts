import { Injectable, NotFoundException } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import {
  computeLegalChecklist,
  type BuyerLegalIdentity,
  type ProposalDepositReadinessDto,
  type SellerLegalIdentity,
  withoutStaleRoutingRule,
} from "@kessel/shared";
import { isUUID } from "class-validator";

interface ProposalDepositRow {
  depositPercent: number | null;
  deal: { clientOrgId: string | null };
}

type OrgDepositRow = SellerLegalIdentity & { defaultDepositPercent: number };

// D-03 : avant l'envoi d'une proposition, l'éditeur sait si un acompte est prévu et quelles informations légales
// manquent pour que sa facture soit émise. Lecture seule, jamais bloquante : l'envoi reste libre.
// Cross-org : proposition, organisation et client sont lus par orgId (forOrg), un client d'une autre org est
// invisible donc compté comme absent (T-3-28).
@Injectable()
export class ProposalDepositReadinessService {
  async get(orgId: string, proposalId: string): Promise<ProposalDepositReadinessDto> {
    // T-6-15 : id non-UUID -> 404 sans requête (Prisma lèverait sinon).
    if (!isUUID(proposalId)) throw new NotFoundException({
      message: "Proposition introuvable dans l'organisation.",
      i18nKey: "api.proposals.not_found",
    });

    const proposal = (await forOrg(orgId).proposal.findFirst({
      where: { id: proposalId },
      select: { depositPercent: true, deal: { select: { clientOrgId: true } } },
    })) as ProposalDepositRow | null;
    if (!proposal) throw new NotFoundException({
      message: "Proposition introuvable dans l'organisation.",
      i18nKey: "api.proposals.not_found",
    });

    const org = (await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: {
        defaultDepositPercent: true,
        vatRegime: true,
        vatNumber: true,
        siret: true,
        legalStreet: true,
        legalPostalCode: true,
        legalCity: true,
        legalCountry: true,
      },
    })) as OrgDepositRow | null;
    if (!org) throw new NotFoundException({
      message: "Organisation introuvable.",
      i18nKey: "api.proposals.org_not_found",
    });

    const clientOrgId = proposal.deal.clientOrgId;
    const client = clientOrgId
      ? ((await forOrg(orgId).clientOrg.findFirst({ where: { id: clientOrgId } })) as BuyerLegalIdentity | null)
      : null;

    // Même règle que la signature (DeliveryService) : override de la proposition, sinon défaut de l'organisation.
    const effectivePercent = proposal.depositPercent ?? org.defaultDepositPercent;
    return {
      depositPlanned: effectivePercent > 0,
      clientOrgId,
      // Mêmes lignes et même règle exemptée que l'acompte automatique (withoutStaleRoutingRule, vendeur et acheteur) :
      // une surcharge de routage périmée n'est pas un blocage de l'acompte (WR-01), le numéro de TVA d'un vendeur
      // NORMAL (R5) l'est : vatRegime et vatNumber font partie du select de l'organisation.
      missing: computeLegalChecklist(withoutStaleRoutingRule(org), client ? withoutStaleRoutingRule(client) : null),
    };
  }
}
