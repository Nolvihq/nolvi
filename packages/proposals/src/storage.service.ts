import type { Readable } from "node:stream";
import { Injectable, type OnModuleInit } from "@nestjs/common";
import * as Minio from "minio";

// StorageService — stocke / relit le PDF signé sur MinIO (client minio v8, DELIV-03).
//
// CONFIG (RESEARCH §Pitfall 7) : tout vient de l'env (MINIO_ENDPOINT/PORT/USE_SSL/ACCESS_KEY/
// SECRET_KEY/BUCKET) — câblé dans le service api du compose (Plan 05-01). Le bucket est créé au boot
// (makeBucket idempotent, BucketAlreadyOwnedByYou avalé).
//
// CLÉ DÉTERMINISTE (T-5-idem) : `proposals/<id>/signed.pdf` — un re-sign idempotent ÉCRASE la même
// clé (pas d'objet orphelin par signature). Le bucket n'est PAS public (re-download médié par un
// endpoint authentifié forOrg OU public par hash + garde status SIGNED, T-5-storage).
//
// PORTAIL (PORT-05/06, Phase 8) : bucket dédié `kessel-portal-files` (non public). Méthodes
// putPortalFile + presignedGetObject. URL présignée JAMAIS loggée (T-8-presign).

const BUCKET = process.env.MINIO_BUCKET ?? "kessel-signed";
const PORTAL_BUCKET = process.env.MINIO_PORTAL_BUCKET ?? "kessel-portal-files";

// Export RGPD (phase 4 plan 13) : le ZIP est envoyé en flux de taille inconnue. Sans taille, minio dimensionne
// les parties pour l'objet maximal (plusieurs centaines de Mo en mémoire) : un client dédié impose des parties
// de 5 Mio, le minimum accepté par S3, ce qui borne la mémoire de l'envoi.
const EXPORT_PART_SIZE_BYTES = 5 * 1024 * 1024;

export type StorageBucketName = "signed" | "portal";

function signedPdfKey(proposalId: string): string {
  return `proposals/${proposalId}/signed.pdf`;
}

