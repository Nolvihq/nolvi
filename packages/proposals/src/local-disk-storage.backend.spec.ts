import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_MIN_FREE_BYTES,
  InsufficientStorageError,
  InvalidStorageKeyError,
  LocalDiskStorageBackend,
} from "./local-disk-storage.backend";

// Le pilote disque est la surface de sécurité du mode local : confinement des clés sous la racine,
// écriture atomique, droits 0600/0700. Chaque cas travaille dans un dossier temporaire jetable.

let sandbox: string;
let root: string;
let backend: LocalDiskStorageBackend;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "nolvi-disk-"));
  root = join(sandbox, "root");
  // Seuil à 0 : ces cas ne dépendent pas de l'espace libre de la machine (la garde a ses propres cas plus bas).
  backend = new LocalDiskStorageBackend(root, { minFreeBytes: 0 });
  await backend.ensureReady();
});

afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

async function failureOf(promise: Promise<unknown>): Promise<(Error & { code?: string }) | null> {
  return promise.then(
    () => null,
    (error: unknown) => error as Error & { code?: string },
  );
}

describe("LocalDiskStorageBackend : constructeur et ensureReady", () => {
  it("refuse une racine relative", () => {
    expect(() => new LocalDiskStorageBackend("data/storage")).toThrow(/absolute/);
  });

  it("crée signed, portal et .tmp sous la racine", async () => {
    const names = (await readdir(root)).sort();
    expect(names).toEqual([".tmp", "portal", "signed"]);
  });

  it("supprime les temporaires de plus d'une heure et garde les récents", async () => {
    const stale = join(root, ".tmp", "stale");
    const fresh = join(root, ".tmp", "fresh");
    await writeFile(stale, "x");
    await writeFile(fresh, "y");
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(stale, twoHoursAgo, twoHoursAgo);

    await backend.ensureReady();

    expect((await readdir(join(root, ".tmp"))).sort()).toEqual(["fresh"]);
  });

  it("échoue vite quand la racine ne peut pas être créée", async () => {
    const blocker = join(sandbox, "file");
    await writeFile(blocker, "x");
    const broken = new LocalDiskStorageBackend(join(blocker, "sub"));

    const failure = await failureOf(broken.ensureReady());

    expect(failure).not.toBeNull();
    expect(failure?.message).not.toContain(sandbox);
  });
});

