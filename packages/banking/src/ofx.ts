// Lecteur OFX 1.x (SGML, feuilles souvent non fermées) et 2.x (XML). Un crédit est une transaction dont TRNAMT est
// strictement positif : jamais décidé par TRNTYPE. La structure est SUPPOSÉE (RESEARCH, libofx) : le propriétaire
// vérifie un vrai export à la recette.

import { parseAmountToCents } from "./amount";
import { maxDay, parseBankDate } from "./date";
import { BankParseError, type BankParseErrorCode } from "./errors";
import { LABEL_MAX_LENGTH, PAYER_MAX_LENGTH, cleanText, maskAccountId } from "./normalize";
import type { ParsedCredit, ParsedStatement } from "./types";
import { child, childrenNamed, decodeReferencesLeniently, lineOfOffset, path, readXml } from "./xml-reader";

type HeaderTag = "ACCTID" | "CURDEF" | "DTSTART" | "DTEND";
type TransactionTag = "DTPOSTED" | "TRNAMT" | "FITID" | "NAME" | "MEMO";

const HEADER_TAGS: ReadonlySet<string> = new Set<HeaderTag>(["ACCTID", "CURDEF", "DTSTART", "DTEND"]);
const TRANSACTION_TAGS: ReadonlySet<string> = new Set<TransactionTag>(["DTPOSTED", "TRNAMT", "FITID", "NAME", "MEMO"]);

// Un relevé de carte : les montants positifs y sont des paiements par carte, pas des virements de clients.
const CREDIT_CARD_MARKER = /<(?:CREDITCARDMSGSRSV1|CCSTMTRS)[\s>/]/;
const SGML_LEAF = /<([A-Z0-9.]+)>([^<]*)/g;
const DAY_DIGITS = /^(\d{8})/;

/** Position d'un nœud dans le texte : ligne connue (XML) ou offset (SGML, ligne calculée seulement en cas d'erreur). */
interface Location {
  line?: number;
  offset?: number;
}

interface Leaf extends Location {
  value: string;
}

interface RawTransaction {
  at: Location;
  leaves: Partial<Record<TransactionTag, Leaf>>;
}

interface RawStatement {
  at: Location;
  header: Partial<Record<HeaderTag, Leaf>>;
  transactions: RawTransaction[];
}

interface StatementRead {
  accountId: string | null;
  credits: ParsedCredit[];
  skipped: number;
  periodFrom: string | null;
  periodTo: string | null;
}

function failure(code: BankParseErrorCode, at: Location, element: string, text: string): BankParseError {
  const line = at.line ?? (at.offset === undefined ? undefined : lineOfOffset(text, at.offset));
  return new BankParseError(code, line === undefined ? { element } : { line, element });
}

// --- Lecture SGML (1.x) -----------------------------------------------------------------------------------------

/** Parcourt les feuilles `<TAG>valeur` d'un fragment ; `base` est l'offset du fragment dans le texte complet. */
function scanLeaves(fragment: string, base: number, wanted: ReadonlySet<string>): [string, Leaf][] {
  const found: [string, Leaf][] = [];
  SGML_LEAF.lastIndex = 0;
  for (let m = SGML_LEAF.exec(fragment); m !== null; m = SGML_LEAF.exec(fragment)) {
    const tag = m[1] ?? "";
    if (!wanted.has(tag)) continue;
    const value = decodeReferencesLeniently(m[2] ?? "").replace(/\s+/g, " ").trim();
    found.push([tag, { value, offset: base + m.index }]);
  }
  return found;
}

/** Première feuille de chaque balise : en SGML une balise absente de l'agrégat ne doit pas être prise plus loin. */
function firstLeaves<T extends string>(leaves: readonly [string, Leaf][]): Partial<Record<T, Leaf>> {
  const out: Partial<Record<string, Leaf>> = {};
  for (const [tag, leaf] of leaves) if (out[tag] === undefined) out[tag] = leaf;
  return out as Partial<Record<T, Leaf>>;
}

