import { Logger } from "@nestjs/common";
import { formatLoggedError } from "@kessel/auth";
import { sql } from "kysely";
import { db } from "@kessel/db";
import { facturxPdfKey, type ProposalsService, type StorageService } from "@kessel/proposals";
import type { InvoicePdfService } from "@kessel/invoicing";
import type { Readable } from "node:stream";
import type { InvoicesReadService } from "../invoices/invoices-read.service";
import { addBinaryEntry, type ZipStream } from "./export-zip";

// Documents de l'organisation dans l'archive d'export RGPD (D-19) : PDF des factures et avoirs émis, Factur-X,
// propositions (PDF signé ou rendu) et fichiers du portail.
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
  storage: Pick<StorageService, "getInvoicePdf" | "getFacturxPdf" | "getSignedPdf" | "getPortalFileStream">;
  invoicesRead: Pick<InvoicesReadService, "getForOrg">;
  invoicePdf: Pick<InvoicePdfService, "getOrRender">;
  // Le service, jamais la route à quota : l'export ne consomme pas le quota PDF (D-09).
  proposals: Pick<ProposalsService, "renderPdf">;
  // Plafond cumulé des documents de l'archive (défaut MAX_ARCHIVE_DOCUMENTS_BYTES) ; réglable pour les tests.
  maxArchiveBytes?: number;
}

// Raisons stables et courtes : jamais le message d'une erreur (il peut porter une clé d'objet ou une valeur).
const REASON = {
  INVOICE_UNAVAILABLE: "pdf_unavailable",
  FACTURX_UNAVAILABLE: "facturx_unavailable",
  SIGNED_PDF_UNAVAILABLE: "signed_pdf_unavailable",
  PROPOSAL_RENDER_FAILED: "render_failed",
  FILE_UNAVAILABLE: "file_unavailable",
  FILE_TOO_LARGE: "file_too_large",
  ARCHIVE_SIZE_LIMIT: "archive_size_limit",
} as const;

// Plafond cumulé des documents (PDF, Factur-X, fichiers du portail) d'une archive : l'archive est stockée puis
// servie en entier, et les documents sont lus en mémoire un par un. Valeur à confirmer avec Anis (1 Gio retenu).
// Les fichiers de données (JSON) sont en flux et ne comptent pas.
export const MAX_ARCHIVE_DOCUMENTS_BYTES = 1024 ** 3;

// Budget d'octets de l'archive. Dès qu'un document ne tient plus, le budget est épuisé pour de bon : les documents
// restants sont listés en `missing` (archive_size_limit) sans être lus ni rendus.
class ArchiveBudget {
  private used = 0;
  private full = false;

  constructor(private readonly maxBytes: number) {}

  get exhausted(): boolean {
    return this.full;
  }

  /** Réserve `size` octets ; faux (et budget épuisé) s'ils ne tiennent pas. */
  take(size: number): boolean {
    if (this.full || this.used + size > this.maxBytes) {
      this.full = true;
      return false;
    }
    this.used += size;
    return true;
  }
}

// Plafond d'upload du portail (25 Mio, portal-files.controller) : lu en mémoire avant d'ouvrir l'entrée.
const MAX_PORTAL_FILE_BYTES = 25 * 1024 * 1024;

const MAX_SEGMENT_LENGTH = 80;
// Les contrôles C0 dans la classe sont le but même du motif (nom d'entrée d'archive).
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
// Windows réserve ces noms de base, avec ou sans extension (CON.txt, « CON .txt »), sans tenir compte de la casse ;
// COM et LPT acceptent aussi les exposants ¹ ² ³ ; CONIN$ et CONOUT$ sont les périphériques console.
const WINDOWS_RESERVED_NAME = /^(con|conin\$|conout\$|prn|aux|nul|com[¹²³\d]|lpt[¹²³\d])\s*(\.|$)/i;
// Windows retire les points et espaces finaux d'un nom : ils ne doivent pas figurer dans l'archive.
const TRAILING_DOTS_AND_SPACES = /[. ]+$/;
const SHORT_ID_LENGTH = 8;

const logger = new Logger("ExportDocuments");

