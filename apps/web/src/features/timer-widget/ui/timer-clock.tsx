import { useEffect, useState } from "react";
import { TimerState, type TimerDto } from "@kessel/shared";
import { cn } from "@/shared/lib/utils";
import { displayedSeconds, formatClock } from "@/entities/timer/model";

// Compteur feuille : seul ce composant se re-rend chaque seconde (le shell reste stable). La valeur est
// dérivée de l'écoulé serveur + secondes depuis la dernière réponse ; rien n'est envoyé à l'API.
// Aucune région live : une annonce par seconde serait inutilisable avec un lecteur d'écran.

const TICK_INTERVAL_MS = 1000;

interface TimerClockProps {
  timer: TimerDto;
  dataUpdatedAt: number;
  className?: string;
}

export function TimerClock({ timer, dataUpdatedAt, className }: TimerClockProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isRunning = timer.state === TimerState.RUNNING;

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), TICK_INTERVAL_MS);
    return () => clearInterval(id);
  }, [isRunning]);

  return (
    <span role="timer" className={cn("text-sm font-semibold tabular-nums", className)}>
      {formatClock(displayedSeconds(timer, dataUpdatedAt, nowMs))}
    </span>
  );
}