function readSgmlBlock(text: string, start: number, end: number): RawStatement {
  const block = text.slice(start, end);
  const firstTransaction = block.indexOf("<STMTTRN>");
  const headerEnd = firstTransaction === -1 ? block.length : firstTransaction;
  const header = firstLeaves<HeaderTag>(scanLeaves(block.slice(0, headerEnd), start, HEADER_TAGS));

  const transactions: RawTransaction[] = [];
  const listEnd = firstTransaction === -1 ? -1 : block.indexOf("</BANKTRANLIST>", firstTransaction);
  for (let at = firstTransaction; at !== -1; ) {
    const next = block.indexOf("<STMTTRN>", at + 1);
    const limit = next !== -1 ? next : block.length;
    // Le segment est borné avant toute recherche de balise fermante : lecture linéaire même sans `</STMTTRN>`.
    const segment = block.slice(at, listEnd > at ? Math.min(limit, listEnd) : limit);
    const close = segment.indexOf("</STMTTRN>");
    const body = close === -1 ? segment : segment.slice(0, close);
    transactions.push({
      at: { offset: start + at },
      leaves: firstLeaves<TransactionTag>(scanLeaves(body, start + at, TRANSACTION_TAGS)),
    });
    at = next;
  }
  return { at: { offset: start }, header, transactions };
}

function readSgmlStatements(text: string): RawStatement[] {
  const starts: number[] = [];
  for (let at = text.indexOf("<STMTRS>"); at !== -1; at = text.indexOf("<STMTRS>", at + 1)) starts.push(at);
  return starts.map((start, index) => readSgmlBlock(text, start, starts[index + 1] ?? text.length));
}

// --- Lecture XML (2.x) ------------------------------------------------------------------------------------------

function xmlLeaf(node: ReturnType<typeof child>): Leaf | undefined {
  return node === undefined ? undefined : { value: node.text, line: node.line };
}

function readXmlStatements(text: string): RawStatement[] {
  const root = readXml(text);
  const responses = childrenNamed(root, "BANKMSGSRSV1").flatMap((messages) => childrenNamed(messages, "STMTTRNRS"));
  const statements = responses.flatMap((response) => childrenNamed(response, "STMTRS"));
  return statements.map((stmt) => {
    const header: Partial<Record<HeaderTag, Leaf>> = {};
    const entries: [HeaderTag, Leaf | undefined][] = [
      ["ACCTID", xmlLeaf(path(stmt, "BANKACCTFROM/ACCTID"))],
      ["CURDEF", xmlLeaf(child(stmt, "CURDEF"))],
      ["DTSTART", xmlLeaf(path(stmt, "BANKTRANLIST/DTSTART"))],
      ["DTEND", xmlLeaf(path(stmt, "BANKTRANLIST/DTEND"))],
    ];
    for (const [tag, leaf] of entries) if (leaf !== undefined) header[tag] = leaf;

    const list = child(stmt, "BANKTRANLIST");
    const transactions = (list === undefined ? [] : childrenNamed(list, "STMTTRN")).map((tx): RawTransaction => {
      const leaves: Partial<Record<TransactionTag, Leaf>> = {};
      for (const tag of TRANSACTION_TAGS) {
        const leaf = xmlLeaf(child(tx, tag));
        if (leaf !== undefined) leaves[tag as TransactionTag] = leaf;
      }
      return { at: { line: tx.line }, leaves };
    });
    return { at: { line: stmt.line }, header, transactions };
  });
}

// --- Conversion commune -----------------------------------------------------------------------------------------

function readDay(leaf: Leaf, element: string, text: string): string {
  const digits = DAY_DIGITS.exec(leaf.value)?.[1];
  const day = digits === undefined ? null : parseBankDate(digits);
  if (day === null) throw failure("ofx_invalid_value", leaf, element, text);
  return day;
}