function portalFileKey(orgId: string, contactId: string, fileId: string, filename: string): string {
  return `portal/${orgId}/${contactId}/${fileId}-${filename}`;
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

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly client: Minio.Client;
  private readonly exportClient: Minio.Client;

  constructor() {
    const connection = {
      endPoint: process.env.MINIO_ENDPOINT ?? "localhost",
      port: Number(process.env.MINIO_PORT ?? 9000),
      useSSL: process.env.MINIO_USE_SSL === "true",
      accessKey: process.env.MINIO_ACCESS_KEY ?? "",
      secretKey: process.env.MINIO_SECRET_KEY ?? "",
    };
    this.client = new Minio.Client(connection);
    this.exportClient = new Minio.Client({ ...connection, partSize: EXPORT_PART_SIZE_BYTES });
  }

  // makeBucket idempotent au boot pour kessel-signed ET kessel-portal-files.
  // BucketAlreadyOwnedByYou / BucketAlreadyExists -> no-op.
  //
  // TOLÉRANT AU BOOT : si MinIO est injoignable au démarrage (ECONNREFUSED en test/CI/avant que le
  // conteneur soit prêt), on NE crashe PAS l'app — le bucket sera (re)tenté implicitement au 1er put,
  // qui surfacera alors une vraie erreur de config si MinIO reste indisponible. Cela évite de coupler
  // le boot de l'API à la disponibilité de MinIO (l'API doit servir le dashboard même sans signature).
  async onModuleInit(): Promise<void> {
    await this.ensureBucket(BUCKET);
    await this.ensureBucket(PORTAL_BUCKET);
  }

  private async ensureBucket(bucket: string): Promise<void> {
    try {
      const exists = await this.client.bucketExists(bucket);
      if (!exists) {
        await this.client.makeBucket(bucket);
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === "BucketAlreadyOwnedByYou" || code === "BucketAlreadyExists") {
        return;
      }
      // Connexion impossible au boot -> non fatal. Tout autre échec d'I/O réelle
      // (auth, permissions) remontera au 1er put/get.
      return;
    }
  }

  // Stocke le PDF signé sous une clé déterministe et renvoie la clé (-> Signature.signedPdfKey).
  async putSignedPdf(proposalId: string, pdf: Buffer): Promise<string> {
    const key = signedPdfKey(proposalId);
    await this.client.putObject(BUCKET, key, pdf, pdf.length, {
      "Content-Type": "application/pdf",
    });
    return key;
  }

  // Relit le PDF signé (stream MinIO -> Buffer).
  async getSignedPdf(key: string): Promise<Buffer> {
    const stream = await this.client.getObject(BUCKET, key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }

  // INV-07 : stocke le PDF d'une facture sous une clé déterministe scopée org
  // (invoices/{orgId}/{invoiceId}/invoice.pdf) et renvoie la clé. Bucket signé (non public) — le
  // re-download est médié par un endpoint authentifié forOrg (IDOR gardé côté controller, T-02-20).
  async putInvoicePdf(orgId: string, invoiceId: string, pdf: Buffer): Promise<string> {
    const key = invoicePdfKey(orgId, invoiceId);
    await this.client.putObject(BUCKET, key, pdf, pdf.length, {
      "Content-Type": "application/pdf",
    });
    return key;
  }

  // Relit le PDF de facture (stream MinIO -> Buffer). La clé est dérivée/résolue par l'appelant APRÈS
  // la garde forOrg (jamais de getObject cross-org — l'ownership est vérifié en amont, T-02-20).
  async getInvoicePdf(key: string): Promise<Buffer> {
    const stream = await this.client.getObject(BUCKET, key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }

  // FX-03 : stocke le PDF Factur-X (PDF/A-3b + XML embarqué) sous invoices/{orgId}/{invoiceId}/facturx.pdf.
  // Clé déterministe -> une régénération idempotente écrase la même clé.
  async putFacturxPdf(orgId: string, invoiceId: string, pdf: Buffer): Promise<string> {
    const key = facturxPdfKey(orgId, invoiceId);
    await this.client.putObject(BUCKET, key, pdf, pdf.length, {
      "Content-Type": "application/pdf",
    });
    return key;
  }

  // Relit le PDF Factur-X. Comme getInvoicePdf : la garde forOrg (IDOR, T-3-16) vit dans le controller
  // AVANT cet appel ; la clé est dérivée de l'orgId de session, jamais d'une entrée client.
  async getFacturxPdf(key: string): Promise<Buffer> {
    const stream = await this.client.getObject(BUCKET, key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }

  // Copie figée des octets transmis à la PA (D-10), même bucket que le PDF Factur-X. La garde d'appartenance
  // (facture de l'org de session) vit chez l'appelant ; la clé est dérivée de l'orgId de session.
  async putTransmittedPdf(orgId: string, invoiceId: string, transmissionId: string, pdf: Buffer): Promise<string> {
    const key = transmittedPdfKey(orgId, invoiceId, transmissionId);
    await this.client.putObject(BUCKET, key, pdf, pdf.length, {
      "Content-Type": "application/pdf",
    });
    return key;
  }

  // Relit la copie figée transmise à la PA (même lecture que getFacturxPdf).
  async getTransmittedPdf(key: string): Promise<Buffer> {
    const stream = await this.client.getObject(BUCKET, key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }

  // PORT-06 : upload d'un fichier portail vers le bucket kessel-portal-files (non public).
  // Clé déterministe : portal/{orgId}/{contactId}/{fileId}-{filename}.
  // Retourne la clé MinIO (stockée dans PortalFile.objectKey).
  async putPortalFile(
    orgId: string,
    contactId: string,
    fileId: string,
    filename: string,
    data: Buffer,
    contentType: string,
  ): Promise<string> {
    const key = portalFileKey(orgId, contactId, fileId, filename);
    await this.client.putObject(PORTAL_BUCKET, key, data, data.length, {
      "Content-Type": contentType,
    });
    return key;
  }

  // PORT-05 : URL présignée pour téléchargement direct client → MinIO (TTL 300s = 5 min).
  // T-8-presign : JAMAIS logger l'URL retournée — accès direct non authentifié borné dans le temps.
  async presignedGetObject(objectKey: string, ttlSeconds = 300): Promise<string> {
    return this.client.presignedGetObject(PORTAL_BUCKET, objectKey, ttlSeconds);
  }

  // Export RGPD : flux de lecture d'un fichier du portail. La clé vient de PortalFile.objectKey, lue par une
  // requête filtrée par org, jamais fournie par le client.
  async getPortalFileStream(objectKey: string): Promise<Readable> {
    return this.client.getObject(PORTAL_BUCKET, objectKey);
  }

  exportObjectKey(orgId: string, exportId: string): string {
    return exportObjectKey(orgId, exportId);
  }

  // Envoie l'archive d'export en flux (taille inconnue, parties de 5 Mio) dans le bucket signé.
  async putExportObject(key: string, stream: Readable): Promise<void> {
    await this.exportClient.putObject(BUCKET, key, stream, undefined, { "Content-Type": "application/zip" });
  }

  // Flux de lecture de l'archive. La clé est lue en base après la garde { id, orgId } du service, jamais
  // fournie par le client.
  async getExportStream(key: string): Promise<Readable> {
    return this.client.getObject(BUCKET, key);
  }

  async statObjectSize(key: string): Promise<number> {
    const stat = await this.client.statObject(BUCKET, key);
    return stat.size;
  }

  async listObjectKeys(bucket: StorageBucketName, prefix: string): Promise<string[]> {
    const keys: string[] = [];
    const stream = this.client.listObjectsV2(this.bucketName(bucket), prefix, true);
    for await (const item of stream) {
      if (item.name) keys.push(item.name);
    }
    return keys;
  }

  // removeObjects rend les échecs par objet dans un tableau au lieu de lever : on les relève, sinon un objet non
  // supprimé passerait pour supprimé. L'erreur porte le code du stockage, jamais une clé d'objet.
  async removeObjectKeys(bucket: StorageBucketName, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const failures = await this.client.removeObjects(this.bucketName(bucket), keys);
    if (failures.length > 0) {
      // Les types du client décrivent { Error: { Code } } mais le parseur rend { Code, Key, Message } : les deux sont lus.
      const first = failures[0] as { Code?: string; Error?: { Code?: string } };
      throw Object.assign(new Error("object removal failed"), { code: first.Code ?? first.Error?.Code });
    }
  }

  private bucketName(bucket: StorageBucketName): string {
    return bucket === "signed" ? BUCKET : PORTAL_BUCKET;
  }
}
