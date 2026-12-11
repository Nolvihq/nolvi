import type { InvoiceDetailDto, MissingLegalField } from "@nolvi/shared";
import { describe, expect, it } from "vitest";
import type { ClientOrg } from "@/entities/client-org/model";
import type { OrgLegalIdentity } from "@/entities/legal/api";
import { computeDraftChecklist } from "./invoice-detail-page";

// Checklist d'un brouillon : mêmes entrées que la garde d'émission de l'API, drapeaux fournis par le serveur.

const NOW = new Date("2026-11-26T10:00:00.000Z");

const LEGAL = {
  siret: "12345678901234",
  legalStreet: "1 rue de la Paix",
  legalPostalCode: "75002",
  legalCity: "Paris",
  legalCountry: "FR",
  vatRegime: "FRANCHISE",
  vatNumber: null,
} as unknown as OrgLegalIdentity;

const CLIENT = {
  id: "c-1",
  name: "Client",
  country: "FR",
  siren: "123456789",
  addressStreet: "2 rue Neuve",
  addressPostalCode: "69001",
  addressCity: "Lyon",
  isPublicEntity: false,
} as unknown as ClientOrg;

function invoice(over: Partial<InvoiceDetailDto>): InvoiceDetailDto {
  return {
    status: "DRAFT",
    docType: "INVOICE",
    isDeposit: false,
    operationCategory: "SERVICES",
    createdAt: "2026-11-26T08:00:00.000Z",
    dueDate: "2026-12-26T00:00:00.000Z",
    dueDateRequired: true,
    transmissionRulesApply: false,
    lines: [{ id: "l1" }],
    bank: { statementUpTo: null, transferPending: false, statementBeforeDueDate: false },
    ...over,
  } as unknown as InvoiceDetailDto;
}

function fields(items: MissingLegalField[]): string[] {
  return items.map((i) => `${i.scope}.${i.field}.${i.group}`);
}

describe("computeDraftChecklist", () => {
  it("brouillon d'acompte : pas d'item de catégorie, échéance non exigée", () => {
    const items = computeDraftChecklist(
      invoice({ isDeposit: true, operationCategory: null, dueDate: null, dueDateRequired: false }),
      LEGAL,
      CLIENT,
      true,
      NOW,
    );

    expect(fields(items)).not.toContain("invoice.operationCategory.legal");
    expect(fields(items)).not.toContain("invoice.dueDate.legal");
  });

  it("brouillon standard sans échéance, échéance exigée par le serveur : item d'échéance", () => {
    const items = computeDraftChecklist(invoice({ dueDate: null }), LEGAL, CLIENT, false, NOW);

    expect(fields(items)).toContain("invoice.dueDate.legal");
  });

  it("WR-01 : un préremplissage D-16 périmé n'est pas signalé, il sera recalculé à l'émission", () => {
    const stale = invoice({
      createdAt: "2026-09-01T09:00:00.000Z",
      dueDate: "2026-10-01T00:00:00.000Z",
      transmissionRulesApply: true,
    });

    expect(fields(computeDraftChecklist(stale, LEGAL, CLIENT, false, NOW))).not.toContain("invoice.dueDate.transmission");
  });

  it("WR-01 : une échéance saisie dans le passé reste signalée quand les règles de transmission s'appliquent", () => {
    const typed = invoice({
      createdAt: "2026-09-01T09:00:00.000Z",
      dueDate: "2026-09-15T00:00:00.000Z",
      transmissionRulesApply: true,
    });

    expect(fields(computeDraftChecklist(typed, LEGAL, CLIENT, false, NOW))).toContain("invoice.dueDate.transmission");
  });

  it("brouillon standard sans catégorie : item de catégorie", () => {
    const items = computeDraftChecklist(invoice({ operationCategory: null }), LEGAL, CLIENT, false, NOW);

    expect(fields(items)).toContain("invoice.operationCategory.legal");
  });

  it("brouillon sans ligne : item des lignes", () => {
    const items = computeDraftChecklist(invoice({ lines: [] }), LEGAL, CLIENT, false, NOW);

    expect(fields(items)).toContain("invoice.lines.legal");
  });

  it("échéance passée : item de transmission seulement si le serveur applique les règles", () => {
    const past = invoice({ dueDate: "2026-11-01T00:00:00.000Z" });

    expect(fields(computeDraftChecklist(past, LEGAL, CLIENT, false, NOW))).not.toContain("invoice.dueDate.transmission");
    expect(
      fields(computeDraftChecklist({ ...past, transmissionRulesApply: true }, LEGAL, CLIENT, false, NOW)),
    ).toContain("invoice.dueDate.transmission");
  });
});
