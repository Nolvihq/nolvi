// @kessel/shared/contracts/timer — Contrat du chrono persisté (Phase 5 v1.2, TIME-02).
//
// SOURCE DE VÉRITÉ UNIQUE : états, écoulé, arrondi à l'arrêt et DTOs utilisés par l'api ET le web.
// TypeScript PUR, AUCUN import de framework. L'écoulé se calcule toujours depuis des horodatages
// serveur (accumulé + segment en cours), jamais depuis un compteur côté client.

import { MAX_ENTRY_MINUTES } from "./time-grid";
import type { TimeEntryDto } from "./timetrack";

// === États du chrono (D-01) — enum const-object, pattern TimeEntryStatus ===
export const TimerState = {
  RUNNING: "RUNNING",
  PAUSED: "PAUSED",
} as const;
export type TimerState = (typeof TimerState)[keyof typeof TimerState];

export const SECONDS_PER_MINUTE = 60;
export const SECONDS_PER_HOUR = 3600;
const MS_PER_SECOND = 1000;

// Seuil d'alerte "chrono oublié" (D-04).
export const LONG_TIMER_HOURS = 10;
const LONG_TIMER_SECONDS = LONG_TIMER_HOURS * SECONDS_PER_HOUR;

export interface TimerClockState {
  state: TimerState;
  accumulatedSeconds: number;
  segmentStartedAt: Date | null;
}

/** Secondes écoulées : accumulé + segment en cours (RUNNING), plancher 0, secondes entières. */
export function computeElapsedSeconds(t: TimerClockState, now: Date): number {
  if (t.state !== TimerState.RUNNING || t.segmentStartedAt === null) return t.accumulatedSeconds;
  const segmentMs = now.getTime() - t.segmentStartedAt.getTime();
  const segmentSeconds = Math.max(0, Math.floor(segmentMs / MS_PER_SECOND));
  return t.accumulatedSeconds + segmentSeconds;
}

export interface ElapsedMinutes {
  minutes: number;
  /** true si la durée dépassait 24 h et a été ramenée à 1440 min (décision A2 : aucun temps inventé). */
  truncated: boolean;
}

/** Arrondi à la minute la plus proche, minimum 1 (D-03), plafonné à 1440 avec indicateur. */
export function elapsedToMinutes(seconds: number): ElapsedMinutes {
  const rounded = Math.max(1, Math.round(seconds / SECONDS_PER_MINUTE));
  if (rounded > MAX_ENTRY_MINUTES) return { minutes: MAX_ENTRY_MINUTES, truncated: true };
  return { minutes: rounded, truncated: false };
}

/** Chrono suspect (oublié) : au moins 10 h écoulées ou démarré un autre jour (dates Paris YYYY-MM-DD). */
export function isLongTimer(elapsedSeconds: number, startedAtDate: string, today: string): boolean {
  return elapsedSeconds >= LONG_TIMER_SECONDS || startedAtDate !== today;
}

// === DTOs ===

export interface TimerDto {
  id: string;
  state: TimerState;
  projectId: string;
  projectTitle: string;
  taskId: string | null;
  taskTitle: string | null;
  billable: boolean;
  description: string | null;
  /** Jour Paris de démarrage, YYYY-MM-DD. */
  startedAtDate: string;
  elapsedSeconds: number;
  /** Horloge serveur ISO, pour recaler l'affichage client. */
  serverNow: string;
}

export interface StartTimerInput {
  projectId: string;
  taskId?: string | null;
  description?: string | null;
  billable?: boolean;
}

export interface StopTimerResultDto {
  entry: TimeEntryDto;
  truncated: boolean;
}

export interface StartTimerResultDto {
  timer: TimerDto;
  /** Résultat de l'arrêt automatique du chrono précédent, null s'il n'y en avait pas. */
  stopped: StopTimerResultDto | null;
}

export interface CurrentTimerResponse {
  timer: TimerDto | null;
}

// Messages stables (D-11/D-12), assertés par les e2e.
export const TIMER_ERRORS = {
  NO_ACTIVE: "Aucun chrono actif.",
  ALREADY_STOPPED: "Ce chrono a déjà été arrêté.",
  CONCURRENT: "Un autre chrono vient d'être démarré. Rechargez.",
  PROJECT_NOT_FOUND: "Projet introuvable dans l'organisation.",
  PROJECT_NOT_ACTIVE: "Projet non actif : impossible de démarrer un chrono.",
} as const;

/** Clés de catalogue API (domain.json) des messages ci-dessus, mêmes noms de propriété : posées au site de levée. */
export const TIMER_ERROR_KEYS = {
  NO_ACTIVE: "domain.timer.no_active",
  ALREADY_STOPPED: "domain.timer.already_stopped",
  CONCURRENT: "domain.timer.concurrent",
  PROJECT_NOT_FOUND: "domain.timer.project_not_found",
  PROJECT_NOT_ACTIVE: "domain.timer.project_not_active",
} as const satisfies Record<keyof typeof TIMER_ERRORS, string>;
