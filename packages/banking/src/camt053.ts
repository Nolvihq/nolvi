// Lecteur CAMT.053 (ISO 20022 BkToCstmrStmt). Indépendant de l'espace de noms et de la version : seuls les noms locaux
// des éléments comptent (.001.02 à .001.08 partagent ceux lus ici). Ne garde que les crédits comptabilisés, non annulés.
// La structure est SUPPOSÉE depuis des fragments de documentation (RESEARCH) : le propriétaire vérifie un vrai export.

import { parseAmountToCents } from "./amount";
import { maxDay, parseBankDate } from "./date";
import { BankParseError } from "./errors";
import { LABEL_MAX_LENGTH, PAYER_MAX_LENGTH, cleanText, maskAccountId } from "./normalize";
import type { ParsedCredit, ParsedStatement } from "./types";
import { type XmlNode, child, childrenNamed, path, readXml, textOf } from "./xml-reader";

/** Références que les banques écrivent quand elles n'en ont pas : traitées comme absentes. */
export const CAMT_REF_PLACEHOLDERS: ReadonlySet<string> = new Set(["NOTPROVIDED", "NONREF", "NOREF"]);

const DAY_LENGTH = 10;
const MAX_DECIMALS = 2;
const POSITIVE_DECIMAL = /^[0-9]+(?:\.([0-9]*))?$/;

function invalidValue(node: XmlNode): BankParseError {
  return new BankParseError("camt_invalid_value", { line: node.line, element: node.name });
}

/** Montant d'une entrée en centimes : toujours positif, point décimal, deux décimales au plus. */
function readAmount(amt: XmlNode | undefined, entry: XmlNode): number {
  const node = amt ?? entry;
  const raw = textOf(amt);
  const match = POSITIVE_DECIMAL.exec(raw);
  if (match === null) throw invalidValue(node);
  if ((match[1] ?? "").length > MAX_DECIMALS) {
    throw new BankParseError("amount_too_precise", { line: node.line, element: node.name });
  }
  const parsed = parseAmountToCents(raw);
  if (!parsed.ok) throw invalidValue(node);
  return parsed.cents;
}

/** Premier élément `Dt` ou `DtTm` sous `parent/container`, lu comme un jour ; undefined s'il n'y en a pas. */
function dayNode(entry: XmlNode, container: string): XmlNode | undefined {
  const holder = child(entry, container);
  if (holder === undefined) return undefined;
  const dt = child(holder, "Dt") ?? child(holder, "DtTm");
  return dt !== undefined && dt.text !== "" ? dt : undefined;
}

/** Jour de valeur, à défaut jour de comptabilisation ; null si l'entrée n'a aucune date. */
function entryDayNode(entry: XmlNode): XmlNode | null {
  return dayNode(entry, "ValDt") ?? dayNode(entry, "BookgDt") ?? null;
}

function readDay(node: XmlNode): string {
  const day = parseBankDate(node.text);
  if (day === null) throw invalidValue(node);
  return day;
}

function readBankRef(entry: XmlNode): string | null {
  const raw = textOf(child(entry, "AcctSvcrRef")) || textOf(path(entry, "NtryDtls/TxDtls/Refs/AcctSvcrRef"));
  if (raw === "" || CAMT_REF_PLACEHOLDERS.has(raw.toUpperCase())) return null;
  return cleanText(raw, PAYER_MAX_LENGTH);
}

/** Toutes les parties de libellé d'une entrée, une seule fois chacune, dans l'ordre du document. */
function readLabel(entry: XmlNode): string {
  const parts: string[] = [];
  const txDetails = childrenNamed(entry, "NtryDtls").flatMap((details) => childrenNamed(details, "TxDtls"));
  for (const tx of txDetails) {
    const remittance = child(tx, "RmtInf");
    if (remittance !== undefined) {
      for (const unstructured of childrenNamed(remittance, "Ustrd")) parts.push(unstructured.text);
      for (const structured of childrenNamed(remittance, "Strd")) {
        parts.push(textOf(path(structured, "CdtrRefInf/Ref")));
      }
    }
    parts.push(textOf(child(tx, "AddtlTxInf")));
  }
  parts.push(textOf(child(entry, "AddtlNtryInf")));
  const unique = parts.filter((part, index) => part !== "" && parts.indexOf(part) === index);
  return cleanText(unique.join(" "), LABEL_MAX_LENGTH);
}

function readPayer(entry: XmlNode): string | null {
  for (const details of childrenNamed(entry, "NtryDtls")) {
    for (const tx of childrenNamed(details, "TxDtls")) {
      const name = textOf(path(tx, "RltdPties/Dbtr/Nm")) || textOf(path(tx, "RltdPties/Dbtr/Pty/Nm"));
      if (name !== "") return cleanText(name, PAYER_MAX_LENGTH) || null;
    }
  }
  return null;
}

