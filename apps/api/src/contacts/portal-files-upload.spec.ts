import { HttpException } from "@nestjs/common";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InsufficientStorageError, StorageService } from "@nolvi/proposals";
import { PortalFilesController } from "./portal-files.controller";

// Envoi d'un fichier portail sans base ni Docker : forOrg est simulé, le stockage est un stub ou le vrai pilote disque.
// Prouve ce que le contrôleur garantit seul : disque presque plein = 507 (jamais 500) sans ligne en base, et un nom de
// fichier hostile n'empêche plus l'envoi. L'isolation par org est couverte par portal-files.spec.ts (Testcontainers).

const { contactFindFirst, portalFileCreate } = vi.hoisted(() => ({
  contactFindFirst: vi.fn(),
  portalFileCreate: vi.fn(),
}));
vi.mock("@nolvi/db", () => ({
  forOrg: () => ({ contact: { findFirst: contactFindFirst }, portalFile: { create: portalFileCreate } }),
}));

const session = { session: { activeOrganizationId: "org-1" } } as never;

// Sous-ensemble du fichier multer lu par le contrôleur (le type global Express.Multer n'est pas résolu par tsc ici).
type UploadedFile = Parameters<PortalFilesController["uploadPortalFile"]>[2];

function multerFile(originalname: string): UploadedFile {
  const buffer = Buffer.from("contenu");
  return { originalname, buffer, size: buffer.length, mimetype: "application/pdf" } as UploadedFile;
}

beforeEach(() => {
  contactFindFirst.mockReset().mockResolvedValue({ id: "contact-1" });
  portalFileCreate
    .mockReset()
    .mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, uploadedAt: new Date(0) }));
});

describe("PortalFilesController.uploadPortalFile : disque presque plein", () => {
  it("répond 507 avec une clé i18n et n'écrit aucune ligne PortalFile", async () => {
    const storage = { putPortalFile: vi.fn().mockRejectedValue(new InsufficientStorageError()) };
    const controller = new PortalFilesController(storage as unknown as StorageService);

    const failure = await controller
      .uploadPortalFile(session, "contact-1", multerFile("devis.pdf"), {})
      .then(() => null, (error: unknown) => error);

    expect(failure).toBeInstanceOf(HttpException);
    expect((failure as HttpException).getStatus()).toBe(507);
    expect((failure as HttpException).getResponse()).toMatchObject({ i18nKey: "api.crm.storage_insufficient" });
    expect(portalFileCreate).not.toHaveBeenCalled();
  });

  it("laisse passer toute autre erreur de stockage telle quelle (500, pas de 507 à tort)", async () => {
    const boom = Object.assign(new Error("object write failed"), { code: "EACCES" });
    const controller = new PortalFilesController({ putPortalFile: vi.fn().mockRejectedValue(boom) } as unknown as StorageService);

    await expect(controller.uploadPortalFile(session, "contact-1", multerFile("devis.pdf"), {})).rejects.toBe(boom);
  });
});

describe("PortalFilesController.uploadPortalFile : nom de fichier hostile (vrai pilote disque)", () => {
  let dir: string;
  const saved = { ...process.env };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "nolvi-upload-"));
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = join(dir, "root");
    process.env.STORAGE_LOCAL_MIN_FREE_BYTES = "0";
  });

  afterEach(async () => {
    process.env = { ...saved };
    await rm(dir, { recursive: true, force: true });
  });

  it.each([["a/b.pdf"], ["x\\y.pdf"], ["rapport?.pdf"], ["nul\u0000.pdf"], ["tab\t.pdf"], ["a//b.pdf"], [""], ["..."]])(
    "accepte le nom %j sans erreur et renvoie le nom d'origine",
    async (name) => {
      const storage = new StorageService();
      await storage.onModuleInit();
      const controller = new PortalFilesController(storage);

      const result = await controller.uploadPortalFile(session, "contact-1", multerFile(name), {});

      expect(result.filename).toBe(name);
      const stored = portalFileCreate.mock.calls[0]?.[0].data as { objectKey: string };
      expect(await storage.getPortalFileStream(stored.objectKey)).toBeDefined();
    },
  );
});
