import { Injectable, NotFoundException } from "@nestjs/common";
import { db } from "@nolvi/db";
import type {
  ClientOrgDto,
  ClientOrgOverviewDto,
  ContactDto,
  ContactOverviewDto,
  OverviewDealDto,
  OverviewProjectDto,
  OverviewProposalDto,
} from "@nolvi/shared";

// CrmOverviewService — agrégation cross-domaine pour la vue 360 CRM (FOUND-05, CRM-07).
//
// FRONTIÈRES (FOUND-05) : ce service vit dans apps/api (couche orchestration), PAS dans packages/crm
// (domaine). Il utilise Kysely (db) pour les lectures cross-domaine sans créer de dépendance
// domaine→domaine. Aucun import de @nolvi/crm ici.
//
// ISOLATION (T-6-11) : double WHERE id+orgId sur chaque requête → null → 404 (pattern PortalDataService).
// Proposals/Projects : innerJoin Deal OBLIGATOIRE (jamais Proposal.contactId ni Project.contactId — Pitfall 4).

@Injectable()
export class CrmOverviewService {
  // CRM-07 : vue 360 d'un contact.
  // Agrège deals + proposals + projects du contact via jointure Deal (Pitfall 4 respecté).
  // T-6-11 : double isolation contactId + orgId sur chaque requête Kysely.
  async getContactOverview(orgId: string, contactId: string): Promise<ContactOverviewDto> {
    // Vérifier que le contact appartient à l'org (IDOR, T-6-11).
    // executeTakeFirst -> null si cross-org -> 404.
    const contactRow = await db
      .selectFrom("Contact")
      .where("Contact.id", "=", contactId)
      .where("Contact.orgId", "=", orgId)
      .select([
        "Contact.id",
        "Contact.name",
        "Contact.email",
        "Contact.organizationName",
        "Contact.clientOrgId",
        "Contact.createdAt",
        "Contact.updatedAt",
      ])
      .executeTakeFirst();

    if (!contactRow) {
      throw new NotFoundException({
        message: "Contact introuvable dans l'organisation.",
        i18nKey: "api.crm.contact_not_found",
      });
    }

    const contact: ContactDto = {
      id: contactRow.id,
      name: contactRow.name,
      email: contactRow.email,
      organizationName: contactRow.organizationName ?? null,
      clientOrgId: contactRow.clientOrgId ?? null,
      createdAt:
        contactRow.createdAt instanceof Date
          ? contactRow.createdAt.toISOString()
          : String(contactRow.createdAt),
      updatedAt:
        contactRow.updatedAt instanceof Date
          ? contactRow.updatedAt.toISOString()
          : String(contactRow.updatedAt),
    };

    const { deals, proposals, projects } = await this.loadLinked(orgId, "contactId", contactId);

    return { contact, deals, proposals, projects };
  }

  // CRM-07 : vue 360 d'une organisation cliente.
  // Agrège contacts, deals, proposals, projects liés à la ClientOrg.
  // T-6-11 : double isolation clientOrgId + orgId.
  async getClientOrgOverview(orgId: string, clientOrgId: string): Promise<ClientOrgOverviewDto> {
    // Vérifier que la ClientOrg appartient à l'org (IDOR, T-6-11).
    const clientOrgRow = await db
      .selectFrom("ClientOrg")
      .where("ClientOrg.id", "=", clientOrgId)
      .where("ClientOrg.orgId", "=", orgId)
      .select([
        "ClientOrg.id",
        "ClientOrg.name",
        "ClientOrg.siren",
        "ClientOrg.country",
        "ClientOrg.street",
        "ClientOrg.postalCode",
        "ClientOrg.city",
        "ClientOrg.isPublicEntity",
        "ClientOrg.routingAddress",
        "ClientOrg.serviceCode",
        "ClientOrg.createdAt",
      ])
      .executeTakeFirst();

    if (!clientOrgRow) {
      throw new NotFoundException({
        message: "ClientOrg introuvable dans l'organisation.",
        i18nKey: "api.crm.client_not_found_in_org",
      });
    }

    const clientOrg: ClientOrgDto = {
      id: clientOrgRow.id,
      name: clientOrgRow.name,
      siren: clientOrgRow.siren ?? null,
      country: clientOrgRow.country ?? "FR",
      street: clientOrgRow.street ?? null,
      postalCode: clientOrgRow.postalCode ?? null,
      city: clientOrgRow.city ?? null,
      isPublicEntity: clientOrgRow.isPublicEntity ?? false,
      routingAddress: clientOrgRow.routingAddress ?? null,
      serviceCode: clientOrgRow.serviceCode ?? null,
      createdAt:
        clientOrgRow.createdAt instanceof Date
          ? clientOrgRow.createdAt.toISOString()
          : String(clientOrgRow.createdAt),
    };

    const { deals, proposals, projects } = await this.loadLinked(orgId, "clientOrgId", clientOrgId);

    // contactCount : contacts rattachés à la ClientOrg dans l'org.
    const contactCountResult = await db
      .selectFrom("Contact")
      .where("Contact.clientOrgId", "=", clientOrgId)
      .where("Contact.orgId", "=", orgId)
      .select(db.fn.countAll<number>().as("count"))
      .executeTakeFirst();

    const contactCount = Number(contactCountResult?.count ?? 0);
    const dealCount = deals.length;

    return { clientOrg, contactCount, dealCount, deals, proposals, projects };
  }

  // Deals, propositions et projets rattachés à un contact ou à une ClientOrg. Double isolation : la clé de
  // rattachement du Deal + orgId. Proposal et Project n'ont pas de contactId ni de clientOrgId (Pitfall 4,
  // T-6-12) : ils passent par innerJoin Deal.
  private async loadLinked(
    orgId: string,
    key: "contactId" | "clientOrgId",
    id: string,
  ): Promise<{ deals: OverviewDealDto[]; proposals: OverviewProposalDto[]; projects: OverviewProjectDto[] }> {
    const dealKey = `Deal.${key}` as const;

    // orderBy createdAt desc : garantit deals[0] = deal le plus récent (l'UI 360 monte
    // ActivityTimeline sur deals[0]?.id — sans tri, l'ordre Postgres est non déterministe).
    const dealRows = await db
      .selectFrom("Deal")
      .where(dealKey, "=", id)
      .where("Deal.orgId", "=", orgId)
      .select(["Deal.id", "Deal.title", "Deal.status", "Deal.amount"])
      .orderBy("Deal.createdAt", "desc")
      .execute();

    const proposalRows = await db
      .selectFrom("Proposal")
      .innerJoin("Deal", "Deal.id", "Proposal.dealId")
      .where(dealKey, "=", id)
      .where("Proposal.orgId", "=", orgId)
      .select(["Proposal.id", "Proposal.title", "Proposal.status"])
      .execute();

    const projectRows = await db
      .selectFrom("Project")
      .innerJoin("Deal", "Deal.id", "Project.dealId")
      .where(dealKey, "=", id)
      .where("Project.orgId", "=", orgId)
      .select(["Project.id", "Project.title", "Project.status"])
      .execute();

    return {
      deals: dealRows.map((row) => ({
        id: row.id,
        title: row.title,
        status: row.status as OverviewDealDto["status"],
        // Decimal -> string au boundary (Pitfall 2)
        amount: row.amount != null ? String(row.amount) : null,
      })),
      proposals: proposalRows.map((row) => ({ id: row.id, title: row.title, status: row.status })),
      projects: projectRows.map((row) => ({ id: row.id, title: row.title, status: row.status })),
    };
  }
}
