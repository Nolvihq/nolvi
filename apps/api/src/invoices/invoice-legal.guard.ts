import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import {
  computeLegalChecklist,
  legalIdentityIncompleteBody,
  type BuyerLegalIdentity,
  type SellerLegalIdentity,
} from "@kessel/shared";

interface InvoiceLegalRow {
  status: string;
  clientOrgId: string | null;
  operationCategory: string | null;
}

// Garde légale d'émission (D-08/D-09) + appartenance du client à l'org (Pitfall 6). Service appelé par le
// contrôleur (pas un CanActivate Nest) : l'API est l'autorité, le web ne fait que refléter la checklist.
@Injectable()
export class InvoiceLegalGuard {
  // 400 structuré tant que l'identité vendeur/acheteur est incomplète. Un brouillon inexistant -> 404.
  // Un statut non DRAFT est laissé au domaine (403 d'immuabilité).
  async assertIssuable(orgId: string, invoiceId: string): Promise<void> {
    const invoice = (await forOrg(orgId).invoice.findFirst({
      where: { id: invoiceId },
    })) as InvoiceLegalRow | null;
    if (!invoice) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    if (invoice.status !== "DRAFT") return;

    const org = (await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: { siret: true, legalStreet: true, legalPostalCode: true, legalCity: true, legalCountry: true },
    })) as SellerLegalIdentity | null;

    // Client relu UNIQUEMENT via forOrg : un client d'une autre org est invisible = « pas de client ».
    const client = invoice.clientOrgId
      ? ((await forOrg(orgId).clientOrg.findFirst({
          where: { id: invoice.clientOrgId },
        })) as BuyerLegalIdentity | null)
      : null;

    const missing = computeLegalChecklist(org, client, { operationCategory: invoice.operationCategory });
    if (missing.length > 0) {
      throw new BadRequestException({ ...legalIdentityIncompleteBody(missing), i18nKey: "api.legal.identity_incomplete" });
    }
  }

  // clientOrgId fourni par le navigateur : doit appartenir à l'org active, sinon 404 (T-6-05).
  async assertClientInOrg(orgId: string, clientOrgId: string | null | undefined): Promise<void> {
    if (typeof clientOrgId !== "string" || clientOrgId === "") return;
    const client = await forOrg(orgId).clientOrg.findFirst({ where: { id: clientOrgId } });
    if (!client) {
      throw new NotFoundException({
        message: "Client introuvable dans l'organisation.",
        i18nKey: "api.legal.client_not_found",
      });
    }
  }
}