describe("LocalDiskStorageBackend : écriture et lecture", () => {
  it("relit ce qui a été écrit, le même octet pour octet", async () => {
    const data = Buffer.from([0, 1, 2, 250, 255]);

    await backend.putObject("signed", "proposals/p1/a.pdf", data, "application/pdf");

    expect(await readAll(await backend.getObjectStream("signed", "proposals/p1/a.pdf"))).toEqual(data);
    expect(await backend.statObjectSize("signed", "proposals/p1/a.pdf")).toBe(5);
  });

  it("remplace le contenu quand la même clé est réécrite", async () => {
    await backend.putObject("signed", "invoices/o/i/invoice.pdf", Buffer.from("v1"), "application/pdf");
    await backend.putObject("signed", "invoices/o/i/invoice.pdf", Buffer.from("version-2"), "application/pdf");

    expect((await readAll(await backend.getObjectStream("signed", "invoices/o/i/invoice.pdf"))).toString()).toBe(
      "version-2",
    );
  });

  it("sépare les buckets signed et portal", async () => {
    await backend.putObject("signed", "k/file", Buffer.from("signé"), "application/pdf");
    await backend.putObject("portal", "k/file", Buffer.from("portail"), "application/pdf");

    expect((await readAll(await backend.getObjectStream("signed", "k/file"))).toString()).toBe("signé");
    expect((await readAll(await backend.getObjectStream("portal", "k/file"))).toString()).toBe("portail");
  });

  it("putObjectStream écrit un flux et le relit", async () => {
    await backend.putObjectStream("signed", "exports/o/e.zip", Readable.from([Buffer.from("ab"), Buffer.from("cd")]), "application/zip");

    expect((await readAll(await backend.getObjectStream("signed", "exports/o/e.zip"))).toString()).toBe("abcd");
  });

  it("un flux source en erreur rejette sans fichier final ni temporaire", async () => {
    async function* broken(): AsyncGenerator<Buffer> {
      yield Buffer.from("début");
      throw new Error("source cassée");
    }

    const failure = await failureOf(
      backend.putObjectStream("signed", "exports/o/e.zip", Readable.from(broken()), "application/zip"),
    );

    expect(failure).not.toBeNull();
    expect(await failureOf(backend.statObjectSize("signed", "exports/o/e.zip"))).toMatchObject({ code: "NoSuchKey" });
    expect(await readdir(join(root, ".tmp"))).toEqual([]);
  });

  it("getObjectStream et statObjectSize rejettent NoSuchKey sans la clé dans le message", async () => {
    const getFailure = await failureOf(backend.getObjectStream("signed", "missing/secret-name.pdf"));
    const statFailure = await failureOf(backend.statObjectSize("signed", "missing/secret-name.pdf"));

    expect(getFailure?.code).toBe("NoSuchKey");
    expect(getFailure?.message).not.toContain("secret-name");
    expect(statFailure?.code).toBe("NoSuchKey");
    expect(statFailure?.message).not.toContain("secret-name");
  });

  it("traite un dossier comme une clé absente", async () => {
    await backend.putObject("signed", "dir/file", Buffer.from("x"), "text/plain");

    expect(await failureOf(backend.getObjectStream("signed", "dir"))).toMatchObject({ code: "NoSuchKey" });
    expect(await failureOf(backend.statObjectSize("signed", "dir"))).toMatchObject({ code: "NoSuchKey" });
  });

  it("presignedGetUrl renvoie null", async () => {
    expect(await backend.presignedGetUrl("portal", "k", 300)).toBeNull();
  });
});

describe("LocalDiskStorageBackend : listObjectKeys", () => {
  it("garde la sémantique de préfixe texte de S3, trié, avec des /", async () => {
    for (const key of ["invoices/org1/b/invoice.pdf", "invoices/org1/a/invoice.pdf", "invoices/org10/c/invoice.pdf"]) {
      await backend.putObject("signed", key, Buffer.from("x"), "application/pdf");
    }

    expect(await backend.listObjectKeys("signed", "invoices/org1/")).toEqual([
      "invoices/org1/a/invoice.pdf",
      "invoices/org1/b/invoice.pdf",
    ]);
    expect(await backend.listObjectKeys("signed", "invoices/org1")).toEqual([
      "invoices/org1/a/invoice.pdf",
      "invoices/org1/b/invoice.pdf",
      "invoices/org10/c/invoice.pdf",
    ]);
    expect(await backend.listObjectKeys("signed", "")).toHaveLength(3);
  });

  it("renvoie [] pour un préfixe absent et ne montre jamais les temporaires", async () => {
    await writeFile(join(root, ".tmp", "pending"), "x");

    expect(await backend.listObjectKeys("signed", "nothing/here/")).toEqual([]);
    expect(await backend.listObjectKeys("signed", "")).toEqual([]);
  });
});

