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
//
// Compteur global d'échecs (toutes IP confondues) : le rate limit par IP ne borne pas un attaquant distribué.
// Au-delà de MAX_FAILURES faux essais, le code est régénéré et journalisé de nouveau : un code deviné
// partiellement ne sert plus à rien.

export type InstallCodeCheck = "valid" | "invalid" | "reserved";

const RESERVATION_MS = 30_000;
// Une saisie normale fait 8 caractères plus séparateurs : au-delà, inutile de hacher.
const MAX_RAW_LENGTH = 64;
const MAX_FAILURES = 20;

type ReservationToken = symbol;

interface InstallCodeState {
  hash: Buffer | null;
  reservedAt: number | null;
  reservedBy: ReservationToken | null;
  failures: number;
  log: ((line: string) => void) | null;
}

const EMPTY_STATE: InstallCodeState = { hash: null, reservedAt: null, reservedBy: null, failures: 0, log: null };

let state: InstallCodeState = EMPTY_STATE;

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
  state = { hash: hashCode(code), reservedAt: null, reservedBy: null, failures: 0, log };
  log(
    `Kessel : aucun compte n'existe. Code d'installation : ${formatInstallCode(code)}. Saisissez-le pour créer le premier compte.`,
  );
}

export function isInstallCodeArmed(): boolean {
  return state.hash !== null;
}

/**
 * Compare à temps constant, puis réserve le code 30 s pour le premier signup qui le présente.
 * Le jeton identifie la réservation : seul son porteur peut la libérer.
 */
export function verifyAndReserveInstallCode(
  raw: unknown,
  now: Date = new Date(),
  token: ReservationToken = Symbol("install-code-reservation"),
): InstallCodeCheck {
  if (state.hash === null || typeof raw !== "string" || raw.length > MAX_RAW_LENGTH) return "invalid";

  const candidate = hashCode(normalizeInstallCode(raw));
  if (!timingSafeEqual(candidate, state.hash)) {
    recordFailure();
    return "invalid";
  }

  const nowMs = now.getTime();
  if (state.reservedAt !== null && nowMs - state.reservedAt < RESERVATION_MS) return "reserved";

  state = { ...state, reservedAt: nowMs, reservedBy: token };
  return "valid";
}

function recordFailure(): void {
  const failures = state.failures + 1;
  if (failures >= MAX_FAILURES && state.log !== null) {
    armInstallCode(state.log);
    return;
  }
  state = { ...state, failures };
}

/** Libère la réservation du signup refusé pour une autre raison : le code reste utilisable. Sans effet si le jeton n'est plus le porteur. */
export function releaseInstallCodeReservation(token: ReservationToken): void {
  if (state.hash !== null && state.reservedBy === token) state = { ...state, reservedAt: null, reservedBy: null };
}

/** Le compte est créé : le code ne sert plus. */
export function consumeInstallCode(): void {
  state = EMPTY_STATE;
}
