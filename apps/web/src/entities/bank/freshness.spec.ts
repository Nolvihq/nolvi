import { describe, expect, it } from "vitest";
import type { InvoiceBankInfoDto } from "@nolvi/shared";
import { bankFreshness } from "./freshness";

// Modèle de vue de la fraîcheur du relevé : le serveur décide des drapeaux, le web choisit le texte.

function bank(over: Partial<InvoiceBankInfoDto>): InvoiceBankInfoDto {
  return { statementUpTo: null, transferPending: false, statementBeforeDueDate: false, ...over };
}

describe("bankFreshness", () => {
  it("aucun relevé importé : ligne « aucun » et avertissement de relevé absent", () => {
    expect(bankFreshness(bank({}))).toEqual({
      line: "none",
      date: null,
      warning: "no_statement",
      pending: false,
    });
  });

  it("relevé antérieur à l'échéance : date et avertissement d'antériorité", () => {
    expect(bankFreshness(bank({ statementUpTo: "2026-12-08", statementBeforeDueDate: true }))).toEqual({
      line: "up_to",
      date: "2026-12-08",
      warning: "before_due",
      pending: false,
    });
  });

  it("virement en attente avec un relevé à jour : pas d'avertissement, pending vrai", () => {
    expect(bankFreshness(bank({ statementUpTo: "2026-12-08", transferPending: true }))).toEqual({
      line: "up_to",
      date: "2026-12-08",
      warning: null,
      pending: true,
    });
  });

  it("relevé à jour et rien en attente : seulement la date", () => {
    expect(bankFreshness(bank({ statementUpTo: "2026-12-09" }))).toEqual({
      line: "up_to",
      date: "2026-12-09",
      warning: null,
      pending: false,
    });
  });
});