describe("LocalDiskStorageBackend : removeObjectKeys", () => {
  it("supprime, ignore une clé absente et élague les dossiers vides sans toucher au bucket", async () => {
    await backend.putObject("signed", "exports/org/e.zip", Buffer.from("x"), "application/zip");

    await backend.removeObjectKeys("signed", ["exports/org/e.zip", "exports/org/absent.zip"]);

    expect(await backend.listObjectKeys("signed", "")).toEqual([]);
    expect(await readdir(join(root, "signed"))).toEqual([]);
    expect((await stat(join(root, "signed"))).isDirectory()).toBe(true);
  });

  it("garde un dossier encore utilisé par un autre objet", async () => {
    await backend.putObject("signed", "exports/org/a.zip", Buffer.from("a"), "application/zip");
    await backend.putObject("signed", "exports/org/b.zip", Buffer.from("b"), "application/zip");

    await backend.removeObjectKeys("signed", ["exports/org/a.zip"]);

    expect(await backend.listObjectKeys("signed", "")).toEqual(["exports/org/b.zip"]);
  });

  it("lève 'object removal failed' avec le code fs et jamais la clé", async () => {
    // Une clé qui pointe un dossier non vide : unlink échoue (EISDIR/EPERM/ENOTEMPTY selon l'OS).
    await backend.putObject("signed", "dir/inner/file", Buffer.from("x"), "text/plain");

    const failure = await failureOf(backend.removeObjectKeys("signed", ["dir/inner"]));

    expect(failure?.message).toBe("object removal failed");
    expect(typeof failure?.code).toBe("string");
    expect(failure?.message).not.toContain("inner");
    expect(await backend.listObjectKeys("signed", "")).toEqual(["dir/inner/file"]);
  });

  it("valide toutes les clés avant d'en supprimer une", async () => {
    await backend.putObject("signed", "keep/me", Buffer.from("x"), "text/plain");

    const failure = await failureOf(backend.removeObjectKeys("signed", ["keep/me", "../escape"]));

    expect(failure).toBeInstanceOf(InvalidStorageKeyError);
    expect(await backend.listObjectKeys("signed", "")).toEqual(["keep/me"]);
  });
});

const HOSTILE_KEYS: [string, string][] = [
  ["../x", "../x"],
  ["a/../../x", "a/../../x"],
  ["chemin absolu", "/etc/passwd"],
  ["segment vide", "a//b"],
  ["segment point", "./a"],
  ["point final", "a/."],
  ["antislash", "a\\..\\..\\x"],
  ["NUL", "a\u0000b"],
  ["clé vide", ""],
  ["segment de plus de 255 octets", `a/${"é".repeat(128)}`],
];

describe("LocalDiskStorageBackend : confinement des clés (T-qgh-01)", () => {
  it.each(HOSTILE_KEYS)("refuse %s en écriture, lecture, stat, suppression et préfixe", async (_label, key) => {
    const outside = join(sandbox, "x");
    await writeFile(outside, "sentinelle");

    const results = await Promise.all([
      failureOf(backend.putObject("signed", key, Buffer.from("pwn"), "text/plain")),
      failureOf(backend.putObjectStream("signed", key, Readable.from([Buffer.from("pwn")]), "text/plain")),
      failureOf(backend.getObjectStream("signed", key)),
      failureOf(backend.statObjectSize("signed", key)),
      failureOf(backend.removeObjectKeys("signed", [key])),
      failureOf(backend.listObjectKeys("signed", key)),
    ]);

    const [put, putStream, get, statResult, remove, list] = results;
    // Le préfixe vide est légitime pour la liste ; toutes les autres opérations refusent une clé vide.
    const mustRefuse = key === "" ? [put, putStream, get, statResult, remove] : results;
    expect(list === null || list instanceof InvalidStorageKeyError).toBe(true);
    for (const failure of mustRefuse) {
      expect(failure).toBeInstanceOf(InvalidStorageKeyError);
      expect(failure?.code).toBe("InvalidObjectKey");
      expect(failure?.message).not.toContain("etc");
      expect(failure?.message).not.toContain("passwd");
    }
    expect(await readFile(outside, "utf8")).toBe("sentinelle");
    expect(await readdir(sandbox)).toEqual(["root", "x"]);
  });

  it("refuse une clé de plus de 1024 octets", async () => {
    const key = Array.from({ length: 10 }, () => "a".repeat(200)).join("/");

    expect(await failureOf(backend.putObject("signed", key, Buffer.from("x"), "text/plain"))).toBeInstanceOf(
      InvalidStorageKeyError,
    );
  });

  it("refuse une clé qui n'est pas une chaîne", async () => {
    const key = undefined as unknown as string;

    expect(await failureOf(backend.getObjectStream("signed", key))).toBeInstanceOf(InvalidStorageKeyError);
  });

  it("accepte un nom qui commence par deux points sans être un parent", async () => {
    await backend.putObject("signed", "a/..notes.txt", Buffer.from("ok"), "text/plain");

    expect(await backend.listObjectKeys("signed", "a/")).toEqual(["a/..notes.txt"]);
  });
});

