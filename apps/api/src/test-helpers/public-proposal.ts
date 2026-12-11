// Empreinte du contenu affiché par le lien public, exigée par POST /sign. Nom hors `.spec.ts` : fichier d'aide.
export async function contentHashOf(baseUrl: string, token: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/public/proposals/${token}`);
  if (!res.ok) throw new Error(`Lien public illisible : ${res.status}`);
  return ((await res.json()) as { contentHash: string }).contentHash;
}
