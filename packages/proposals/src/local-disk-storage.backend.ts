import { randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rmdir, rm, stat, statfs, unlink, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";
import type { StorageBackend, StorageBucketName } from "./storage.service";

// Pilote disque : stocke les objets sous STORAGE_LOCAL_DIR, pour les installations sans S3 (paquet natif).
//
// DISPOSITION : <racine>/signed, <racine>/portal (les deux buckets logiques) et <racine>/.tmp (temporaires
// d'écriture, hors des buckets donc jamais listés ni exportés, même système de fichiers donc rename atomique).
//
// SÉCURITÉ (T-qgh-01) : les clés viennent de la base (PortalFile.objectKey, Signature.signedPdfKey...) et le nom de
// fichier d'un envoi y entre. Une clé n'est donc JAMAIS jointe telle quelle à un chemin : elle est découpée sur "/"
// uniquement, chaque segment est validé, puis le chemin résolu est vérifié contre le dossier du bucket.
// Les erreurs portent un code et un message fixe, jamais la clé ni un chemin absolu (T-qgh-07).

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_KEY_BYTES = 1024;
// Limite d'un nom de fichier sur ext4, NTFS et APFS.
const MAX_SEGMENT_BYTES = 255;
// Un temporaire qui survit à une heure est le reste d'un arrêt brutal : supprimé au démarrage.
const STALE_TEMP_MAX_AGE_MS = 60 * 60 * 1000;
const TEMP_DIR_NAME = ".tmp";
// Espace libre à garder sur la partition : sous ce seuil les écritures sont refusées (507) plutôt que de saturer le
// disque de l'hôte. 1 GiB par défaut, réglable par STORAGE_LOCAL_MIN_FREE_BYTES.
export const DEFAULT_MIN_FREE_BYTES = 1024 * 1024 * 1024;
// Taille de taille inconnue (flux) : l'espace libre est relu tous les 8 MiB reçus.
const STREAM_FREE_SPACE_CHECK_BYTES = 8 * 1024 * 1024;
// Lecture sans suivre un lien symbolique final. Indéfini sous Windows : on retombe sur O_RDONLY seul.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

export class InvalidStorageKeyError extends Error {
  readonly code = "InvalidObjectKey";

  constructor() {
    super("invalid object key");
    this.name = "InvalidStorageKeyError";
  }
}

// Disque plein ou presque : l'API la traduit en 507. Message fixe, ni chemin ni clé.
export class InsufficientStorageError extends Error {
  readonly code = "InsufficientStorage";

  constructor() {
    super("insufficient storage space");
    this.name = "InsufficientStorageError";
  }
}

export interface LocalDiskStorageOptions {
  // Espace libre minimal à conserver, en octets (0 = pas de garde).
  minFreeBytes?: number;
  // Lecteur d'espace libre, remplaçable par les tests ; par défaut statfs sur la racine.
  freeBytes?: () => Promise<number>;
}

// Erreur du système de fichiers réduite à un message fixe et au code : le message natif contient le chemin.
function fsFailure(message: string, error: unknown): Error {
  return Object.assign(new Error(message), { code: errorCode(error) });
}

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

function noSuchKey(): Error {
  return Object.assign(new Error("object not found"), { code: "NoSuchKey" });
}

// Découpe sur "/" seulement (jamais path.sep : "\" est refusé, pas interprété) et refuse tout ce qui peut sortir
// du bucket ou désigner autre chose qu'un fichier nommé.
function parseSegments(key: unknown): string[] {
  if (
    typeof key !== "string" ||
    key === "" ||
    Buffer.byteLength(key) > MAX_KEY_BYTES ||
    key.includes("\0") ||
    key.includes("\\") ||
    key.startsWith("/")
  ) {
    throw new InvalidStorageKeyError();
  }
  const segments = key.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === ".." || Buffer.byteLength(segment) > MAX_SEGMENT_BYTES) {
      throw new InvalidStorageKeyError();
    }
  }
  return segments;
}

// Dernière barrière : le chemin résolu doit rester STRICTEMENT sous le dossier du bucket (couvre aussi un
// segment "C:" sous Windows, qui rend un chemin absolu).
function confine(bucketDir: string, segments: string[], allowBucketRoot: boolean): string {
  const resolved = resolve(bucketDir, ...segments);
  const rel = relative(bucketDir, resolved);
  const escapes = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (escapes || (rel === "" && !allowBucketRoot)) {
    throw new InvalidStorageKeyError();
  }
  return resolved;
}

export class LocalDiskStorageBackend implements StorageBackend {
  private readonly root: string;
  private readonly tempDir: string;
  private readonly minFreeBytes: number;
  private readonly readFreeBytes: () => Promise<number>;

