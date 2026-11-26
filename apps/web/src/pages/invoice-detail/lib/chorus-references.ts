// Références Chorus Pro d'une facture (D-15) : lecture défensive du snapshot acheteur figé à l'émission.
// Le DTO type `buyerSnapshot` en `unknown | null` : on ne suppose aucune forme, un champ absent ou d'un
// autre type vaut « non renseigné ».

export interface BuyerChorusRefs {
  isPublicEntity: boolean;
  serviceCode: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function buyerChorusRefs(buyerSnapshot: unknown): BuyerChorusRefs {
  const snapshot = asRecord(buyerSnapshot);
  return {
    isPublicEntity: snapshot?.isPublicEntity === true,
    serviceCode: nonEmptyString(snapshot?.serviceCode),
  };
}

// Valeur du champ d'édition vers le corps PATCH : vide = effacement (null), sinon la valeur rognée.
export function commitmentPayload(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

// Le champ n'existe que pour un client public : masqué, il n'entre ni dans l'état modifié ni dans le corps PATCH
// (la valeur déjà enregistrée est conservée, jamais effacée en silence).
export function isCommitmentDirty(visible: boolean, value: string, saved: string | null): boolean {
  return visible && commitmentPayload(value) !== commitmentPayload(saved ?? "");
}

export function commitmentPatch(visible: boolean, value: string): { commitmentNumber?: string | null } {
  return visible ? { commitmentNumber: commitmentPayload(value) } : {};
}
