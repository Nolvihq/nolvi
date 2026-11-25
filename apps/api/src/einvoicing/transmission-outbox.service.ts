import { Injectable } from "@nestjs/common";
import type { Prisma } from "@kessel/db";
import type { InvoiceIssuedHook } from "@kessel/invoicing";
import { InvoiceDocType, type InvoiceDto } from "@kessel/shared";
import { classifyTransmissionScope, type TransmissionScopeBuyer } from "./transmission-scope";

// TransmissionOutboxService : corps du crochet d'émission (INVOICE_ISSUED_HOOK) et rattrapage (EINV-02, D-07).
//
// Le crochet tourne DANS la transaction d'émission (non scopée par forOrg) : il n'écrit qu'une ligne d'outbox
// (plus son événement QUEUED), sans aucun appel réseau. L'envoi lui-même est le travail du cron de 06-05.
//
// Client brut revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : le crochet utilise la
// transaction de l'appelant ; le rattrapage fait une requête inter-org bornée (une page de 100 factures par
// connexion). Dans les deux cas orgId est explicite dans chaque where et chaque data, tiré de la connexion ou du
// DTO émis (lui-même lu sous { id, orgId }).
//
// Hypothèse signalée (sonde de bord, Open Question 3) : un document émis avant activatedAt n'est jamais transmis,
// ni par le crochet (pas de connexion à ce moment) ni par le rattrapage (filtre issuedAt >= activatedAt).

// Une connexion BLOCKED met encore en file (la notice des réglages l'annonce) ; DISCONNECTED ou absente : rien.
const QUEUEING_CONNECTION_STATUSES = ["ACTIVE", "BLOCKED"] as const;

// buyerSnapshot est typé unknown dans le DTO : on ne retient que les trois champs lus, jamais le client vivant.
function readBuyer(snapshot: unknown): TransmissionScopeBuyer | null {
  if (snapshot === null || typeof snapshot !== "object") return null;
  const raw = snapshot as Record<string, unknown>;
  return {
    siren: typeof raw.siren === "string" ? raw.siren : null,
    isPublicEntity: raw.isPublicEntity === true,
    country: typeof raw.country === "string" ? raw.country : "FR",
  };
}

@Injectable()
export class TransmissionOutboxService implements InvoiceIssuedHook {
  async onIssued(tx: Prisma.TransactionClient, dto: InvoiceDto): Promise<void> {
    const connection = await tx.eInvoiceConnection.findFirst({
      where: { orgId: dto.orgId, status: { in: [...QUEUEING_CONNECTION_STATUSES] } },
      select: { id: true },
    });
    if (!connection) return;

    const scope = classifyTransmissionScope({
      buyer: readBuyer(dto.buyerSnapshot),
      correctsRejectedOrRefused: await this.correctsRejectedOrRefused(tx, dto),
    });

    if (!scope.inScope) {
      await tx.invoiceTransmission.create({
        data: { orgId: dto.orgId, invoiceId: dto.id, status: "NOT_APPLICABLE", reasonCode: scope.reason },
      });
      return;
    }
    const now = new Date();
    await tx.invoiceTransmission.create({
      data: {
        orgId: dto.orgId,
        invoiceId: dto.id,
        status: "PENDING",
        nextAttemptAt: now,
        lastEventAt: now,
        events: { create: { orgId: dto.orgId, kind: "QUEUED", occurredAt: now } },
      },
    });
  }

  // A-22 : un avoir dont la facture d'origine est REJECTED ou REFUSED n'est pas transmis (l'origine n'a jamais été
  // acceptée par la PA, l'avoir n'aurait rien à corriger). Toute autre issue de l'origine : transmission normale.
  private async correctsRejectedOrRefused(tx: Prisma.TransactionClient, dto: InvoiceDto): Promise<boolean> {
    if (dto.docType !== InvoiceDocType.CREDIT_NOTE || dto.correctedInvoiceId === null) return false;
    const original = await tx.invoiceTransmission.findFirst({
      where: { orgId: dto.orgId, invoiceId: dto.correctedInvoiceId },
      select: { status: true },
    });
    return original?.status === "REJECTED" || original?.status === "REFUSED";
  }
}
