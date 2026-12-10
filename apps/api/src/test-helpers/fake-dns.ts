import dnsPromises from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

// Faux DNS des specs SSO (D9) : aucune requête TXT réelle ne part jamais. Le plugin @better-auth/sso résout les
// enregistrements par `await import("node:dns/promises")` puis `dns.resolveTxt(...)`. On remplace `resolveTxt` sur l'objet
// du module natif, et `syncBuiltinESMExports()` répercute le remplacement sur l'export ESM que le plugin lit.
// Un nom inconnu échoue en ENOTFOUND : jamais de repli sur le vrai DNS. Seules les specs importent ce fichier.

type ResolveTxt = typeof dnsPromises.resolveTxt;

export interface FakeDns {
  /** Publie les valeurs TXT d'un nom exact (une valeur par enregistrement). */
  publishTxt(name: string, values: readonly string[]): void;
  /** Retire tous les enregistrements publiés, sans toucher à la liste des requêtes. */
  clear(): void;
  /** Noms interrogés, dans l'ordre : prouve que le plugin a bien appelé le faux et non le réseau. */
  readonly queries: string[];
  /** Remet le `resolveTxt` d'origine. */
  restore(): void;
}

export function installFakeDns(): FakeDns {
  const original = dnsPromises.resolveTxt;
  const records = new Map<string, string[]>();
  const queries: string[] = [];

  const fake = (async (name: string): Promise<string[][]> => {
    queries.push(name);
    const values = records.get(name);
    if (values === undefined) {
      throw Object.assign(new Error(`queryTxt ENOTFOUND ${name}`), { code: "ENOTFOUND", hostname: name });
    }
    return values.map((value) => [value]);
  }) as ResolveTxt;

  dnsPromises.resolveTxt = fake;
  syncBuiltinESMExports();

  return {
    publishTxt: (name, values) => {
      records.set(name, [...values]);
    },
    clear: () => records.clear(),
    queries,
    restore: () => {
      dnsPromises.resolveTxt = original;
      syncBuiltinESMExports();
    },
  };
}
