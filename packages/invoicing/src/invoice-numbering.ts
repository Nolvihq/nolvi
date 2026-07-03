// Numérotation légale FR (INV-04) — SEULE vraie nouveauté de la Phase 2.
//
// Deux primitives :
//   1. formatInvoiceNumber : formateur pur FA-YYYY-NNNN / AV-YYYY-NNNN (aucun I/O).
//   2. allocateNextNumber  : allocateur gapless séquentiel, exécuté DANS la transaction de l'appelant
//      (la transaction d'émission Draft->Issued). Le numéro est alloué UNIQUEMENT à l'émission, jamais
//      au DRAFT (un brouillon peut être supprimé/édité -> trou dans la séquence chronologique légale).
//
// Invariant central : séquence chronologique SANS TROU par org/an/série. On sérialise les émetteurs
// concurrents via un verrou de ligne `SELECT ... FOR UPDATE` sur InvoiceCounter, PAS via une SEQUENCE
// Postgres (nextval ne rollback jamais -> trous -> illégal). Le verrou vit dans la transaction de
// l'appelant : un rollback relâche le numéro (le prochain est N+1, pas N+2).
//
// PITFALL 2 (tenant-client.ts) : forOrg NE scope PAS $queryRaw/$executeRaw. Le WHERE de chaque requête
// raw DOIT donc inclure explicitement orgId (+ year + series) sous peine de verrouiller/lire le
// compteur d'une AUTRE org. Les valeurs passent par tagged-template Prisma (paramétré -> anti-injection),
// jamais par concaténation de chaîne.

const NUMBER_PAD_WIDTH = 4;

export type InvoiceSeriesCode = "FA" | "AV";

// Sous-ensemble structurel du TransactionClient Prisma : les deux méthodes raw suffisent à l'allocateur.
// Typé ainsi pour découpler @kessel/invoicing du type généré Prisma tout en gardant la sécurité des
// tagged-templates (jamais `Function` nu).
export interface RawTransaction {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

/**
 * Formate un numéro de facture légal FR : `FA-2026-0001` / `AV-2026-0042`.
 * padStart(4) est un padding MINIMUM (pas un plafond) : au-delà de 9999, le numéro s'étend sans troncature.
 */
export function formatInvoiceNumber(series: InvoiceSeriesCode, year: number, n: number): string {
  return `${series}-${year}-${String(n).padStart(NUMBER_PAD_WIDTH, "0")}`;
}

/**
 * Alloue le prochain numéro séquentiel (last + 1) sous verrou de ligne, DANS la transaction fournie.
 *
 * Sérialisation : le `SELECT ... FOR UPDATE` bloque tout autre émetteur concurrent sur la même ligne
 * (org, year, series) jusqu'au commit de l'appelant -> gapless sous concurrence. Rollback de l'appelant
 * -> l'UPDATE du compteur est annulé -> le prochain appel renvoie le même N (aucun trou : N+1, pas N+2).
 *
 * @param tx     TransactionClient Prisma de l'appelant (l'allocation DOIT partager sa transaction).
 * @param orgId  Id org canonique — explicite dans le WHERE (forOrg ne scope pas le raw SQL, Pitfall 2).
 * @param year   Année de la séquence.
 * @param series Série légale : "FA" (facture) ou "AV" (avoir) — compteurs indépendants.
 * @returns Le numéro séquentiel alloué (entier, 1-based).
 */
export async function allocateNextNumber(
  tx: RawTransaction,
  orgId: string,
  year: number,
  series: InvoiceSeriesCode,
): Promise<number> {
  // 1. S'assurer que la ligne compteur existe (idempotent). ON CONFLICT DO NOTHING : concurrent-safe
  //    (le second émetteur bloque puis passe sans écraser le `last` déjà avancé).
  await tx.$executeRaw`INSERT INTO "InvoiceCounter" ("id", "orgId", "year", "series", "last")
    VALUES (gen_random_uuid(), ${orgId}, ${year}, ${series}::"InvoiceSeries", 0)
    ON CONFLICT ("orgId", "year", "series") DO NOTHING`;

  // 2. Verrouiller la ligne (FOR UPDATE) et lire le dernier numéro. orgId + year + series EXPLICITES.
  const rows = await tx.$queryRaw<{ last: number }[]>`SELECT "last" FROM "InvoiceCounter"
    WHERE "orgId" = ${orgId} AND "year" = ${year} AND "series" = ${series}::"InvoiceSeries"
    FOR UPDATE`;

  const next = Number(rows[0].last) + 1;

  // 3. Avancer le compteur sous le verrou (relâché au commit/rollback de la transaction de l'appelant).
  await tx.$executeRaw`UPDATE "InvoiceCounter" SET "last" = ${next}
    WHERE "orgId" = ${orgId} AND "year" = ${year} AND "series" = ${series}::"InvoiceSeries"`;

  return next;
}
