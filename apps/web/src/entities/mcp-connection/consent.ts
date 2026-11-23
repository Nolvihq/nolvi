// Logique pure du consentement OAuth (squelette : le comportement arrive avec le commit suivant).

export const UNKNOWN_CLIENT_NAME = "Une application inconnue";
export const NEVER_RIGHTS: readonly string[] = [];

export type ConsentRole = "owner" | "member" | "viewer";

export interface ConsentRights {
  readRight: string;
  writeRights: string[];
  readOnlyForced: boolean;
  forcedReason: string | null;
}

export function displayClientName(raw: string): string {
  return raw;
}

export function redirectHost(_redirectUri: string): string | null {
  return null;
}

export function roleLabel(_role: ConsentRole): string {
  return "";
}

export function isSafeRedirectUrl(_url: string): boolean {
  return true;
}

export function consentRights(_role: ConsentRole, _requestedWrite: boolean): ConsentRights {
  return { readRight: "", writeRights: [], readOnlyForced: false, forcedReason: null };
}