/**
 * Un segment de chemin sûr pour l'archive (T-04-61, zip slip) : séparateurs, caractères réservés et de contrôle
 * remplacés, points de tête et points ou espaces finaux retirés (`.` et `..` deviennent vides), longueur bornée,
 * noms réservés Windows préfixés par `_` ; `fallback` si rien ne reste.
 */
export function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(UNSAFE_CHARACTERS, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, MAX_SEGMENT_LENGTH)
    .replace(TRAILING_DOTS_AND_SPACES, "");
  if (!/[^_\s.]/.test(cleaned)) return fallback;
  return WINDOWS_RESERVED_NAME.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** Noms d'entrées uniques sans tenir compte de la casse (extraction sur un système de fichiers insensible). */
export class EntryNames {
  private readonly used = new Set<string>();

  /** `name` porte son extension ; en cas de doublon, l'id (court puis complet) s'insère avant l'extension. */
  claim(folder: string, name: string, id: string): string {
    const dot = name.lastIndexOf(".");
    const hasExtension = dot > 0 && /^[A-Za-z0-9]{1,10}$/.test(name.slice(dot + 1));
    const stem = sanitizeSegment(hasExtension ? name.slice(0, dot) : name, id);
    const extension = hasExtension ? name.slice(dot) : "";
    for (const suffix of ["", `-${id.slice(0, SHORT_ID_LENGTH)}`, `-${id}`]) {
      const path = `${folder}/${stem}${suffix}${extension}`;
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
  logger.warn(`Document ${kind} ${id} indisponible (${formatLoggedError(error)})`);
}

// Lecture d'un document : octets ou null (échec journalisé, jamais remonté). Le flux est revérifié dès le retour
// de la lecture (qu'elle ait réussi ou non) : si le délai global a fermé l'archive pendant un long rendu, la
// boucle s'arrête là, sans écrire, sans lister le document comme manquant et sans lancer le rendu suivant.
async function tryFetch(zip: ZipStream, kind: string, id: string, read: () => Promise<Buffer>): Promise<Buffer | null> {
  let content: Buffer | null = null;
  try {
    content = await read();
  } catch (error: unknown) {
    logUnavailable(kind, id, error);
  }
  assertOpen(zip);
  return content;
}

interface InvoiceRow {
  id: string;
  invoiceNumber: string | null;
  docType: "INVOICE" | "CREDIT_NOTE";
  facturxStatus: "PENDING" | "FAILED" | "DONE" | null;
}

// Filtre de l'export mensuel des factures (plan 04-18) : documents émis dans [issuedFrom, issuedTo) seulement,
// sans propositions ni fichiers du portail.
export interface DocumentFilter {
  issuedFrom: Date;
  issuedTo: Date;
  invoicesOnly: true;
}

// Lecture Kysely hors de la transaction de lecture répétable : l'org est filtrée explicitement (WHERE "orgId").
// `issuedAt` est un `timestamp` sans fuseau qui porte de l'UTC : les bornes sont liées en ISO et castées en
// `timestamp` (Postgres ignore le « Z »), jamais en objet Date que le pilote sérialiserait à l'heure locale.
async function listIssuedInvoices(orgId: string, filter?: DocumentFilter): Promise<InvoiceRow[]> {
  const base = db.selectFrom("Invoice").where("orgId", "=", orgId).where("status", "!=", "DRAFT");
  const scoped = filter
    ? base
        .where(sql<boolean>`"issuedAt" >= ${filter.issuedFrom.toISOString()}::timestamp`)
        .where(sql<boolean>`"issuedAt" < ${filter.issuedTo.toISOString()}::timestamp`)
    : base;
  return scoped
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
  budget: ArchiveBudget,
  out: AddedDocuments,
  filter?: DocumentFilter,
): Promise<void> {
  for (const row of await listIssuedInvoices(orgId, filter)) {
    assertOpen(zip);
    const label = row.invoiceNumber ?? row.id;
    const folder = row.docType === "CREDIT_NOTE" ? "avoirs" : "factures";
    const kind = row.docType === "CREDIT_NOTE" ? "credit-note" : "invoice";
    if (budget.exhausted) {
      out.missing.push({ kind, id: row.id, reason: REASON.ARCHIVE_SIZE_LIMIT });
    } else {
      const pdf = await tryFetch(zip, "invoice", row.id, async () => {
        const invoice = await deps.invoicesRead.getForOrg(orgId, row.id);
        if (!invoice) throw new Error("invoice not found");
        return deps.invoicePdf.getOrRender(orgId, invoice);
      });
      if (pdf) {
        await addDocument(zip, budget, out, { kind, id: row.id }, pdf, () => names.claim(folder, `${label}.pdf`, row.id));
      } else {
        out.missing.push({ kind, id: row.id, reason: REASON.INVOICE_UNAVAILABLE });
      }
    }

    if (row.facturxStatus !== "DONE") continue;
    assertOpen(zip);
    if (budget.exhausted) {
      out.missing.push({ kind: "facturx", id: row.id, reason: REASON.ARCHIVE_SIZE_LIMIT });
      continue;
    }
    const facturx = await tryFetch(zip, "facturx", row.id, () => deps.storage.getFacturxPdf(facturxPdfKey(orgId, row.id)));
    if (facturx) {
      await addDocument(zip, budget, out, { kind: "facturx", id: row.id }, facturx, () =>
        names.claim("factur-x", `${label}.pdf`, row.id),
      );
    } else {
      out.missing.push({ kind: "facturx", id: row.id, reason: REASON.FACTURX_UNAVAILABLE });
    }
  }
}

// Écrit le document si le budget le permet (le nom n'est réservé qu'à ce moment) ; sinon il est listé manquant.
async function addDocument(
  zip: ZipStream,
  budget: ArchiveBudget,
  out: AddedDocuments,
  document: { kind: string; id: string },
  content: Buffer,
  claimPath: () => string,
): Promise<void> {
  if (!budget.take(content.length)) {
    out.missing.push({ ...document, reason: REASON.ARCHIVE_SIZE_LIMIT });
    return;
  }
  const path = claimPath();
  await addBinaryEntry(zip, path, content);
  out.files.push(path);
}

// Lit un flux en mémoire avec plafond ; null si le plafond est dépassé (flux détruit).
export async function readCapped(stream: Readable, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > maxBytes) {
      stream.destroy();
      return null;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

interface ProposalRow {
  id: string;
  title: string;
}

interface SignatureRow {
  proposalId: string;
  signedPdfKey: string;
}

async function listProposals(orgId: string): Promise<ProposalRow[]> {
  return db
    .selectFrom("Proposal")
    .where("orgId", "=", orgId)
    .select(["id", "title"])
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
}

// Les clés des PDF signés ne sont pas préfixées par l'org : elles ne sont lues QUE via les propositions de
// l'org (jointure, WHERE "orgId"), jamais par listage de préfixe (T-04-59). Une signature par proposition :
// la plus récente.
async function latestSignatures(orgId: string): Promise<Map<string, SignatureRow>> {
  const rows = await db
    .selectFrom("Signature")
    .innerJoin("Proposal", "Proposal.id", "Signature.proposalId")
    .where("Proposal.orgId", "=", orgId)
    .select(["Signature.proposalId as proposalId", "Signature.signedPdfKey as signedPdfKey"])
    .orderBy("Signature.signedAt", "desc")
    .orderBy("Signature.id")
    .execute();
  const latest = new Map<string, SignatureRow>();
  for (const row of rows) if (!latest.has(row.proposalId)) latest.set(row.proposalId, row);
  return latest;
}

async function addProposals(
  zip: ZipStream,
  orgId: string,
  deps: ExportDocumentDeps,
  names: EntryNames,
  budget: ArchiveBudget,
  out: AddedDocuments,
): Promise<void> {
  const signatures = await latestSignatures(orgId);
  for (const proposal of await listProposals(orgId)) {
    assertOpen(zip);
    const signature = signatures.get(proposal.id);
    if (budget.exhausted) {
      out.missing.push({ kind: signature ? "proposal-signed-pdf" : "proposal-pdf", id: proposal.id, reason: REASON.ARCHIVE_SIZE_LIMIT });
      continue;
    }
    if (signature) {
      // Défense en profondeur : la clé d'un PDF signé est `proposals/{id}/signed.pdf` ; toute autre forme
      // (ligne altérée visant l'objet d'une autre org) n'est pas lue.
      const ownKey = signature.signedPdfKey.startsWith(`proposals/${proposal.id}/`);
      const pdf = ownKey
        ? await tryFetch(zip, "proposal-signed", proposal.id, () => deps.storage.getSignedPdf(signature.signedPdfKey))
        : null;
      if (pdf) {
        await addDocument(zip, budget, out, { kind: "proposal-signed-pdf", id: proposal.id }, pdf, () =>
          names.claim("propositions", `${proposal.title}-signee.pdf`, proposal.id),
        );
      } else {
        out.missing.push({ kind: "proposal-signed-pdf", id: proposal.id, reason: REASON.SIGNED_PDF_UNAVAILABLE });
      }
      continue;
    }
    const pdf = await tryFetch(zip, "proposal", proposal.id, () => deps.proposals.renderPdf(orgId, proposal.id));
    if (pdf) {
      await addDocument(zip, budget, out, { kind: "proposal-pdf", id: proposal.id }, pdf, () =>
        names.claim("propositions", `${proposal.title}.pdf`, proposal.id),
      );
    } else {
      out.missing.push({ kind: "proposal-pdf", id: proposal.id, reason: REASON.PROPOSAL_RENDER_FAILED });
    }
  }
}

async function addPortalFiles(
  zip: ZipStream,
  orgId: string,
  deps: ExportDocumentDeps,
  names: EntryNames,
  budget: ArchiveBudget,
  out: AddedDocuments,
): Promise<void> {
  const files = await db
    .selectFrom("PortalFile")
    .innerJoin("Contact", "Contact.id", "PortalFile.contactId")
    .where("PortalFile.orgId", "=", orgId)
    .where("Contact.orgId", "=", orgId)
    .select([
      "PortalFile.id as id",
      "PortalFile.filename as filename",
      "PortalFile.objectKey as objectKey",
      "Contact.id as contactId",
      "Contact.name as contactName",
    ])
    .orderBy("PortalFile.uploadedAt")
    .orderBy("PortalFile.id")
    .execute();
  for (const file of files) {
    assertOpen(zip);
    if (budget.exhausted) {
      out.missing.push({ kind: "portal-file", id: file.id, reason: REASON.ARCHIVE_SIZE_LIMIT });
      continue;
    }
    if (!file.objectKey.startsWith(`portal/${orgId}/`)) {
      out.missing.push({ kind: "portal-file", id: file.id, reason: REASON.FILE_UNAVAILABLE });
      continue;
    }
    let tooLarge = false;
    const content = await tryFetch(zip, "portal-file", file.id, async () => {
      const bytes = await readCapped(await deps.storage.getPortalFileStream(file.objectKey), MAX_PORTAL_FILE_BYTES);
      if (bytes === null) tooLarge = true;
      return bytes ?? Buffer.alloc(0);
    });
    if (content && !tooLarge) {
      const folder = `portail/${sanitizeSegment(file.contactName, file.contactId)}`;
      await addDocument(zip, budget, out, { kind: "portal-file", id: file.id }, content, () =>
        names.claim(folder, file.filename, file.id),
      );
    } else {
      out.missing.push({
        kind: "portal-file",
        id: file.id,
        reason: tooLarge ? REASON.FILE_TOO_LARGE : REASON.FILE_UNAVAILABLE,
      });
    }
  }
}

/**
 * Ajoute à `zip` les documents de l'org : `factures/`, `avoirs/`, `factur-x/`, `propositions/`, `portail/`. Séquentiel (un rendu à la fois,
 * T-04-62). Retourne les entrées écrites et les documents manquants, à reporter dans manifest.json.
 * Avec `filter` : factures et avoirs émis dans la fenêtre seulement (export mensuel).
 */
export async function addOrgDocuments(
  zip: ZipStream,
  orgId: string,
  deps: ExportDocumentDeps,
  filter?: DocumentFilter,
): Promise<AddedDocuments> {
  const out: AddedDocuments = { files: [], missing: [] };
  const names = new EntryNames();
  const budget = new ArchiveBudget(deps.maxArchiveBytes ?? MAX_ARCHIVE_DOCUMENTS_BYTES);
  await addInvoices(zip, orgId, deps, names, budget, out, filter);
  if (filter?.invoicesOnly) return out;
  await addProposals(zip, orgId, deps, names, budget, out);
  await addPortalFiles(zip, orgId, deps, names, budget, out);
  return out;
}
