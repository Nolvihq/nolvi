import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import {
  INSTALL_CODE_ALPHABET,
  INSTALL_CODE_LENGTH,
  formatInstallCode,
  normalizeInstallCode,
} from "@kessel/shared";

// Code d'installation du premier compte d'une instance fermée (D-02, T-04-17, T-04-18).
//
// Le code en clair n'existe que dans les journaux du conteneur : armInstallCode le tire, le journalise
// une fois et n'en garde que le SHA-256 en mémoire. Instance unique : l'état vit dans le module.
// Vérifier puis réserver 30 s évite que deux premiers signups simultanés réussissent tous les deux ;
// le code est consommé à la création du compte.

export type InstallCodeCheck = "valid" | "invalid" | "reserved";

const RESERVATION_MS = 30_000;
// Une saisie normale fait 8 caractères plus séparateurs : au-delà, inutile de hacher.
const MAX_RAW_LENGTH = 64;

interface InstallCodeState {
  hash: Buffer | null;
  reservedAt: number | null;
}

let state: InstallCodeState = { hash: null, reservedAt: null };

function hashCode(normalized: string): Buffer {
  return createHash("sha256").update(normalized).digest();
}

function drawCode(): string {
  let code = "";
  for (let i = 0; i < INSTALL_CODE_LENGTH; i += 1) {
    code += INSTALL_CODE_ALPHABET[randomInt(INSTALL_CODE_ALPHABET.length)];
  }
  return code;
}

/** Tire un code, le journalise une seule fois (seule exception à D-07 de la phase 1) et n'en garde que le hash. */
export function armInstallCode(log: (line: string) => void): void {
  const code = drawCode();
  state = { hash: hashCode(code), reservedAt: null };
  log(
    `Kessel : aucun compte n'existe. Code d'installation : ${formatInstallCode(code)}. Saisissez-le pour créer le premier compte.`,
  );
}

export function isInstallCodeArmed(): boolean {
  return state.hash !== null;
}

/** Compare à temps constant, puis réserve le code 30 s pour le premier signup qui le présente. */
export function verifyAndReserveInstallCode(raw: unknown, now: Date = new Date()): InstallCodeCheck {
  if (state.hash === null || typeof raw !== "string" || raw.length > MAX_RAW_LENGTH) return "invalid";

  const candidate = hashCode(normalizeInstallCode(raw));
  if (!timingSafeEqual(candidate, state.hash)) return "invalid";

  const nowMs = now.getTime();
  if (state.reservedAt !== null && nowMs - state.reservedAt < RESERVATION_MS) return "reserved";

  state = { hash: state.hash, reservedAt: nowMs };
  return "valid";
}

/** Libère la réservation quand le signup est refusé pour une autre raison : le code reste utilisable. */
export function releaseInstallCodeReservation(): void {
  if (state.hash !== null) state = { hash: state.hash, reservedAt: null };
}

/** Le compte est créé : le code ne sert plus. */
export function consumeInstallCode(): void {
  state = { hash: null, reservedAt: null };
}