  constructor(rootDir: string, options: LocalDiskStorageOptions = {}) {
    if (typeof rootDir !== "string" || !isAbsolute(rootDir)) {
      throw new Error("STORAGE_LOCAL_DIR must be an absolute path");
    }
    this.root = resolve(rootDir);
    this.tempDir = join(this.root, TEMP_DIR_NAME);
    this.minFreeBytes = options.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
    this.readFreeBytes = options.freeBytes ?? (() => this.statfsFreeBytes());
  }

  // Espace disponible pour un processus non privilégié (bavail), pas l'espace réservé à root.
  private async statfsFreeBytes(): Promise<number> {
    const info = await statfs(this.root);
    return Number(info.bavail) * Number(info.bsize);
  }

  // Refuse quand écrire `incomingBytes` ferait passer l'espace libre sous le seuil. Plusieurs envois simultanés
  // peuvent passer la garde ensemble : le seuil (1 GiB par défaut) sert de marge, ce n'est pas un quota exact.
  private async assertFreeSpace(incomingBytes: number): Promise<void> {
    if (this.minFreeBytes <= 0) return;
    let free: number;
    try {
      free = await this.readFreeBytes();
    } catch (error) {
      throw fsFailure("object write failed", error);
    }
    if (free - incomingBytes < this.minFreeBytes) throw new InsufficientStorageError();
  }