describe("LocalDiskStorageBackend : droits (T-qgh-05)", () => {
  it.skipIf(process.platform === "win32")("fichier en 0600, dossiers en 0700", async () => {
    await backend.putObject("portal", "portal/org/contact/f-a.pdf", Buffer.from("x"), "application/pdf");

    const mode = async (path: string) => (await stat(path)).mode & 0o777;
    expect(await mode(join(root, "portal", "portal", "org", "contact", "f-a.pdf"))).toBe(0o600);
    expect(await mode(join(root, "portal"))).toBe(0o700);
    expect(await mode(join(root, "portal", "portal"))).toBe(0o700);
    expect(await mode(join(root, "portal", "portal", "org", "contact"))).toBe(0o700);
    expect(await mode(join(root, "signed"))).toBe(0o700);
    expect(await mode(join(root, ".tmp"))).toBe(0o700);
  });

  it.skipIf(process.platform === "win32")("un flux écrit aussi en 0600", async () => {
    await backend.putObjectStream("signed", "exports/o/e.zip", Readable.from([Buffer.from("x")]), "application/zip");

    expect((await stat(join(root, "signed", "exports", "o", "e.zip"))).mode & 0o777).toBe(0o600);
  });
});

describe("LocalDiskStorageBackend : atomicité", () => {
  it("ne laisse aucun temporaire après une écriture réussie", async () => {
    await backend.putObject("signed", "a/b", Buffer.from("x"), "text/plain");

    expect(await readdir(join(root, ".tmp"))).toEqual([]);
  });

  it("une écriture dont le dossier parent est bloqué par un fichier échoue sans temporaire", async () => {
    await mkdir(join(root, "signed", "a"), { recursive: true });
    await writeFile(join(root, "signed", "a", "b"), "fichier");

    const failure = await failureOf(backend.putObject("signed", "a/b/c", Buffer.from("x"), "text/plain"));

    expect(failure).not.toBeNull();
    expect(failure?.message).not.toContain(sandbox);
    expect(await readdir(join(root, ".tmp"))).toEqual([]);
  });
});