function entryStatus(entry: XmlNode): string {
  const status = child(entry, "Sts");
  return (textOf(status) || textOf(child(status ?? entry, "Cd"))).toUpperCase();
}

/** Une entrée est un crédit à retenir : comptabilisée, créditrice, non annulée. */
function isBookedCredit(entry: XmlNode): boolean {
  return (
    entryStatus(entry) === "BOOK" &&
    textOf(child(entry, "CdtDbtInd")).toUpperCase() === "CRDT" &&
    textOf(child(entry, "RvslInd")).toLowerCase() !== "true"
  );
}

function readCredit(entry: XmlNode, accountId: string | null, accountCurrency: string): ParsedCredit | null {
  const amt = child(entry, "Amt");
  const amountCents = readAmount(amt, entry);
  if (amountCents === 0) return null;
  const currency = (amt?.attrs["Ccy"] ?? accountCurrency).toUpperCase();
  if (currency === "") throw invalidValue(amt ?? entry);
  const dayNodeOfEntry = entryDayNode(entry);
  if (dayNodeOfEntry === null) throw new BankParseError("camt_invalid_value", { line: entry.line, element: "ValDt" });
  return {
    accountId,
    valueDay: readDay(dayNodeOfEntry),
    amountCents,
    currency,
    label: readLabel(entry),
    payerName: readPayer(entry),
    bankRef: readBankRef(entry),
  };
}

interface StatementRead {
  accountId: string | null;
  credits: ParsedCredit[];
  skipped: number;
  periodFrom: string | null;
  periodTo: string | null;
}

function dayOfDateTime(node: XmlNode | undefined): string | null {
  if (node === undefined || node.text === "") return null;
  const day = parseBankDate(node.text.slice(0, DAY_LENGTH));
  if (day === null) throw invalidValue(node);
  return day;
}

/** Période d'un relevé : FrToDt, sinon dates des entrées (débits compris), sinon date de création. */
function readPeriod(stmt: XmlNode, entryDays: readonly string[]): { from: string | null; to: string | null } {
  const range = child(stmt, "FrToDt");
  const sortedDays = [...entryDays].sort();
  const from = dayOfDateTime(range && child(range, "FrDtTm")) ?? sortedDays[0] ?? null;
  const to =
    dayOfDateTime(range && child(range, "ToDtTm")) ??
    sortedDays[sortedDays.length - 1] ??
    dayOfDateTime(child(stmt, "CreDtTm"));
  return { from, to };
}

function readStatementBlock(stmt: XmlNode): StatementRead {
  const accountId = textOf(path(stmt, "Acct/Id/IBAN")) || textOf(path(stmt, "Acct/Id/Othr/Id")) || null;
  const accountCurrency = textOf(path(stmt, "Acct/Ccy"));
  const credits: ParsedCredit[] = [];
  const entryDays: string[] = [];
  let skipped = 0;

  for (const entry of childrenNamed(stmt, "Ntry")) {
    const dated = entryDayNode(entry);
    // Un jour illisible sur une entrée écartée ne bloque pas le relevé ; sur un crédit retenu, readCredit le refuse.
    const day = dated === null ? null : parseBankDate(dated.text);
    if (day !== null) entryDays.push(day);

    const credit = isBookedCredit(entry) ? readCredit(entry, accountId, accountCurrency) : null;
    if (credit === null) skipped += 1;
    else credits.push(credit);
  }

  const period = readPeriod(stmt, entryDays);
  return { accountId, credits, skipped, periodFrom: period.from, periodTo: period.to };
}

/** Lit un relevé CAMT.053 : crédits comptabilisés seulement, période sur toutes les entrées. */
export function parseCamt053(text: string): ParsedStatement {
  const root = readXml(text);
  const container = child(root, "BkToCstmrStmt");
  const statements = container === undefined ? [] : childrenNamed(container, "Stmt");
  if (statements.length === 0) throw new BankParseError("camt_no_statement");

  const reads = statements.map(readStatementBlock);
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  for (const read of reads) {
    if (read.periodFrom !== null && (periodFrom === null || read.periodFrom < periodFrom)) periodFrom = read.periodFrom;
    if (read.periodTo !== null) periodTo = periodTo === null ? read.periodTo : maxDay(periodTo, read.periodTo);
  }
  if (periodTo === null) throw new BankParseError("no_statement_date");

  const firstAccount = reads[0]?.accountId ?? null;
  return {
    format: "CAMT053",
    accountLabel: firstAccount === null ? null : maskAccountId(firstAccount),
    periodFrom,
    periodTo,
    credits: reads.flatMap((read) => read.credits),
    skippedNonCredit: reads.reduce((total, read) => total + read.skipped, 0),
  };
}