  // Compte les octets reçus et relit l'espace libre tous les STREAM_FREE_SPACE_CHECK_BYTES : un flux de taille
  // inconnue ne peut pas dépasser le seuil de plus d'un pas avant d'être coupé (pipeline détruit alors le temporaire).
  private freeSpaceGuard(): Transform {
    let sinceCheck = 0;
    return new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        sinceCheck += chunk.length;
        if (sinceCheck < STREAM_FREE_SPACE_CHECK_BYTES) return callback(null, chunk);
        sinceCheck = 0;
        this.assertFreeSpace(chunk.length).then(
          () => callback(null, chunk),
          (error: unknown) => callback(error as Error),
        );
      },
    });
  }

  // Contrairement à MinIO, le disque est local : un STORAGE_LOCAL_DIR inutilisable doit arrêter le boot, pas
  // attendre le premier envoi. La racine créée par l'opérateur n'est pas modifiée (pas de chmod).
  async ensureReady(): Promise<void> {
    try {
      await mkdir(this.root, { recursive: true, mode: DIR_MODE });
      for (const dir of [this.bucketDir("signed"), this.bucketDir("portal"), this.tempDir]) {
        await mkdir(dir, { recursive: true, mode: DIR_MODE });
        await chmod(dir, DIR_MODE);
      }
      await this.purgeStaleTempFiles();
    } catch (error) {
      throw fsFailure("storage directory is not usable", error);
    }
  }

  private async purgeStaleTempFiles(): Promise<void> {
    const now = Date.now();
    for (const name of await readdir(this.tempDir)) {
      const path = join(this.tempDir, name);
      try {
        const info = await stat(path);
        if (now - info.mtimeMs > STALE_TEMP_MAX_AGE_MS) await rm(path, { recursive: true, force: true });
      } catch {
        // Un temporaire qui disparaît pendant le balayage (autre processus) n'est pas une erreur.
      }
    }
  }

  async putObject(bucket: StorageBucketName, key: string, data: Buffer, _contentType: string): Promise<void> {
    const target = this.objectPath(bucket, key);
    await this.assertFreeSpace(data.length);
    await this.writeAtomically(target, async (temp) => {
      const handle = await open(temp, "wx", FILE_MODE);
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
    });
  }

  // Le type de contenu vit dans la base (PortalFile.contentType) : rien à stocker sur disque.
  async putObjectStream(bucket: StorageBucketName, key: string, stream: Readable, _contentType: string): Promise<void> {
    const target = this.objectPath(bucket, key);
    await this.assertFreeSpace(0);
    await this.writeAtomically(target, async (temp) => {
      await pipeline(stream, this.freeSpaceGuard(), createWriteStream(temp, { flags: "wx", mode: FILE_MODE }));
      // Le flux est fermé par pipeline : on rouvre le temporaire pour le forcer sur le disque avant le rename.
      const handle = await open(temp, "r+");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    });
  }

  // Écriture atomique : temporaire dans .tmp (créé 0600, "wx" refuse un fichier existant), fsync, puis rename sur
  // la clé finale. rename remplace un fichier existant sous Linux et Windows : la clé déterministe d'une facture
  // re-générée est donc écrasée sans fenêtre où le fichier serait à moitié écrit (T-qgh-06).
  private async writeAtomically(target: string, writeTemp: (temp: string) => Promise<void>): Promise<void> {
    const temp = join(this.tempDir, randomUUID());
    try {
      await mkdir(dirname(target), { recursive: true, mode: DIR_MODE });
      await writeTemp(temp);
      await rename(temp, target);
    } catch (error) {
      // Nettoyage au mieux : un échec d'unlink ne doit pas masquer l'erreur d'origine (le temporaire absent est normal).
      await unlink(temp).catch(() => undefined);
      if (error instanceof InsufficientStorageError) throw error;
      throw fsFailure("object write failed", error);
    }
  }

  // Ouvre d'abord : un objet absent rejette ICI, avant tout flux, comme le client minio.
  async getObjectStream(bucket: StorageBucketName, key: string): Promise<Readable> {
    const handle = await this.openRegularFile(this.objectPath(bucket, key));
    return handle.createReadStream();
  }

  async statObjectSize(bucket: StorageBucketName, key: string): Promise<number> {
    const handle = await this.openRegularFile(this.objectPath(bucket, key));
    try {
      return (await handle.stat()).size;
    } finally {
      await handle.close();
    }
  }

  // Ouvre avec O_NOFOLLOW puis vérifie le type sur le descripteur ouvert (pas de stat(chemin) avant : entre les deux
  // un lien pourrait remplacer le fichier). Un lien symbolique final fait échouer open (ELOOP) : traité comme absent.
  // Les liens dans les dossiers intermédiaires ne sont pas couverts : poser un lien sous la racine suppose déjà
  // un accès en écriture au disque de l'hôte.
  private async openRegularFile(path: string): Promise<FileHandle> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, READ_FLAGS);
      if (!(await handle.stat()).isFile()) throw noSuchKey();
      return handle;
    } catch (error) {
      await handle?.close().catch(() => undefined);
      throw this.readFailure(error);
    }
  }

  private readFailure(error: unknown): Error {
    const code = errorCode(error);
    if (code === "NoSuchKey") return error as Error;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR" || code === "ELOOP") return noSuchKey();
    return fsFailure("object read failed", error);
  }

  // Même sémantique que S3 : le préfixe est un début de chaîne, pas un dossier. On ne parcourt que le dossier
  // contenant le préfixe, puis on filtre sur la clé complète.
  async listObjectKeys(bucket: StorageBucketName, prefix: string): Promise<string[]> {
    const bucketDir = this.bucketDir(bucket);
    let dirSegments: string[] = [];
    if (prefix !== "") {
      const endsWithSlash = prefix.endsWith("/");
      const segments = parseSegments(endsWithSlash ? prefix.slice(0, -1) : prefix);
      dirSegments = endsWithSlash ? segments : segments.slice(0, -1);
    }
    const startDir = confine(bucketDir, dirSegments, true);
    const keys: string[] = [];
    try {
      await this.walk(startDir, dirSegments, keys);
    } catch (error) {
      throw fsFailure("object listing failed", error);
    }
    return keys.filter((key) => key.startsWith(prefix)).sort();
  }

  private async walk(dir: string, keyParts: string[], out: string[]): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await this.walk(join(dir, entry.name), [...keyParts, entry.name], out);
      } else if (entry.isFile()) {
        out.push([...keyParts, entry.name].join("/"));
      }
    }
  }

  // Toutes les clés sont validées AVANT le premier unlink : une clé hostile ne laisse pas une suppression partielle.
  async removeObjectKeys(bucket: StorageBucketName, keys: string[]): Promise<void> {
    const paths = keys.map((key) => this.objectPath(bucket, key));
    const bucketDir = this.bucketDir(bucket);
    let firstFailure: Error | undefined;
    for (const path of paths) {
      try {
        await unlink(path);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") {
          firstFailure ??= fsFailure("object removal failed", error);
          continue;
        }
      }
      await this.pruneEmptyParents(bucketDir, path);
    }
    if (firstFailure) throw firstFailure;
  }

  // Au mieux : retire les dossiers devenus vides, jamais le dossier du bucket lui-même.
  private async pruneEmptyParents(bucketDir: string, path: string): Promise<void> {
    let dir = dirname(path);
    while (dir !== bucketDir && dir.startsWith(bucketDir + sep)) {
      try {
        await rmdir(dir);
      } catch {
        return;
      }
      dir = dirname(dir);
    }
  }

  // Pas d'URL présignée sur disque : l'appelant sert le fichier par l'API.
  async presignedGetUrl(_bucket: StorageBucketName, _key: string, _ttlSeconds: number): Promise<string | null> {
    return null;
  }

  private bucketDir(bucket: StorageBucketName): string {
    return join(this.root, bucket);
  }

  private objectPath(bucket: StorageBucketName, key: string): string {
    return confine(this.bucketDir(bucket), parseSegments(key), false);
  }
}
