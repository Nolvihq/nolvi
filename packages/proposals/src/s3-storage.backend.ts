import type { Readable } from "node:stream";
import * as Minio from "minio";
import type { StorageBackend, StorageBucketName } from "./storage.service";

// Pilote S3 (MinIO ou tout service compatible S3, client minio v8, DELIV-03) : le code historique de
// StorageService, déplacé sans changement de comportement.
//
// CONFIG (RESEARCH §Pitfall 7) : tout vient de l'env (MINIO_ENDPOINT/PORT/USE_SSL/ACCESS_KEY/
// SECRET_KEY/BUCKET) — câblé dans le service api du compose (Plan 05-01). Les buckets sont créés au boot
// (makeBucket idempotent, BucketAlreadyOwnedByYou avalé).

const BUCKET = process.env.MINIO_BUCKET ?? "nolvi-signed";
const PORTAL_BUCKET = process.env.MINIO_PORTAL_BUCKET ?? "nolvi-portal-files";

// Export RGPD (phase 4 plan 13) : le ZIP est envoyé en flux de taille inconnue. Sans taille, minio dimensionne
// les parties pour l'objet maximal (plusieurs centaines de Mo en mémoire) : un client dédié impose des parties
// de 5 Mio, le minimum accepté par S3, ce qui borne la mémoire de l'envoi.
const EXPORT_PART_SIZE_BYTES = 5 * 1024 * 1024;

export class S3StorageBackend implements StorageBackend {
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

  // makeBucket idempotent au boot pour nolvi-signed ET nolvi-portal-files.
  // BucketAlreadyOwnedByYou / BucketAlreadyExists -> no-op.
  //
  // TOLÉRANT AU BOOT : si MinIO est injoignable au démarrage (ECONNREFUSED en test/CI/avant que le
  // conteneur soit prêt), on NE crashe PAS l'app — le bucket sera (re)tenté implicitement au 1er put,
  // qui surfacera alors une vraie erreur de config si MinIO reste indisponible. Cela évite de coupler
  // le boot de l'API à la disponibilité de MinIO (l'API doit servir le dashboard même sans signature).
  async ensureReady(): Promise<void> {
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

  async putObject(bucket: StorageBucketName, key: string, data: Buffer, contentType: string): Promise<void> {
    await this.client.putObject(this.bucketName(bucket), key, data, data.length, { "Content-Type": contentType });
  }

  // Envoie en flux (taille inconnue, parties de 5 Mio) avec le client dédié.
  async putObjectStream(bucket: StorageBucketName, key: string, stream: Readable, contentType: string): Promise<void> {
    await this.exportClient.putObject(this.bucketName(bucket), key, stream, undefined, { "Content-Type": contentType });
  }

  async getObjectStream(bucket: StorageBucketName, key: string): Promise<Readable> {
    return this.client.getObject(this.bucketName(bucket), key);
  }

  async statObjectSize(bucket: StorageBucketName, key: string): Promise<number> {
    const stat = await this.client.statObject(this.bucketName(bucket), key);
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

  // T-8-presign : JAMAIS logger l'URL retournée — accès direct non authentifié borné dans le temps.
  async presignedGetUrl(bucket: StorageBucketName, key: string, ttlSeconds: number): Promise<string | null> {
    return this.client.presignedGetObject(this.bucketName(bucket), key, ttlSeconds);
  }

  private bucketName(bucket: StorageBucketName): string {
    return bucket === "signed" ? BUCKET : PORTAL_BUCKET;
  }
}
