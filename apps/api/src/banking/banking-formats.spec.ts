import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BankImportResultDto, BankTransactionDto, BankTransactionListDto } from "@nolvi/shared";
import frBanking from "../i18n/fr/banking.json";
import { bootTestApp } from "../test-app";
import { setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-01 et BANK-02 : chaque format de relevé traverse le vrai endpoint avec les fixtures du paquet banking
// (jamais copiées) : CAMT.053 (.02 et .08 préfixé), OFX 1.x en windows-1252, OFX 2.x, trois dispositions CSV.
// Postgres RÉEL, aucun mock. Huit imports en tout, le throttle est donc coupé : la limite est testée à part dans
// banking-upload-limits.spec.ts.

const CREATE_ORG = "/api/auth/organization/create";

function fixture(name: string): Buffer {
  return readFileSync(new URL(`../../../../packages/banking/src/__fixtures__/${name}`, import.meta.url));
}

describe("e2e BANK-01/02 : tous les formats par HTTP (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let orgCount = 0;

  // Une org neuve par format : les fixtures partagent des références et des montants, les empreintes ne doivent pas
  // se rencontrer d'un test à l'autre.
  async function freshOrg(): Promise<string> {
    orgCount += 1;
    const name = `Formats${orgCount}`;
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, ownerCookie, orgId);
    return orgId;
  }

  async function upload(content: Buffer, filename: string): Promise<BankImportResultDto> {
    const form = new FormData();
    form.append("file", new Blob([content]), filename);
    const res = await fetch(`${app.baseUrl}/api/banking/imports`, {
      method: "POST",
      headers: { cookie: ownerCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    return (await res.json()) as BankImportResultDto;
  }

  async function credits(): Promise<BankTransactionDto[]> {
    const res = await fetch(`${app.baseUrl}/api/banking/transactions`, { headers: { cookie: ownerCookie } });
    expect(res.status).toBe(200);
    return ((await res.json()) as BankTransactionListDto).items;
  }

  // Le crédit dont le libellé contient `fragment`, avec ses valeurs lues.
  function pick(items: BankTransactionDto[], fragment: string): BankTransactionDto | undefined {
    return items.find((item) => item.label.includes(fragment));
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
    const owner = await signup(app, "fm-owner");
    ownerCookie = owner.cookie;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("CAMT.053", () => {
    it("version .02 : trois crédits comptabilisés, puis le même fichier une seconde fois ne crée rien (BANK-02)", async () => {
      await freshOrg();

      const first = await upload(fixture("camt053-v02.xml"), "releve-camt.xml");
      expect(first).toMatchObject({ format: "CAMT053", parsedCredits: 3, created: 3, duplicates: 0, skippedNonCredit: 3 });
      expect(first.periodTo).toBe("2026-12-08");
      const items = await credits();
      expect(items).toHaveLength(3);
      expect(pick(items, "PAIEMENT FACTURE FA-2026-0001")).toMatchObject({
        valueDate: "2026-12-05",
        amount: "1200.00",
        currency: "EUR",
        payerName: "SARL EXEMPLE & FILS",
      });

      const second = await upload(fixture("camt053-v02.xml"), "releve-camt.xml");
      expect(second).toMatchObject({ format: "CAMT053", parsedCredits: 3, created: 0, duplicates: 3 });
      expect(await credits()).toHaveLength(3);
    });

    it("version .08, espace de noms préfixé : un crédit, nom du payeur accentué", async () => {
      await freshOrg();

      const result = await upload(fixture("camt053-v08-prefixed.xml"), "releve-v08.xml");

      expect(result).toMatchObject({ format: "CAMT053", parsedCredits: 1, created: 1, skippedNonCredit: 1 });
      expect(pick(await credits(), "PAIEMENT FACTURE FA-2026-0001")).toMatchObject({
        valueDate: "2026-12-05",
        amount: "1200.00",
        payerName: "Société Exemple & Fils",
      });
    });
  });

  describe("OFX", () => {
    it("OFX 1.x enregistré en windows-1252 : le nom accentué du payeur n'est pas déformé", async () => {
      await freshOrg();
      const text = fixture("ofx1-sgml.ofx")
        .toString("utf8")
        .replace("<NAME>SARL EXEMPLE<MEMO>", "<NAME>Société Générale Exemple<MEMO>");
      expect(text).toContain("Société Générale Exemple");

      const result = await upload(Buffer.from(text, "latin1"), "releve.ofx");

      expect(result).toMatchObject({ format: "OFX", parsedCredits: 1, created: 1, skippedNonCredit: 1 });
      expect(pick(await credits(), "VIR FA 2026 0001")).toMatchObject({
        valueDate: "2026-12-05",
        amount: "1200.00",
        payerName: "Société Générale Exemple",
      });
    });

    it("OFX 2.x (XML) : même crédit que l'OFX 1.x équivalent", async () => {
      await freshOrg();

      const result = await upload(fixture("ofx2.ofx"), "releve-v2.ofx");

      expect(result).toMatchObject({ format: "OFX", parsedCredits: 1, created: 1 });
      expect(pick(await credits(), "VIR FA 2026 0001")).toMatchObject({
        valueDate: "2026-12-05",
        amount: "1200.00",
        payerName: "SARL EXEMPLE",
      });
    });
  });

  describe("CSV : trois dispositions", () => {
    it("point-virgule, colonnes débit et crédit séparées, préambule de compte", async () => {
      await freshOrg();

      const result = await upload(fixture("csv-semicolon-debit-credit.csv"), "export.csv");

      expect(result).toMatchObject({ format: "CSV", parsedCredits: 2, created: 2, skippedNonCredit: 3 });
      const items = await credits();
      expect(pick(items, "VIR SARL EXEMPLE FA-2026-0001")).toMatchObject({ valueDate: "2026-12-05", amount: "1200.00" });
      expect(pick(items, "VIR CLIENT DEMO FA-2026-0002")).toMatchObject({ valueDate: "2026-12-15", amount: "350.50" });
    });

    it("virgule, colonne d'état : date d'exécution, lignes en attente ou annulées ignorées", async () => {
      await freshOrg();

      const result = await upload(fixture("csv-comma-state.csv"), "export.csv");

      expect(result).toMatchObject({ format: "CSV", parsedCredits: 2, created: 2, skippedNonCredit: 3 });
      const items = await credits();
      expect(pick(items, "Payment from SARL EXEMPLE FA-2026-0005")).toMatchObject({ valueDate: "2026-12-02", amount: "250.00" });
      expect(pick(items, "Payment from AUTRE CLIENT FA-2026-0007")).toMatchObject({ valueDate: "2026-12-09", amount: "60.00" });
    });

    it("virgule, date de valeur prioritaire, payeur et référence de paiement lus", async () => {
      await freshOrg();

      const result = await upload(fixture("csv-comma-value-date.csv"), "export.csv");

      expect(result).toMatchObject({ format: "CSV", parsedCredits: 2, created: 2, skippedNonCredit: 1 });
      const items = await credits();
      expect(pick(items, "Facture FA-2026-0008")).toMatchObject({
        valueDate: "2026-12-05",
        amount: "300.00",
        payerName: "SARL EXEMPLE",
        label: "Facture FA-2026-0008",
      });
      expect(pick(items, "Invoice FA-2026-0009")).toMatchObject({ valueDate: "2026-12-08", amount: "100.00" });
    });

    it("guillemet ouvert jamais fermé : 400 csv_unterminated_quote avec la ligne, rien n'est écrit (T-05-11)", async () => {
      const orgId = await freshOrg();
      const csv = ["Date;Libellé;Montant", '05/12/2026;"FA-2026-0001 oops;10,00', "06/12/2026;B;20,00", "07/12/2026;C;30,00"].join("\n");
      const form = new FormData();
      form.append("file", new Blob([csv]), "export.csv");

      const res = await fetch(`${app.baseUrl}/api/banking/imports`, { method: "POST", headers: { cookie: ownerCookie }, body: form });

      expect(res.status).toBe(400);
      const body = (await res.json()) as { message: string };
      expect(body.message).toBe(frBanking.parse.csv_unterminated_quote.replace("{line}", "2"));
      expect(await app.basePrisma.bankStatementImport.count({ where: { orgId } })).toBe(0);
      expect(await app.basePrisma.bankTransaction.count({ where: { orgId } })).toBe(0);
    });
  });
});
