import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { Readable } from "node:stream";
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { DEFAULT_MIN_FREE_BYTES, LocalDiskStorageBackend } from "./local-disk-storage.backend";
import { S3StorageBackend } from "./s3-storage.backend";

// StorageService — stocke / relit les PDF signés, factures, exports et fichiers du portail (DELIV-03).
//
// PILOTES : la façade délègue à un StorageBackend choisi au démarrage par STORAGE_DRIVER (s3 par défaut, MinIO ou
// tout service compatible S3 ; local = disque sous STORAGE_LOCAL_DIR, pour une installation sans S3). La classe
// reste le jeton d'injection de tout le code : mêmes méthodes, mêmes buckets, mêmes clés.
//
// CLÉ PAR TENTATIVE : `proposals/<id>/signed-<uuid>.pdf` — deux signatures simultanées ne s'écrasent pas, et le PDF
// de la tentative perdante est effacé par DeliveryService. Le bucket n'est PAS public (re-download médié par un
// endpoint authentifié forOrg OU public par hash + garde status SIGNED, T-5-storage).
//
// PORTAIL (PORT-05/06, Phase 8) : bucket dédié `nolvi-portal-files` (non public). Méthodes
// putPortalFile + presignedGetObject. URL présignée JAMAIS loggée (T-8-presign).

export type StorageBucketName = "signed" | "portal";

// Contrat commun aux deux pilotes. Les buckets sont logiques : le pilote S3 les associe à MINIO_BUCKET et
// MINIO_PORTAL_BUCKET, le pilote disque à <racine>/signed et <racine>/portal.
export interface StorageBackend {
  ensureReady(): Promise<void>;
  putObject(bucket: StorageBucketName, key: string, data: Buffer, contentType: string): Promise<void>;
  putObjectStream(bucket: StorageBucketName, key: string, stream: Readable, contentType: string): Promise<void>;
  getObjectStream(bucket: StorageBucketName, key: string): Promise<Readable>;
  statObjectSize(bucket: StorageBucketName, key: string): Promise<number>;
  listObjectKeys(bucket: StorageBucketName, prefix: string): Promise<string[]>;
  removeObjectKeys(bucket: StorageBucketName, keys: string[]): Promise<void>;
  // null = le pilote n'a pas d'URL présignée : l'appelant sert le fichier par l'API.
  presignedGetUrl(bucket: StorageBucketName, key: string, ttlSeconds: number): Promise<string | null>;
}

// Entier positif ou nul, en décimal strict ; vide ou absent = défaut. La validation Joi de l'API fait déjà échouer le
// boot sur une valeur invalide : cette garde couvre un appel direct de la fabrique.
function parseMinFreeBytes(raw: string | undefined): number {
  const text = (raw ?? "").trim();
  if (text === "") return DEFAULT_MIN_FREE_BYTES;
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new Error("STORAGE_LOCAL_MIN_FREE_BYTES must be a non-negative integer");
  }
  return Number(text);
}

// Même normalisation que la validation Joi de l'API (trim, vide = s3) : les deux doivent toujours s'accorder.
export function createStorageBackend(env: Record<string, string | undefined> = process.env): StorageBackend {
  const driver = (env.STORAGE_DRIVER ?? "").trim() || "s3";
  if (driver === "s3") return new S3StorageBackend();
  if (driver === "local") {
    const dir = (env.STORAGE_LOCAL_DIR ?? "").trim();
    if (dir === "" || !isAbsolute(dir)) {
      throw new Error("STORAGE_LOCAL_DIR must be an absolute path when STORAGE_DRIVER is local");
    }
    return new LocalDiskStorageBackend(dir, { minFreeBytes: parseMinFreeBytes(env.STORAGE_LOCAL_MIN_FREE_BYTES) });
  }
  throw new Error('STORAGE_DRIVER must be "s3" or "local"');
}

function signedPdfKey(proposalId: string): string {
  return `proposals/${proposalId}/signed-${randomUUID()}.pdf`;
}

// Un segment de clé ne dépasse pas 255 octets sur disque : le dernier segment "<fileId>-<filename>" est plafonné
// bien en dessous. Un nom normal passe tel quel (clés S3 inchangées) ; la base garde le nom complet pour l'affichage.
const PORTAL_KEY_SEGMENT_MAX_BYTES = 200;
const PORTAL_KEY_EXTENSION_MAX_CHARS = 16;

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

// Coupe par points de code entiers (jamais au milieu d'un caractère) jusqu'à tenir dans maxBytes.
function truncateToBytes(text: string, maxBytes: number): string {
  let result = "";
  let used = 0;
  for (const codePoint of text) {
    const size = byteLength(codePoint);
    if (used + size > maxBytes) break;
    result += codePoint;
    used += size;
  }
  return result;
}