// Sans limite, un compte qui envoie des fichiers en boucle remplit la partition de l'hôte (disque saturé = API et
// base à l'arrêt). La garde refuse l'écriture quand l'espace libre passerait sous le seuil.
describe("LocalDiskStorageBackend : espace libre minimal", () => {
  const MIB = 1024 * 1024;

  async function backendWithFree(minFreeBytes: number, freeBytes: () => Promise<number>) {
    const guarded = new LocalDiskStorageBackend(root, { minFreeBytes, freeBytes });
    await guarded.ensureReady();
    return guarded;
  }

  it("le seuil par défaut est 1 GiB", () => {
    expect(DEFAULT_MIN_FREE_BYTES).toBe(1073741824);
  });

  it("putObject refuse quand l'espace libre moins la taille passerait sous le seuil, sans rien écrire", async () => {
    const guarded = await backendWithFree(100, async () => 150);

    const failure = await failureOf(guarded.putObject("portal", "portal/o/c/f-a.pdf", Buffer.alloc(60), "application/pdf"));

    expect(failure).toBeInstanceOf(InsufficientStorageError);
    expect(failure).toMatchObject({ code: "InsufficientStorage", message: "insufficient storage space" });
    expect(failure?.message).not.toContain(sandbox);
    expect(await failureOf(guarded.statObjectSize("portal", "portal/o/c/f-a.pdf"))).toMatchObject({ code: "NoSuchKey" });
    expect(await readdir(join(root, ".tmp"))).toEqual([]);
  });

  it("putObject accepte quand l'espace libre reste exactement au seuil", async () => {
    const guarded = await backendWithFree(100, async () => 150);

    await guarded.putObject("portal", "portal/o/c/f-a.pdf", Buffer.alloc(50), "application/pdf");

    expect(await guarded.statObjectSize("portal", "portal/o/c/f-a.pdf")).toBe(50);
  });

  it("lit l'espace libre réel du disque (seuil impossible = refus, seuil 0 = accepté)", async () => {
    const impossible = new LocalDiskStorageBackend(root, { minFreeBytes: Number.MAX_SAFE_INTEGER });
    const failure = await failureOf(impossible.putObject("signed", "a/b", Buffer.from("x"), "text/plain"));
    expect(failure).toBeInstanceOf(InsufficientStorageError);

    await backend.putObject("signed", "a/b", Buffer.from("x"), "text/plain");
    expect(await backend.statObjectSize("signed", "a/b")).toBe(1);
  });

  it("putObjectStream refuse avant de lire le flux quand l'espace libre est déjà sous le seuil", async () => {
    const guarded = await backendWithFree(100, async () => 99);
    const stream = Readable.from([Buffer.from("x")]);

    const failure = await failureOf(guarded.putObjectStream("signed", "exports/o/e.zip", stream, "application/zip"));

    expect(failure).toBeInstanceOf(InsufficientStorageError);
    expect(await failureOf(guarded.statObjectSize("signed", "exports/o/e.zip"))).toMatchObject({ code: "NoSuchKey" });
    expect(await readdir(join(root, ".tmp"))).toEqual([]);
  });

  it("putObjectStream s'arrête en cours de route quand l'espace libre passe sous le seuil, et nettoie", async () => {
    // 1er appel (avant le flux) : large. Appels suivants (pendant le flux) : plus assez.
    const reads = [10 * 1024 * MIB, 1 * MIB];
    const guarded = await backendWithFree(512 * MIB, async () => reads.shift() ?? 0);
    async function* big(): AsyncGenerator<Buffer> {
      yield Buffer.alloc(9 * MIB);
      yield Buffer.alloc(9 * MIB);
      yield Buffer.alloc(9 * MIB);
    }

    const failure = await failureOf(guarded.putObjectStream("signed", "exports/o/e.zip", Readable.from(big()), "application/zip"));

    expect(failure).toBeInstanceOf(InsufficientStorageError);
    expect(await failureOf(guarded.statObjectSize("signed", "exports/o/e.zip"))).toMatchObject({ code: "NoSuchKey" });
    expect(await readdir(join(root, ".tmp"))).toEqual([]);
  });

  it("un flux qui tient dans l'espace libre est écrit en entier", async () => {
    const guarded = await backendWithFree(100, async () => 10 * 1024 * MIB);

    await guarded.putObjectStream("signed", "exports/o/e.zip", Readable.from([Buffer.alloc(9 * MIB), Buffer.alloc(9 * MIB)]), "application/zip");

    expect(await guarded.statObjectSize("signed", "exports/o/e.zip")).toBe(18 * MIB);
  });
});

// O_NOFOLLOW : un lien symbolique posé sous la racine (par un autre processus ou une restauration de sauvegarde
// piégée) ne doit jamais servir un fichier hors du bucket.
describe("LocalDiskStorageBackend : liens symboliques (M1)", () => {
  it.skipIf(process.platform === "win32")("refuse de lire un lien symbolique qui pointe hors de la racine", async () => {
    const outside = join(sandbox, "outside-secret.txt");
    await writeFile(outside, "secret hors racine");
    await mkdir(join(root, "portal", "portal", "o", "c"), { recursive: true });
    await symlink(outside, join(root, "portal", "portal", "o", "c", "f-evil.txt"));

    const getFailure = await failureOf(backend.getObjectStream("portal", "portal/o/c/f-evil.txt"));
    const sizeFailure = await failureOf(backend.statObjectSize("portal", "portal/o/c/f-evil.txt"));

    expect(getFailure).toMatchObject({ code: "NoSuchKey" });
    expect(sizeFailure).toMatchObject({ code: "NoSuchKey" });
    expect(getFailure?.message).not.toContain("secret");
  });

  it.skipIf(process.platform === "win32")("lit toujours un fichier ordinaire", async () => {
    await backend.putObject("portal", "portal/o/c/f-ok.txt", Buffer.from("ok"), "text/plain");

    expect((await readAll(await backend.getObjectStream("portal", "portal/o/c/f-ok.txt"))).toString()).toBe("ok");
  });
});
