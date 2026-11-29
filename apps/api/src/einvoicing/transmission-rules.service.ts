import { Inject, Injectable } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import { PA_PORT, type PaPort } from "@kessel/einvoicing";
import { isFrenchLegalCountry, type PublicRoutingMode } from "@kessel/shared";

// TransmissionRulesService : les deux valeurs que le web ne peut pas calculer seul (07-06, D-08, D-14).
//
// Pourquoi côté serveur : la connexion PA est réservée à l'owner (un membre ne la lit pas) et la capacité B2G
// vient du port, pas du navigateur. Le web reçoit donc deux dérivés (un booléen, un mode de routage), jamais l'état
// de la connexion ; la garde d'émission recalcule le même booléen, la valeur du web n'est jamais crue (T-07-16).
//
// Toute lecture passe par forOrg(orgId) : aucun usage de basePrisma, pas de revue d'isolation à demander (T-07-17).

// Même définition que QUEUEING_CONNECTION_STATUSES de transmission-outbox.service.ts : une facture émise sous une
// connexion BLOCKED est quand même mise en file et sera envoyée, ses règles de transmission doivent donc déjà tenir.
const ACTIVE_CONNECTION_STATUSES: readonly string[] = ["ACTIVE", "BLOCKED"];

export interface TransmissionRulesClient {
  country: string | null;
  isPublicEntity: boolean;
}

export interface TransmissionRulesFlags {
  transmissionRulesApply: boolean;
  publicRoutingMode: PublicRoutingMode | null;
}

@Injectable()
export class TransmissionRulesService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(PA_PORT) private readonly pa: PaPort) {}

  // D-08 : les règles propres à la transmission s'appliquent avec une connexion active et testée (activatedAt posé)
  // et un acheteur français privé, ou public quand la PA sait faire du B2G. Elles ne dépendent pas de la validité du
  // SIREN, sinon un SIREN invalide ne pourrait jamais être signalé.
  async flagsFor(orgId: string, client: TransmissionRulesClient | null): Promise<TransmissionRulesFlags> {
    const isPublic = client?.isPublicEntity === true;
    const publicRoutingMode: PublicRoutingMode | null = client === null || !isPublic ? null : this.routingModeForPublic();
    if (client === null || !isFrenchLegalCountry(client.country)) return { transmissionRulesApply: false, publicRoutingMode };
    if (isPublic && !this.pa.capabilities.b2g) return { transmissionRulesApply: false, publicRoutingMode };

    const connection = await forOrg(orgId).eInvoiceConnection.findFirst({ select: { status: true, activatedAt: true } });
    const isActive = connection !== null && ACTIVE_CONNECTION_STATUSES.includes(connection.status) && connection.activatedAt !== null;
    return { transmissionRulesApply: isActive, publicRoutingMode };
  }

  // D-14 : tant que la PA ne prend pas le B2G, un client public se facture à la main (message au web).
  private routingModeForPublic(): PublicRoutingMode {
    return this.pa.capabilities.b2g ? "via_pa" : "manual";
  }
}
