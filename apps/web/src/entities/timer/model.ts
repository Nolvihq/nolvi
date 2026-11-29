import { formatDuration, TimerState, type TimerDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// Modèle d'affichage du chrono (couche `entities`). Le serveur reste la source de vérité : on ne fait que
// prolonger visuellement `elapsedSeconds` entre deux réponses, sans jamais envoyer d'heure client à l'API.

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;

// RUNNING : écoulé serveur + secondes entières depuis la dernière réponse (`dataUpdatedAt`).
// PAUSED : figé. Une horloge locale en retard ne fait jamais descendre l'affichage sous l'écoulé serveur.
export function displayedSeconds(
  timer: Pick<TimerDto, "state" | "elapsedSeconds">,
  dataUpdatedAt: number,
  nowMs: number,
): number {
  if (timer.state !== TimerState.RUNNING) return timer.elapsedSeconds;
  const sinceUpdate = Math.max(0, Math.floor((nowMs - dataUpdatedAt) / MS_PER_SECOND));
  return timer.elapsedSeconds + sinceUpdate;
}

// h:mm:ss, heures non bornées (un chrono oublié peut dépasser 24 h).
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / SECONDS_PER_HOUR);
  const minutes = Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const secs = total % SECONDS_PER_MINUTE;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export const MAX_DURATION_LABEL = "24:00";

// Toast du chrono arrêté automatiquement au démarrage d'un autre (WR-05) : signale la troncature à 24 h
// comme l'arrêt manuel.
export function autoStopMessage(
  stopped: { entry: { durationMinutes: number }; truncated: boolean },
  projectTitle: string,
): string {
  if (stopped.truncated) {
    return i18n.t("time-entry:timer.auto_stopped_truncated", { duration: MAX_DURATION_LABEL, project: projectTitle });
  }
  return i18n.t("time-entry:timer.auto_stopped", {
    duration: formatDuration(stopped.entry.durationMinutes),
    project: projectTitle,
  });
}
