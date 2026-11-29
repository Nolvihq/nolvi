import { describe, expect, it, vi } from "vitest";
import { StorageService } from "./storage.service";

// removeObjects (minio v8) rend les échecs PAR OBJET dans un tableau au lieu de lever : sans lecture de ce
// tableau, un objet non supprimé passerait pour supprimé (archive d'export expirée conservée à l'insu de l'org).

type RemoveObjects = (bucket: string, keys: string[]) => Promise<{ Code: string; Key: string }[]>;

function serviceWith(removeObjects: RemoveObjects): StorageService {
  const service = new StorageService();
  (service as unknown as { client: { removeObjects: RemoveObjects } }).client = { removeObjects };
  return service;
}

describe("StorageService.removeObjectKeys", () => {
  it("résout quand aucun objet n'est en erreur", async () => {
    const removeObjects = vi.fn<RemoveObjects>().mockResolvedValue([]);

    await expect(serviceWith(removeObjects).removeObjectKeys("signed", ["a", "b"])).resolves.toBeUndefined();

    expect(removeObjects).toHaveBeenCalledWith(expect.any(String), ["a", "b"]);
  });

  it("ne contacte pas le stockage pour une liste vide", async () => {
    const removeObjects = vi.fn<RemoveObjects>().mockResolvedValue([]);

    await serviceWith(removeObjects).removeObjectKeys("signed", []);

    expect(removeObjects).not.toHaveBeenCalled();
  });

  it("lève quand le stockage signale un échec par objet, avec le code et jamais la clé", async () => {
    const removeObjects = vi.fn<RemoveObjects>().mockResolvedValue([{ Code: "AccessDenied", Key: "exports/org/secret-key.zip" }]);

    const failure = await serviceWith(removeObjects)
      .removeObjectKeys("signed", ["exports/org/secret-key.zip"])
      .then(
        () => null,
        (error: unknown) => error as Error & { code?: string },
      );

    expect(failure).not.toBeNull();
    expect(failure?.code).toBe("AccessDenied");
    expect(failure?.message).not.toContain("secret-key");
  });
});
