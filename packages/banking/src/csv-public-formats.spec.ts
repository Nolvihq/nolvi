import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv";

// En-têtes recopiés tels quels d'exemples d'export publiés dans des dépôts open source (BNP, Crédit Agricole, Qonto,
// Revolut), relevés le 2026-12-10. Les lignes sont inventées : seuls les noms de colonnes viennent des exemples. Ce
// spec fige la reconnaissance de ces formats sans recopier les fichiers d'origine.

const BNP = [
  "Date operation;Date de valeur;Libelle;Debit;Credit",
  "02/07/2026;02/07/2026;CARTE 01/07 SUPERMARCHE;-42,15;",
  "05/07/2026;05/07/2026;VIR SEPA RECU ACME FA-2026-0007;;1 200,00",
].join("\n");

const CREDIT_AGRICOLE = [
  "Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation",
  "30/09/2025;OPERATEUR TELECOM;PRLV OPERATEUR TELECOM;REF1;REF1-;Prelevement;Logement;Internet;-42,99;;30/09/2025;30/09/2025;0",
  "29/09/2025;ACME SAS;VIR SEPA ACME SAS;REF2;FA-2026-0007;Virement recu;A categoriser;Virement recu;;+2896,40;29/09/2025;29/09/2025;0",
].join("\n");

const QONTO = [
  "Transaction ID,Reference,Counterparty name,Card holder name,Category,Amount,Currency,Local amount,Local currency,Payment date,Settlement date,Operation type,Payment method,Status",
  "tx-1,Frais tenue de compte,Banque,,fees,-12.50,EUR,-12.50,EUR,2026-01-15 08:00:12,2026-01-15 08:00:12,direct_debit,SEPA,completed",
  "tx-2,FA-2026-0007,Acme SAS,,sales,1200.00,EUR,1200.00,EUR,2026-01-27 10:00:00,2026-01-28 03:00:00,transfer,SEPA,completed",
].join("\n");

const REVOLUT = [
  "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance",
  "CARD_PAYMENT,Current,2023-10-14 05:19:01,2023-10-15 08:00:00,Taxi,-37.42,0.00,EUR,COMPLETED,100.00",
  "TRANSFER,Current,2023-10-16 09:00:00,2023-10-16 09:00:05,Acme SAS FA-2026-0007,1200.00,0.00,EUR,COMPLETED,1300.00",
].join("\n");

describe("formats CSV publics de banques françaises et néobanques", () => {
  it.each([
    ["BNP", BNP, "2026-07-05", 120000],
    ["Crédit Agricole", CREDIT_AGRICOLE, "2025-09-29", 289640],
    ["Qonto", QONTO, "2026-01-28", 120000],
    ["Revolut", REVOLUT, "2023-10-16", 120000],
  ])("%s : un seul crédit lu, le débit est écarté", (_bank, text, day, cents) => {
    const statement = parseCsv(text);
    expect(statement.credits).toHaveLength(1);
    expect(statement.skippedNonCredit).toBe(1);
    expect(statement.credits[0]).toMatchObject({ valueDay: day, amountCents: cents, currency: "EUR" });
    expect(statement.credits[0].label).toContain("FA-2026-0007");
  });
});
