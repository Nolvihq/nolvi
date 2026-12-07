import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { basePrisma, forOrg, type Prisma } from "@nolvi/db";
import Papa from "papaparse";
import { isValidRoutingAddress } from "@nolvi/shared";
import type {
  ActivityType,
  ClientOrgDto,
  ClientOrgInput,
  ContactDto,
  ContactInput,
  CsvImportResultDto,
  DealActivityDto,
  DealActivityInput,
  DealDto,
  DealInput,
  DealStatus,
  MoveDealInput,
} from "@nolvi/shared";

// CrmService — logique domaine CRM (@nolvi/crm, type:domain scope:crm).
//
// FRONTIÈRES (FOUND-05) : ce service consomme @nolvi/db via forOrg(orgId) UNIQUEMENT — jamais
// le client Prisma brut non scopé (réservé à l'infra). Le contrat de DTO vient de @nolvi/shared.
// Aucun import d'un autre domaine. L'orgId reçu = session.activeOrganizationId (source canonique).
//
// Les lignes Contact/Deal sont scopées par forOrg : toute lecture/écriture est bornée à l'org.
// Au boundary, amount (Prisma Decimal) est mappé en string (Pitfall 2) et les dates en ISO string.

// Forme brute d'une ligne Contact telle que renvoyée par forOrg(orgId).contact.* .
type ContactRow = {
  id: string;
  name: string;
  email: string;
  organizationName: string | null;
  clientOrgId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

// Forme brute d'une ligne ClientOrg telle que renvoyée par forOrg(orgId).clientOrg.* .
type ClientOrgRow = {
  id: string;
  name: string;
  siren: string | null;
  country: string;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  isPublicEntity: boolean;
  routingAddress: string | null;
  serviceCode: string | null;
  createdAt: Date;
};

// Forme brute d'une ligne DealActivity telle que renvoyée par basePrisma.dealActivity.* .
// DealActivity est hors SCOPED_MODELS (pas de colonne orgId) — accès via basePrisma uniquement.
// L'isolation cross-tenant est garantie par assertDealInOrg (IDOR guard via Deal parent).
type DealActivityRow = {
  id: string;
  dealId: string;
  type: ActivityType;
  content: string;
  createdAt: Date;
};

// amount est un Prisma Decimal (objet .toString()) — typé large pour rester indépendant du runtime Decimal.
type DealRow = {
  id: string;
  title: string;
  contactId: string;
  status: DealStatus;
  amount: { toString(): string } | null;
  position: number;
  clientOrgId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

// Préfixe de la clé du verrou advisory (par org) qui sérialise les pushs de leads de l'API publique v1.
const CONTACT_PUSH_LOCK_PREFIX = "v1-contact-push:";

// Longueur d'un SIREN : un SIRET (14 chiffres) commence par son SIREN.
const SIREN_DIGITS = 9;

// L'attente du verrou advisory compte dans le timeout interactif Prisma (5 s par défaut) : marge pour une rafale.
const PUSH_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 };

// Prisma passe `contains` tel quel à un ILIKE où `%` et `_` restent des jokers (le test « q=% » de
// v1-contacts-read.spec.ts le prouve) : on échappe antislash, `%` et `_` avec l'antislash, échappement par défaut d'ILIKE.
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function toContactDto(row: ContactRow): ContactDto {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    organizationName: row.organizationName,
    clientOrgId: row.clientOrgId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toClientOrgDto(row: ClientOrgRow): ClientOrgDto {
  return {
    id: row.id,
    name: row.name,
    siren: row.siren ?? null,
    country: row.country ?? "FR",
    street: row.street ?? null,
    postalCode: row.postalCode ?? null,
    city: row.city ?? null,
    isPublicEntity: row.isPublicEntity ?? false,
    routingAddress: row.routingAddress ?? null,
    serviceCode: row.serviceCode ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toDealDto(row: DealRow): DealDto {
  return {
    id: row.id,
    title: row.title,
    contactId: row.contactId,
    status: row.status,
    // Pitfall 2 : Decimal -> string au boundary (précision monétaire) ; JAMAIS l'objet Decimal brut.
    amount: row.amount != null ? row.amount.toString() : null,
    position: row.position,
    clientOrgId: row.clientOrgId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// getField : normalisation FR/EN des colonnes CSV (Pitfall 6).
// Retourne la première valeur non vide parmi les clés fournies.
function getField(row: Record<string, string>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = row[key];
    if (val !== undefined && val.trim() !== "") return val.trim();
  }
  return undefined;
}

function toDealActivityDto(row: DealActivityRow): DealActivityDto {
  return {
    id: row.id,
    dealId: row.dealId,
    type: row.type,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class CrmService {
  async listContacts(orgId: string): Promise<ContactDto[]> {
    const rows = await forOrg(orgId).contact.findMany({
      orderBy: { createdAt: "desc" },
    });
    return rows.map((r) => toContactDto(r as ContactRow));
  }

  // API publique v1 : liste paginée avec recherche q (sous-chaîne, insensible à la casse) sur le nom et l'email.
  // Filtre, tri et pagination tournent en base (skip/take + count avec le même where), jamais en mémoire.
  // Le tri secondaire sur id garde les pages stables quand deux contacts ont le même createdAt.
  async searchContacts(
    orgId: string,
    opts: { q?: string; page: number; limit: number },
  ): Promise<{ items: ContactDto[]; total: number }> {
    const q = escapeLikePattern(opts.q?.trim() ?? "");
    const where = q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" as const } },
            { email: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {};
    const db = forOrg(orgId);
    const [rows, total] = await Promise.all([
      db.contact.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (opts.page - 1) * opts.limit,
        take: opts.limit,
      }),
      db.contact.count({ where }),
    ]);
    return { items: rows.map((r) => toContactDto(r as ContactRow)), total };
  }

  async getContact(orgId: string, id: string): Promise<ContactDto | null> {
    const row = await forOrg(orgId).contact.findFirst({ where: { id } });
    return row ? toContactDto(row as ContactRow) : null;
  }

  async createContact(orgId: string, input: ContactInput): Promise<ContactDto> {
    const row = await forOrg(orgId).contact.create({
      data: {
        name: input.name,
        email: input.email,
        organizationName: input.organizationName ?? null,
      } as never,
    });
    return toContactDto(row as ContactRow);
  }

  async updateContact(
    orgId: string,
    id: string,
    input: Partial<ContactInput>,
  ): Promise<ContactDto> {
    const data: Record<string, unknown> = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.email !== undefined) data.email = input.email;
    if (input.organizationName !== undefined) data.organizationName = input.organizationName ?? null;

    // CRM-06 : rattachement à une ClientOrg avec IDOR guard (T-6-05).
    // Si clientOrgId est fourni (non undefined) et non null, vérifier qu'elle appartient à l'org.
    // null = détacher le contact de sa ClientOrg actuelle.
    if (input.clientOrgId !== undefined) {
      if (input.clientOrgId !== null) {
        await this.assertClientOrgInOrg(orgId, input.clientOrgId);
      }
      data.clientOrgId = input.clientOrgId ?? null;
    }

    const row = await forOrg(orgId).contact.update({
      where: { id },
      data: data as never,
    });
    return toContactDto(row as ContactRow);
  }

  // API publique v1 : upsert d'un lead par email, une seule transaction sous verrou advisory par org.
  // Le verrou (par org et non par email) sérialise les pushs concurrents : deux emails différents ne
  // peuvent pas non plus créer chacun la même ClientOrg. Il est libéré au commit ou au rollback.
  // ClientOrg (si siren) : trouvée par égalité exacte, sinon par préfixe SIREN 9 chiffres (un SIRET retrouve
  // une ClientOrg stockée en SIREN et inversement) ; absente, créée (nom = organizationName, sinon
  // « SIREN <9 chiffres> »). Une ClientOrg trouvée n'est JAMAIS modifiée : elle alimente l'identité acheteur
  // figée dans la facture Factur-X, un push automatique ne doit pas réécrire une donnée légale.
  // Contact : la base n'a pas d'unicité (orgId,email), la recherche est insensible à la casse (lignes legacy
  // créées par createContact, email stocké tel quel) ; en cas de doublons historiques, le plus ancien gagne.
  // Un contact existant n'est jamais écrasé : seuls clientOrgId et organizationName NULL sont complétés.
  // orgId EXPLICITE partout : basePrisma n'est pas scopé.
  async upsertContactByEmail(
    orgId: string,
    input: {
      name: string;
      email: string;
      siren?: string | null;
      organizationName?: string | null;
      city?: string | null;
    },
  ): Promise<{ contact: ContactDto; created: boolean }> {
    return basePrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CONTACT_PUSH_LOCK_PREFIX + orgId}))`;

      // `equals` + `mode: "insensitive"` devient un ILIKE où `_` et `%` restent des jokers : la requête ne
      // sert qu'à présélectionner, l'égalité exacte (insensible à la casse) est vérifiée ici.
      const candidates = await tx.contact.findMany({
        where: { orgId, email: { equals: input.email, mode: "insensitive" } },
        orderBy: { createdAt: "asc" },
      });
      const existing = candidates.find((c) => c.email.toLowerCase() === input.email) ?? null;

      // ClientOrg résolue (ou créée) seulement si elle sera utilisée : jamais pour un contact déjà rattaché.
      const needsClientOrg = input.siren && (!existing || existing.clientOrgId === null);
      const clientOrgId = needsClientOrg ? await this.resolveClientOrgBySiren(tx, orgId, input.siren as string, input) : null;

      if (!existing) {
        const row = await tx.contact.create({
          data: { orgId, name: input.name, email: input.email, organizationName: input.organizationName ?? null, clientOrgId },
        });
        return { contact: toContactDto(row as ContactRow), created: true };
      }

      const patch: { clientOrgId?: string; organizationName?: string } = {};
      if (existing.clientOrgId === null && clientOrgId !== null) patch.clientOrgId = clientOrgId;
      if (existing.organizationName === null && input.organizationName) patch.organizationName = input.organizationName;
      // Appartenance à l'org déjà prouvée par le findMany filtré sur orgId, dans la même transaction.
      const row = Object.keys(patch).length > 0 ? await tx.contact.update({ where: { id: existing.id }, data: patch }) : existing;
      return { contact: toContactDto(row as ContactRow), created: false };
    }, PUSH_TX_OPTIONS);
  }

  // Résout (ou crée) la ClientOrg d'un SIREN/SIRET dans l'org ; renvoie son id. Jamais de mise à jour.
  private async resolveClientOrgBySiren(
    tx: Prisma.TransactionClient,
    orgId: string,
    siren: string,
    input: { organizationName?: string | null; city?: string | null },
  ): Promise<string> {
    const siren9 = siren.slice(0, SIREN_DIGITS);
    const byExact = await tx.clientOrg.findFirst({ where: { orgId, siren }, orderBy: { createdAt: "asc" } });
    if (byExact) return byExact.id;
    const byPrefix = await tx.clientOrg.findFirst({
      where: { orgId, siren: { startsWith: siren9 } },
      orderBy: { createdAt: "asc" },
    });
    if (byPrefix) return byPrefix.id;
    const created = await tx.clientOrg.create({
      data: { orgId, name: input.organizationName ?? `SIREN ${siren9}`, siren, city: input.city ?? null },
    });
    return created.id;
  }

  // ── ClientOrg (CRM-05) ────────────────────────────────────────────────────

  async createClientOrg(orgId: string, input: ClientOrgInput): Promise<ClientOrgDto> {
    const row = await forOrg(orgId).clientOrg.create({
      data: { name: input.name } as never,
    });
    return toClientOrgDto(row as ClientOrgRow);
  }

  async listClientOrgs(orgId: string): Promise<ClientOrgDto[]> {
    const rows = await forOrg(orgId).clientOrg.findMany({
      orderBy: { createdAt: "desc" },
    });
    return rows.map((r) => toClientOrgDto(r as ClientOrgRow));
  }

  async getClientOrg(orgId: string, id: string): Promise<ClientOrgDto | null> {
    const row = await forOrg(orgId).clientOrg.findFirst({ where: { id } });
    return row ? toClientOrgDto(row as ClientOrgRow) : null;
  }

  // CRM-05 / FX-04 / FX-01 : met à jour une organisation cliente (name, siren, pays + adresse acheteur)
  // — scopé forOrg. SIREN/SIRET (Luhn) et pays (ISO-2) sont validés au boundary (DTO) AVANT ce service.
  // IDOR : une ClientOrg d'une autre org est invisible (forOrg injecte orgId) -> update -> 404 côté
  // Prisma (P2025). On vérifie d'abord l'appartenance pour renvoyer un 404 propre (pas de leak 500).
  async updateClientOrg(
    orgId: string,
    id: string,
    patch: {
      name?: string;
      siren?: string;
      country?: string;
      street?: string;
      postalCode?: string;
      city?: string;
      isPublicEntity?: boolean;
      routingAddress?: string | null;
      serviceCode?: string | null;
    },
  ): Promise<ClientOrgDto> {
    await this.assertClientOrgInOrg(orgId, id);

    const data: Record<string, unknown> = {};
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.siren !== undefined) data.siren = patch.siren;
    if (patch.country !== undefined) data.country = patch.country;
    if (patch.street !== undefined) data.street = patch.street;
    if (patch.postalCode !== undefined) data.postalCode = patch.postalCode;
    if (patch.city !== undefined) data.city = patch.city;
    if (patch.isPublicEntity !== undefined) data.isPublicEntity = patch.isPublicEntity;
    if (patch.routingAddress !== undefined) data.routingAddress = patch.routingAddress;
    // D-15 : chaîne vide -> null (effacement) ; aucune règle croisée avec isPublicEntity (jamais effacé en silence).
    if (patch.serviceCode !== undefined) data.serviceCode = patch.serviceCode === "" ? null : patch.serviceCode;

    if (patch.routingAddress !== undefined || patch.siren !== undefined) {
      // WR-03 : validation du routage et écriture dans UNE transaction sous verrou de ligne (course SIREN / routage).
      // orgId explicite partout : basePrisma n'est pas scopé (le verrou brut non plus).
      const row = await basePrisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ClientOrg" WHERE "id" = ${id} AND "orgId" = ${orgId} FOR UPDATE`;
        const current = await tx.clientOrg.findFirst({ where: { id, orgId } });
        if (!current) {
          throw new NotFoundException({
            message: "clientOrgId introuvable dans l'organisation.",
            i18nKey: "domain.crm.client_org_id_not_found",
          });
        }
        this.assertRoutingAddressMatchesSiren(current, patch);
        return tx.clientOrg.update({ where: { id }, data: data as never });
      });
      return toClientOrgDto(row as ClientOrgRow);
    }

    const row = await forOrg(orgId).clientOrg.update({
      where: { id },
      data: data as never,
    });
    return toClientOrgDto(row as ClientOrgRow);
  }

  // D-10 : la surcharge de routage effective doit commencer par le SIREN effectif du client (couvre aussi un
  // changement de SIREN qui invaliderait une surcharge existante). Aucune règle public/SIRET ici (D-04).
  private assertRoutingAddressMatchesSiren(
    current: { siren: string | null; routingAddress: string | null } | null,
    patch: { siren?: string; routingAddress?: string | null },
  ): void {
    const routing = patch.routingAddress !== undefined ? patch.routingAddress : (current?.routingAddress ?? null);
    if (routing === null) return;
    if (!isValidRoutingAddress(routing, patch.siren !== undefined ? patch.siren : (current?.siren ?? null))) {
      throw new BadRequestException({
        message: "L'adresse de facturation électronique doit commencer par le SIREN du client.",
        i18nKey: "domain.crm.routing_address_siren",
      });
    }
  }

  // findOrCreateClientOrg : utilisé par l'import CSV (Plan 04) pour associer la colonne "organisation"
  // à une ClientOrg idempotente — une seule ClientOrg créée par nom+org même si plusieurs contacts la mentionnent.
  async findOrCreateClientOrg(orgId: string, name: string): Promise<string> {
    const existing = await forOrg(orgId).clientOrg.findFirst({ where: { name } });
    if (existing) return existing.id;
    const created = await forOrg(orgId).clientOrg.create({
      data: { name } as never,
    });
    return created.id;
  }

  // IDOR guard : la ClientOrg doit exister DANS l'org (forOrg injecte orgId dans le where du findUnique).
  private async assertClientOrgInOrg(orgId: string, clientOrgId: string): Promise<void> {
    const clientOrg = await forOrg(orgId).clientOrg.findUnique({ where: { id: clientOrgId } });
    if (!clientOrg) {
      throw new NotFoundException({
        message: "clientOrgId introuvable dans l'organisation.",
        i18nKey: "domain.crm.client_org_id_not_found",
      });
    }
  }

  async listDeals(orgId: string, status?: DealStatus): Promise<DealDto[]> {
    // CRM-03 : le filtre statut est appliqué CÔTÉ DB (where), jamais côté client.
    const rows = await forOrg(orgId).deal.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: "desc" },
    });
    return rows.map((r) => toDealDto(r as DealRow));
  }

  async getDeal(orgId: string, id: string): Promise<DealDto | null> {
    const row = await forOrg(orgId).deal.findFirst({ where: { id } });
    return row ? toDealDto(row as DealRow) : null;
  }

  async createDeal(orgId: string, input: DealInput): Promise<DealDto> {
    // IDOR (T-2-idor) : VÉRIFIER D'ABORD que contactId appartient à l'org via forOrg.
    // forOrg scope le findUnique à l'orgId courant -> un contactId d'une AUTRE org est invisible
    // (renvoie null) -> on rejette AVANT tout insert. Empêche de rattacher un deal au contact d'autrui.
    await this.assertContactInOrg(orgId, input.contactId);

    const row = await forOrg(orgId).deal.create({
      data: {
        title: input.title,
        contactId: input.contactId,
        status: input.status,
        amount: input.amount ?? null,
      } as never,
    });
    return toDealDto(row as DealRow);
  }

  async updateDeal(
    orgId: string,
    id: string,
    input: Partial<DealInput>,
  ): Promise<DealDto> {
    // Si contactId change, re-vérifier l'appartenance à l'org (IDOR) avant la maj.
    if (input.contactId !== undefined) {
      await this.assertContactInOrg(orgId, input.contactId);
    }

    const data: Record<string, unknown> = {};
    if (input.title !== undefined) data.title = input.title;
    if (input.contactId !== undefined) data.contactId = input.contactId;
    if (input.status !== undefined) data.status = input.status;
    if (input.amount !== undefined) data.amount = input.amount ?? null;

    const row = await forOrg(orgId).deal.update({
      where: { id },
      data: data as never,
    });
    return toDealDto(row as DealRow);
  }

  // ── Deal Move (CRM-04) ───────────────────────────────────────────────────

  // IDOR guard : le deal doit exister DANS l'org (forOrg injecte orgId dans le where du findFirst).
  // Utilisé par moveDeal, addActivity, listActivities — DealActivity hors SCOPED_MODELS (Pitfall 1).
  private async assertDealInOrg(orgId: string, dealId: string): Promise<void> {
    const deal = await forOrg(orgId).deal.findFirst({ where: { id: dealId } });
    if (!deal) {
      throw new NotFoundException({
        message: "dealId introuvable dans l'organisation.",
        i18nKey: "domain.crm.deal_id_not_found",
      });
    }
  }

  // CRM-04 : déplace un deal vers une colonne cible (status) à la position indiquée,
  // en réindexant toute la colonne cible 0..n dans une $transaction atomique (T-6-10).
  async moveDeal(orgId: string, id: string, input: MoveDealInput): Promise<DealDto> {
    // IDOR : vérifier que le deal appartient à l'org avant toute écriture (T-6-08).
    await this.assertDealInOrg(orgId, id);

    // Charger tous les deals de la colonne cible triés par position.
    const colDeals = await forOrg(orgId).deal.findMany({
      where: { status: input.status },
      orderBy: { position: "asc" },
    });

    // Retirer le deal déplacé de la colonne cible s'il y est déjà (cas intra-colonne).
    const filtered = colDeals.filter((d) => (d as { id: string }).id !== id);

    // Clamp la position cible dans [0, filtered.length] (insertion en fin si dépassement).
    const pos = Math.max(0, Math.min(input.position, filtered.length));

    // Insérer l'id du deal déplacé à la position cible.
    filtered.splice(pos, 0, { id } as (typeof filtered)[number]);

    // Construire les updates via le client SCOPÉ (forOrg injecte orgId dans le where — Prisma 7
    // extendedWhereUnique) : 1 update status+position pour le deal déplacé + updates de position
    // pour tous les autres deals de la colonne cible (réindexation 0..n sans collision).
    // basePrisma nu est proscrit pour des données tenant (T-6-08) : l'isolation repose sur le
    // mécanisme central forOrg, pas sur la correction de la query d'IDs précédente.
    const scoped = forOrg(orgId);
    const updates = filtered.map((d, i) => {
      const dealId = (d as { id: string }).id;
      if (dealId === id) {
        return scoped.deal.update({
          where: { id: dealId },
          data: { status: input.status, position: i },
        });
      }
      return scoped.deal.update({
        where: { id: dealId },
        data: { position: i },
      });
    });

    // Exécuter tous les updates en une seule transaction atomique scopée (T-6-10).
    await scoped.$transaction(updates);

    // Relire le deal mis à jour via forOrg pour respecter l'isolation tenant.
    const updated = await forOrg(orgId).deal.findFirst({ where: { id } });
    return toDealDto(updated as DealRow);
  }

  // ── DealActivity (CRM-08) ────────────────────────────────────────────────

  // CRM-08 : ajoute une activité sur un deal.
  // IDOR : vérifier que dealId appartient à l'org AVANT tout accès basePrisma.dealActivity (T-6-07).
  // DealActivity hors SCOPED_MODELS — isolation uniquement via le guard deal parent.
  async addActivity(orgId: string, dealId: string, input: DealActivityInput): Promise<DealActivityDto> {
    await this.assertDealInOrg(orgId, dealId);
    const row = await basePrisma.dealActivity.create({
      data: { dealId, type: input.type, content: input.content },
    });
    return toDealActivityDto(row as DealActivityRow);
  }

  // CRM-08 : retourne la timeline d'activités d'un deal, triée desc (plus récent en premier).
  // IDOR : même guard deal parent que addActivity (T-6-07).
  async listActivities(orgId: string, dealId: string): Promise<DealActivityDto[]> {
    await this.assertDealInOrg(orgId, dealId);
    const rows = await basePrisma.dealActivity.findMany({
      where: { dealId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((r) => toDealActivityDto(r as DealActivityRow));
  }

  // IDOR guard : le contact doit exister DANS l'org (forOrg injecte orgId dans le where du findUnique).
  private async assertContactInOrg(orgId: string, contactId: string): Promise<void> {
    const contact = await forOrg(orgId).contact.findUnique({ where: { id: contactId } });
    if (!contact) {
      throw new NotFoundException({
        message: "contactId introuvable dans l'organisation.",
        i18nKey: "domain.crm.contact_id_not_found",
      });
    }
  }

  // ── Import CSV (CRM-09) ─────────────────────────────────────────────────────

  // CRM-09 : importe des contacts depuis un buffer CSV (papaparse server-side, T-6-14).
  // Normalisation FR/EN des headers via transformHeader (Pitfall 6).
  // Déduplication par email dans l'org : email existant → skipped (pas d'écrasement).
  // organisation fourni → findOrCreateClientOrg(orgId, org) → clientOrgId (scopé org, T-6-15).
  async importContacts(orgId: string, csvBuffer: Buffer): Promise<CsvImportResultDto> {
    const parsed = Papa.parse<Record<string, string>>(csvBuffer.toString("utf-8"), {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h: string) => h.trim().toLowerCase(),
    });

    // Pré-charger les emails existants de l'org pour la déduplication (Set pour O(1) lookup).
    const existingContacts = await forOrg(orgId).contact.findMany({
      select: { email: true },
    });
    const existingEmails = new Set(
      existingContacts.map((c) => (c as { email: string }).email.toLowerCase()),
    );

    let imported = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (let i = 0; i < parsed.data.length; i++) {
      const row = parsed.data[i];
      const lineNum = i + 2; // 1-indexed, +1 pour le header

      // Normalisation FR/EN (Pitfall 6) : nom/name, email, organisation/organization.
      const name = getField(row, "nom", "name");
      const email = getField(row, "email");
      const orgName = getField(row, "organisation", "organization");

      // Validation : nom et email requis.
      if (!name || !email) {
        errors.push(`Ligne ${lineNum}: nom ou email manquant`);
        continue;
      }

      // Validation format email basique.
      if (!email.includes("@")) {
        errors.push(`Ligne ${lineNum}: email invalide (${email})`);
        continue;
      }

      const normalizedEmail = email.toLowerCase();

      // Déduplication : email déjà présent dans l'org → skip (pas d'écrasement, CRM-09).
      if (existingEmails.has(normalizedEmail)) {
        skipped++;
        continue;
      }

      // Organisation fournie → find-or-create ClientOrg scopé org (T-6-15).
      let clientOrgId: string | null = null;
      if (orgName) {
        clientOrgId = await this.findOrCreateClientOrg(orgId, orgName);
      }

      // Créer le contact dans l'org.
      await forOrg(orgId).contact.create({
        data: {
          name,
          email: normalizedEmail,
          organizationName: orgName ?? null,
          ...(clientOrgId ? { clientOrgId } : {}),
        } as never,
      });

      // Ajouter l'email au Set pour déduplication intra-import (même fichier CSV).
      existingEmails.add(normalizedEmail);
      imported++;
    }

    return { imported, skipped, errors };
  }
}
