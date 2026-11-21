import { Logger } from "@nestjs/common";
import { describeError } from "@kessel/auth";
import { db } from "@kessel/db";
import { facturxPdfKey, type StorageService } from "@kessel/proposals";
import type { InvoicePdfService } from "@kessel/invoicing";
import type { InvoicesReadService } from "../invoices/invoices-read.service";
import { addBinaryEntry, type ZipStream } from "./export-zip";

// Documents de l'organisation dans l'archive d'export RGPD (D-19) : PDF des factures et avoirs émis, Factur-X.
// Règle de fond : un document introuvable ou impossible à rendre est listé dans `missing` (manifest.json) et
// n'interrompt jamais l'export. Seules les erreurs d'ÉCRITURE dans l'archive remontent : flux fermé (délai
// global, envoi en échec), il ne reste alors rien à sauver et continuer ne ferait que gaspiller des rendus.

export interface MissingDocument {
  kind: string;
  id: string;
  reason: string;
}

export interface AddedDocuments {
  files: string[];
  missing: MissingDocument[];
}

export interface ExportDocumentDeps {
  storage: Pick<StorageService, "getInvoicePdf" | "getFacturxPdf">;
  invoicesRead: Pick<InvoicesReadService, "getForOrg">;
  invoicePdf: Pick<InvoicePdfService, "getOrRender">;
}

// Raisons stables et courtes : jamais le message d'une erreur (il peut porter une clé d'objet ou une valeur).
const REASON = {
  INVOICE_UNAVAILABLE: "pdf_unavailable",
  FACTURX_UNAVAILABLE: "facturx_unavailable",
} as const;

const MAX_SEGMENT_LENGTH = 80;
const UNSAFE_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const SHORT_ID_LENGTH = 8;

const logger = new Logger("ExportDocuments");

/**
 * Un segment de chemin sûr pour l'archive (T-04-61, zip slip) : séparateurs, caractères réservés et de contrôle
 * remplacés, points de tête retirés (`.` et `..` deviennent vides), longueur bornée ; `fallback` si rien ne reste.
 */
export function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(UNSAFE_CHARACTERS, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, MAX_SEGMENT_LENGTH)
    .trim();
  return /[^_\s.]/.test(cleaned) ? cleaned : fallback;
}

/** Noms d'entrées uniques sans tenir compte de la casse (extraction sur un système de fichiers insensible). */
export class EntryNames {
  private readonly used = new Set<string>();

  claim(folder: string, base: string, extension: string, id: string): string {
    const stem = sanitizeSegment(base, id);
    const candidates = [stem, `${stem}-${id.slice(0, SHORT_ID_LENGTH)}`, `${stem}-${id}`];
    for (const candidate of candidates) {
      const path = `${folder}/${candidate}.${extension}`;
      if (!this.used.has(path.toLowerCase())) {
        this.used.add(path.toLowerCase());
        return path;
      }
    }
    // Deux entités d'id identique n'existent pas ; l'id complet est unique par construction.
    throw new Error("export entry name collision");
  }
}

function assertOpen(zip: ZipStream): void {
  if (zip.output.destroyed) throw new Error("export output closed");
}

function logUnavailable(kind: string, id: string, error: unknown): void {
  const { name, code } = describeError(error);
  logger.warn(`Document ${kind} ${id} indisponible (${code ? `${name} ${code}` : name})`);
}

// Lecture d'un document : octets ou null (échec journalisé, jamais remonté).
async function tryFetch(kind: string, id: string, read: () => Promise<Buffer>): Promise<Buffer | null> {
  try {
    return await read();
  } catch (error: unknown) {
    logUnavailable(kind, id, error);
    return null;
  }
}

interface InvoiceRow {
  id: string;
  invoiceNumber: string | null;
  docType: "INVOICE" | "CREDIT_NOTE";
  facturxStatus: "PENDING" | "FAILED" | "DONE" | null;
}

// Lecture Kysely hors de la transaction de lecture répétable : l'org est filtrée explicitement (WHERE "orgId").
async function listIssuedInvoices(orgId: string): Promise<InvoiceRow[]> {
  return db
    .selectFrom("Invoice")
    .where("orgId", "=", orgId)
    .where("status", "!=", "DRAFT")
    .select(["id", "invoiceNumber", "docType", "facturxStatus"])
    .orderBy("invoiceNumber")
    .orderBy("id")
    .execute();
}

async function addInvoices(
  zip: ZipStream,
  orgId: string,
  deps: ExportDocumentDeps,
  names: EntryNames,
  out: AddedDocuments,
): Promise<void> {
  for (const row of await listIssuedInvoices(orgId)) {
    assertOpen(zip);
    const label = row.invoiceNumber ?? row.id;
    const folder = row.docType === "CREDIT_NOTE" ? "avoirs" : "factures";
    const pdf = await tryFetch("invoice", row.id, async () => {
      const invoice = await deps.invoicesRead.getForOrg(orgId, row.id);
      if (!invoice) throw new Error("invoice not found");
      return deps.invoicePdf.getOrRender(orgId, invoice);
    });
    if (pdf) {
      const path = names.claim(folder, label, "pdf", row.id);
      await addBinaryEntry(zip, path, pdf);
      out.files.push(path);
    } else {
      out.missing.push({ kind: row.docType === "CREDIT_NOTE" ? "credit-note" : "invoice", id: row.id, reason: REASON.INVOICE_UNAVAILABLE });
    }

    if (row.facturxStatus !== "DONE") continue;
    assertOpen(zip);
    const facturx = await tryFetch("facturx", row.id, () => deps.storage.getFacturxPdf(facturxPdfKey(orgId, row.id)));
    if (facturx) {
      const path = names.claim("factur-x", label, "pdf", row.id);
      await addBinaryEntry(zip, path, facturx);
      out.files.push(path);
    } else {
      out.missing.push({ kind: "facturx", id: row.id, reason: REASON.FACTURX_UNAVAILABLE });
    }
  }
}

/**
 * Ajoute à `zip` les documents de l'org : `factures/`, `avoirs/`, `factur-x/`. Séquentiel (un rendu à la fois,
 * T-04-62). Retourne les entrées écrites et les documents manquants, à reporter dans manifest.json.
 */
export async function addOrgDocuments(
  zip: ZipStream,
  orgId: string,
  deps: ExportDocumentDeps,
): Promise<AddedDocuments> {
  const out: AddedDocuments = { files: [], missing: [] };
  const names = new EntryNames();
  await addInvoices(zip, orgId, deps, names, out);
  return out;
}