function readCents(leaf: Leaf, text: string): number {
  const parsed = parseAmountToCents(leaf.value);
  if (parsed.ok) return parsed.cents;
  // En OFX le point est toujours décimal : « 1.234 » a trois décimales, ce n'est pas un millier ambigu.
  const code = parsed.reason === "invalid" ? "ofx_invalid_value" : "amount_too_precise";
  throw failure(code, leaf, "TRNAMT", text);
}

function readCredit(tx: RawTransaction, raw: RawStatement, cents: number, day: string, text: string): ParsedCredit {
  const currencyLeaf = raw.header.CURDEF;
  if (currencyLeaf === undefined || currencyLeaf.value === "") throw failure("ofx_invalid_value", raw.at, "CURDEF", text);
  const name = tx.leaves.NAME?.value ?? "";
  const memo = tx.leaves.MEMO?.value ?? "";
  const parts = name === memo ? [name] : [name, memo];
  return {
    accountId: raw.header.ACCTID?.value || null,
    valueDay: day,
    amountCents: cents,
    currency: currencyLeaf.value.toUpperCase(),
    label: cleanText(parts.filter((part) => part !== "").join(" "), LABEL_MAX_LENGTH),
    payerName: cleanText(name, PAYER_MAX_LENGTH) || null,
    bankRef: cleanText(tx.leaves.FITID?.value ?? "", PAYER_MAX_LENGTH) || null,
  };
}

function readStatementBlock(raw: RawStatement, text: string): StatementRead {
  const credits: ParsedCredit[] = [];
  const days: string[] = [];
  let skipped = 0;

  for (const tx of raw.transactions) {
    const amountLeaf = tx.leaves.TRNAMT;
    const postedLeaf = tx.leaves.DTPOSTED;
    if (amountLeaf === undefined) throw failure("ofx_invalid_value", tx.at, "TRNAMT", text);
    if (postedLeaf === undefined) throw failure("ofx_invalid_value", tx.at, "DTPOSTED", text);
    const cents = readCents(amountLeaf, text);
    const day = readDay(postedLeaf, "DTPOSTED", text);
    days.push(day);
    if (cents <= 0) skipped += 1;
    else credits.push(readCredit(tx, raw, cents, day, text));
  }

  const sorted = [...days].sort();
  const startLeaf = raw.header.DTSTART;
  const endLeaf = raw.header.DTEND;
  return {
    accountId: raw.header.ACCTID?.value || null,
    credits,
    skipped,
    periodFrom: startLeaf === undefined ? (sorted[0] ?? null) : readDay(startLeaf, "DTSTART", text),
    periodTo: endLeaf === undefined ? (sorted[sorted.length - 1] ?? null) : readDay(endLeaf, "DTEND", text),
  };
}

function isXmlOfx(text: string): boolean {
  return text.includes("<?OFX") || text.trimStart().startsWith("<?xml");
}

/** Lit un relevé OFX 1.x ou 2.x : crédits de TRNAMT > 0, période sur toutes les transactions, débits compris. */
export function parseOfx(text: string): ParsedStatement {
  if (CREDIT_CARD_MARKER.test(text)) throw new BankParseError("ofx_credit_card_unsupported");
  const statements = isXmlOfx(text) ? readXmlStatements(text) : readSgmlStatements(text);
  if (statements.length === 0) throw new BankParseError("ofx_no_statement");

  const reads = statements.map((statement) => readStatementBlock(statement, text));
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  for (const read of reads) {
    if (read.periodFrom !== null && (periodFrom === null || read.periodFrom < periodFrom)) periodFrom = read.periodFrom;
    if (read.periodTo !== null) periodTo = periodTo === null ? read.periodTo : maxDay(periodTo, read.periodTo);
  }
  if (periodTo === null) throw new BankParseError("no_statement_date");

  const firstAccount = reads[0]?.accountId ?? null;
  return {
    format: "OFX",
    accountLabel: firstAccount === null ? null : maskAccountId(firstAccount),
    periodFrom,
    periodTo,
    credits: reads.flatMap((read) => read.credits),
    skippedNonCredit: reads.reduce((total, read) => total + read.skipped, 0),
  };
}
