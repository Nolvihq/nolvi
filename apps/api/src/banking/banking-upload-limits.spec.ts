import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BankImportResultDto, BankTransactionListDto } from "@nolvi/shared";
import { BANK_FILE_MAX_BYTES, parisToday } from "@nolvi/shared";
import enBanking from "../i18n/en/banking.json";
import frBanking from "../i18n/fr/banking.json";
import { bootTestApp } from "../test-app";
import { setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-01 et BANK-06 (refus d'upload) : taille, extension, fichier absent, attaque XXE, fichier illisible, relevé
// vide, relevé sans crédit, langue du message, puis limite de débit. Postgres RÉEL, aucun mock. Le throttle RESTE
// ACTIF : la limite est de 10 imports par minute et par application de test, ce fichier fait exactement 11 appels
// d'import (le dernier doit répondre 429). Un nouvel import dans ce fichier doit remplacer un des appels ci-dessous,
// ou le cas 429 tombe à côté.

const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_DAY = 86_400_000;

function shiftDay(day: string, deltaDays: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + deltaDays * MS_PER_DAY).toISOString().slice(0, 10);
}

// YYYY-MM-DD -> DD/MM/YYYY (format français des exports de banque).
function frenchDate(day: string): string {
  const [year, month, dayOfMonth] = day.split("-");
  return `${dayOfMonth}/${month}/${year}`;
}

describe("e2e BANK-01/06 : refus d'upload et limite de débit (Postgres réel, throttle actif)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let orgId: string;

  const today = parisToday(new Date());
  const validCsv = `Date;Libellé;Montant\n${frenchDate(today)};VIREMENT SARL DUPONT;120,00\n`;

  function upload(content: Buffer | string | null, filename = "releve.csv", headers: Record<string, string> = {}): Promise<Response> {
    const form = new FormData();
    if (content !== null) form.append("file", new Blob([content]), filename);
    return fetch(`${app.baseUrl}/api/banking/imports`, {
      method: "POST",
      headers: { cookie: ownerCookie, ...headers },
      body: form,
    });
  }

  const countTransactions = (): Promise<number> => app.basePrisma.bankTransaction.count({ where: { orgId } });
  const countImports = (): Promise<number> => app.basePrisma.bankStatementImport.count({ where: { orgId } });

  // Le refus ne laisse ni relevé ni crédit.
  async function expectNothingWritten(): Promise<void> {
    expect(await countImports()).toBe(0);
    expect(await countTransactions()).toBe(0);
  }

  async function messageOf(res: Response): Promise<{ message: string; i18nKey?: string }> {
    return (await res.json()) as { message: string; i18nKey?: string };
  }

  beforeAll(async () => {
    app = await bootTestApp();
    const owner = await signup(app, "ul-owner");
    ownerCookie = owner.cookie;
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ name: "LimitsOrg", slug: `limitsorg-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, ownerCookie, orgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("appel 1 : un fichier de 5 Mo + 1 octet répond 413, rien n'est écrit (T-05-30)", async () => {
    const res = await upload(Buffer.alloc(BANK_FILE_MAX_BYTES + 1, "a"));

    expect(res.status).toBe(413);
    await expectNothingWritten();
  });

  it("appel 2 : un fichier .pdf répond 400 avec le message de banking.upload.no_file", async () => {
    const res = await upload(validCsv, "releve.pdf");

    expect(res.status).toBe(400);
    expect((await messageOf(res)).message).toBe(frBanking.upload.no_file);
    await expectNothingWritten();
  });

  it("appel 3 : aucun champ fichier répond 400 avec le message de banking.upload.no_file", async () => {
    const res = await upload(null);

    expect(res.status).toBe(400);
    expect((await messageOf(res)).message).toBe(frBanking.upload.no_file);
  });

  it("appel 4 : une charge XXE envoyée comme releve.xml répond 400 avec le message de banking.parse.xml_forbidden_declaration, rien n'est écrit (T-05-31)", async () => {
    const xxe = [
      '<?xml version="1.0"?>',
      '<!DOCTYPE Document [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>',
      '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>',
      "<Ntry><AddtlNtryInf>&xxe;</AddtlNtryInf></Ntry>",
      "</Stmt></BkToCstmrStmt></Document>",
    ].join("\n");

    const res = await upload(xxe, "releve.xml");

    expect(res.status).toBe(400);
    const body = await messageOf(res);
    expect(body.message).toBe(frBanking.parse.xml_forbidden_declaration.replace("{line}", "2"));
    expect(body.i18nKey).toBeUndefined();
    await expectNothingWritten();
  });

  it("appel 5 : un montant « 1.234 » à la ligne 4 répond 400 avec le message traduit et la ligne, rien n'est écrit", async () => {
    const csv = ["Date;Libellé;Montant", `${frenchDate(today)};A;10,00`, `${frenchDate(today)};B;20,00`, `${frenchDate(today)};C;1.234`].join("\n");

    const res = await upload(csv);

    expect(res.status).toBe(400);
    expect((await messageOf(res)).message).toBe(frBanking.parse.csv_ambiguous_amount.replace("{line}", "4"));
    await expectNothingWritten();
  });

  it("appel 6 : un fichier vide répond 400 avec le message de banking.parse.empty_file", async () => {
    const res = await upload(Buffer.alloc(0));

    expect(res.status).toBe(400);
    expect((await messageOf(res)).message).toBe(frBanking.parse.empty_file);
    await expectNothingWritten();
  });

  it("appel 7 : du HTML envoyé comme releve.txt répond 400 avec le message de banking.parse.unknown_format", async () => {
    const res = await upload("<html><body>pas un relevé</body></html>", "releve.txt");

    expect(res.status).toBe(400);
    expect((await messageOf(res)).message).toBe(frBanking.parse.unknown_format);
    await expectNothingWritten();
  });

  it("appel 8 : un CAMT sans aucun crédit est enregistré, aucune transaction, et la fin de période avance", async () => {
    const upTo = shiftDay(today, -2);
    const camt = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>',
      `<FrToDt><FrDtTm>${shiftDay(today, -9)}T00:00:00</FrDtTm><ToDtTm>${upTo}T23:59:59</ToDtTm></FrToDt>`,
      `<Ntry><Amt Ccy="EUR">49.90</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${upTo}</Dt></BookgDt><ValDt><Dt>${upTo}</Dt></ValDt></Ntry>`,
      "</Stmt></BkToCstmrStmt></Document>",
    ].join("\n");

    const res = await upload(camt, "debits.xml");

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ format: "CAMT053", parsedCredits: 0, created: 0, skippedNonCredit: 1, periodTo: upTo });
    expect(await countImports()).toBe(1);
    expect(await countTransactions()).toBe(0);
    const listed = await fetch(`${app.baseUrl}/api/banking/transactions`, { headers: { cookie: ownerCookie } });
    expect(((await listed.json()) as BankTransactionListDto).statementUpTo).toBe(upTo);
  });

  it("appel 9 : avec Accept-Language en, le message du montant ambigu est en anglais avec la ligne", async () => {
    const csv = ["Date;Libellé;Montant", `${frenchDate(today)};A;10,00`, `${frenchDate(today)};B;20,00`, `${frenchDate(today)};C;1.234`].join("\n");

    const res = await upload(csv, "releve.csv", { "accept-language": "en" });

    expect(res.status).toBe(400);
    expect((await messageOf(res)).message).toBe(enBanking.parse.csv_ambiguous_amount.replace("{line}", "4"));
  });

  it("appel 10 : un petit relevé valide passe, le 11e import de la minute répond 429 (T-05-30)", async () => {
    const accepted = await upload(validCsv);
    expect(accepted.status).toBe(200);
    expect(((await accepted.json()) as BankImportResultDto).created).toBe(1);

    const refused = await upload(validCsv);

    expect(refused.status).toBe(429);
  });
});