// Le nom envoyé par un tiers entre dans la clé : "/" et "\" feraient des faux dossiers (ou une clé refusée par le
// pilote disque), les caractères de contrôle et ceux que Windows interdit posent problème au pilote disque et aux
// sauvegardes. Points et espaces finaux sont retirés (Windows les supprime en silence). Jamais vide.
// Le nom complet d'origine reste en base (PortalFile.filename) pour l'affichage et le téléchargement.
const PORTAL_FILENAME_FALLBACK = "fichier";

function sanitizePortalFilename(filename: string): string {
  // eslint-disable-next-line no-control-regex -- les caractères de contrôle sont justement ce qu'on retire
  const cleaned = filename.replace(/[\0\\/<>:"|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "");
  return cleaned === "" ? PORTAL_FILENAME_FALLBACK : cleaned;
}

function shortenPortalFilename(fileId: string, rawFilename: string): string {
  const filename = sanitizePortalFilename(rawFilename);
  const prefix = `${fileId}-`;
  if (byteLength(prefix + filename) <= PORTAL_KEY_SEGMENT_MAX_BYTES) return filename;
  const dot = filename.lastIndexOf(".");
  const hasShortExtension = dot > 0 && filename.length - dot <= PORTAL_KEY_EXTENSION_MAX_CHARS;
  const extension = hasShortExtension ? filename.slice(dot) : "";
  const stem = hasShortExtension ? filename.slice(0, dot) : filename;
  const budget = PORTAL_KEY_SEGMENT_MAX_BYTES - byteLength(prefix) - byteLength(extension);
  if (budget < 0) return truncateToBytes(filename, Math.max(0, PORTAL_KEY_SEGMENT_MAX_BYTES - byteLength(prefix)));
  return truncateToBytes(stem, budget) + extension;
}

export function portalFileKey(orgId: string, contactId: string, fileId: string, filename: string): string {
  return `portal/${orgId}/${contactId}/${fileId}-${shortenPortalFilename(fileId, filename)}`;
}

// Clé déterministe du PDF de facture (Plan 02-05, INV-07) — scopée org (IDOR : la garde forOrg vit
// dans le controller AVANT tout getObject). Un re-render idempotent ÉCRASE la même clé.
export function invoicePdfKey(orgId: string, invoiceId: string): string {
  return `invoices/${orgId}/${invoiceId}/invoice.pdf`;
}

// Clé déterministe du PDF Factur-X (Phase 3, FX-03) — artefact SÉPARÉ du PDF visuel (invoice.pdf).
export function facturxPdfKey(orgId: string, invoiceId: string): string {
  return `invoices/${orgId}/${invoiceId}/facturx.pdf`;
}

// Clé de la copie figée des octets transmis à la PA (v1.3 phase 6, D-10) : une clé par transmission, que
// regenerateFacturx n'écrase jamais, sous le préfixe invoices/{orgId}/ couvert par la suppression d'org.
export function transmittedPdfKey(orgId: string, invoiceId: string, transmissionId: string): string {
  return `invoices/${orgId}/${invoiceId}/transmitted-${transmissionId}.pdf`;
}

// Clé déterministe de l'archive d'export d'une org (bucket signé, non public).
export function exportObjectKey(orgId: string, exportId: string): string {
  return `exports/${orgId}/${exportId}.zip`;
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

@Injectable()
export class StorageService implements OnModuleInit {
  // Constructeur SANS paramètre (esbuild n'émet pas design:paramtypes) : le pilote se choisit dans l'env.
  private readonly backend: StorageBackend = createStorageBackend(process.env);

  // Pilote S3 : tolérant au boot (MinIO injoignable ne bloque pas l'API). Pilote disque : échoue vite, un
  // STORAGE_LOCAL_DIR inutilisable doit arrêter le démarrage.
  async onModuleInit(): Promise<void> {
    await this.backend.ensureReady();
  }

  // Stocke le PDF signé sous une clé propre à cette tentative et renvoie la clé (-> Signature.signedPdfKey).
  async putSignedPdf(proposalId: string, pdf: Buffer): Promise<string> {
    const key = signedPdfKey(proposalId);
    await this.backend.putObject("signed", key, pdf, "application/pdf");
    return key;
  }

  // Relit le PDF signé (flux -> Buffer).
  async getSignedPdf(key: string): Promise<Buffer> {
    return readAll(await this.backend.getObjectStream("signed", key));
  }

  // INV-07 : stocke le PDF d'une facture sous une clé déterministe scopée org
  // (invoices/{orgId}/{invoiceId}/invoice.pdf) et renvoie la clé. Bucket signé (non public) — le
  // re-download est médié par un endpoint authentifié forOrg (IDOR gardé côté controller, T-02-20).
  async putInvoicePdf(orgId: string, invoiceId: string, pdf: Buffer): Promise<string> {
    const key = invoicePdfKey(orgId, invoiceId);
    await this.backend.putObject("signed", key, pdf, "application/pdf");
    return key;
  }

  // Relit le PDF de facture. La clé est dérivée/résolue par l'appelant APRÈS la garde forOrg
  // (jamais de getObject cross-org — l'ownership est vérifié en amont, T-02-20).
  async getInvoicePdf(key: string): Promise<Buffer> {
    return readAll(await this.backend.getObjectStream("signed", key));
  }

  // FX-03 : stocke le PDF Factur-X (PDF/A-3b + XML embarqué) sous invoices/{orgId}/{invoiceId}/facturx.pdf.
  // Clé déterministe -> une régénération idempotente écrase la même clé.
  async putFacturxPdf(orgId: string, invoiceId: string, pdf: Buffer): Promise<string> {
    const key = facturxPdfKey(orgId, invoiceId);
    await this.backend.putObject("signed", key, pdf, "application/pdf");
    return key;
  }

  // Relit le PDF Factur-X. Comme getInvoicePdf : la garde forOrg (IDOR, T-3-16) vit dans le controller
  // AVANT cet appel ; la clé est dérivée de l'orgId de session, jamais d'une entrée client.
  async getFacturxPdf(key: string): Promise<Buffer> {
    return readAll(await this.backend.getObjectStream("signed", key));
  }

  // Copie figée des octets transmis à la PA (D-10), même bucket que le PDF Factur-X. La garde d'appartenance
  // (facture de l'org de session) vit chez l'appelant ; la clé est dérivée de l'orgId de session.
  async putTransmittedPdf(orgId: string, invoiceId: string, transmissionId: string, pdf: Buffer): Promise<string> {
    const key = transmittedPdfKey(orgId, invoiceId, transmissionId);
    await this.backend.putObject("signed", key, pdf, "application/pdf");
    return key;
  }

  // Relit la copie figée transmise à la PA (même lecture que getFacturxPdf).
  async getTransmittedPdf(key: string): Promise<Buffer> {
    return readAll(await this.backend.getObjectStream("signed", key));
  }

  // PORT-06 : upload d'un fichier portail vers le bucket portail (non public).
  // Clé déterministe : portal/{orgId}/{contactId}/{fileId}-{filename} (nom raccourci s'il est démesuré).
  // Retourne la clé (stockée dans PortalFile.objectKey).
  async putPortalFile(
    orgId: string,
    contactId: string,
    fileId: string,
    filename: string,
    data: Buffer,
    contentType: string,
  ): Promise<string> {
    const key = portalFileKey(orgId, contactId, fileId, filename);
    await this.backend.putObject("portal", key, data, contentType);
    return key;
  }

  // PORT-05 : URL présignée pour téléchargement direct client → stockage (TTL 300s = 5 min). Renvoie null quand le
  // pilote n'en a pas (disque) : l'appelant sert alors le fichier par l'API.
  // T-8-presign : JAMAIS logger l'URL retournée — accès direct non authentifié borné dans le temps.
  async presignedGetObject(objectKey: string, ttlSeconds = 300): Promise<string | null> {
    return this.backend.presignedGetUrl("portal", objectKey, ttlSeconds);
  }

  // Export RGPD : flux de lecture d'un fichier du portail. La clé vient de PortalFile.objectKey, lue par une
  // requête filtrée par org, jamais fournie par le client.
  async getPortalFileStream(objectKey: string): Promise<Readable> {
    return this.backend.getObjectStream("portal", objectKey);
  }

  exportObjectKey(orgId: string, exportId: string): string {
    return exportObjectKey(orgId, exportId);
  }

  // Envoie l'archive d'export en flux (taille inconnue) dans le bucket signé.
  async putExportObject(key: string, stream: Readable): Promise<void> {
    await this.backend.putObjectStream("signed", key, stream, "application/zip");
  }

  // Flux de lecture de l'archive. La clé est lue en base après la garde { id, orgId } du service, jamais
  // fournie par le client.
  async getExportStream(key: string): Promise<Readable> {
    return this.backend.getObjectStream("signed", key);
  }

  async statObjectSize(key: string): Promise<number> {
    return this.backend.statObjectSize("signed", key);
  }

  async listObjectKeys(bucket: StorageBucketName, prefix: string): Promise<string[]> {
    return this.backend.listObjectKeys(bucket, prefix);
  }

  // L'erreur porte le code du stockage, jamais une clé d'objet.
  async removeObjectKeys(bucket: StorageBucketName, keys: string[]): Promise<void> {
    await this.backend.removeObjectKeys(bucket, keys);
  }
}
