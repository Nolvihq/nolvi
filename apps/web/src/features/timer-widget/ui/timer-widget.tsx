import { Pause, Play, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { TimerState, formatDuration, isLongTimer, parisToday, type TimerDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { toast } from "@/shared/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { cn } from "@/shared/lib/utils";
import {
  useCurrentTimer,
  usePauseTimer,
  useResumeTimer,
  useStopTimer,
} from "@/entities/timer/api";
import { displayedSeconds, MAX_DURATION_LABEL } from "@/entities/timer/model";
import { TimerClock } from "./timer-clock";

// Widget chrono compact du header global (D-04, A-01). Etat dérivé du serveur (useCurrentTimer) :
// l'UI ne fait que masquer les contrôles d'écriture pour les viewers, le serveur reste l'autorité.

const FOCUS_RING = "focus-visible:ring-2 focus-visible:ring-slate-400";

export function TimerWidget() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data, isLoading, isError, refetch, dataUpdatedAt } = useCurrentTimer();
  const { isViewer } = useActiveRole();
  const pause = usePauseTimer();
  const resume = useResumeTimer();
  const stop = useStopTimer();
  const isBusy = pause.isPending || resume.isPending || stop.isPending;

  if (isLoading) return <Skeleton className="h-9 w-40" />;

  if (isError) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-red-600">{t("time-entry:timer.unavailable")}</span>
        <Button variant="ghost" size="sm" className={FOCUS_RING} onClick={() => void refetch()}>
          {t("time-entry:timer.retry_load")}
        </Button>
      </div>
    );
  }

  const timer = data?.timer ?? null;

  if (!timer) {
    return (
      <Button variant="outline" size="sm" className={FOCUS_RING} onClick={() => navigate("/time")}>
        <Play className="mr-2 h-4 w-4" />
        {t("time-entry:timer.start")}
      </Button>
    );
  }

  const handleStop = (current: TimerDto) => {
    // Titre capturé avant la mutation : le cache est vidé dès le succès.
    const projectTitle = current.projectTitle;
    stop.mutate(undefined, {
      onSuccess: (result) => {
        const message = result.truncated
          ? t("time-entry:timer.saved_truncated", { duration: MAX_DURATION_LABEL, project: projectTitle })
          : t("time-entry:timer.saved", {
              duration: formatDuration(result.entry.durationMinutes),
              project: projectTitle,
            });
        toast.success(message, {
          action: { label: t("time-entry:timer.view_entry"), onClick: () => navigate("/time?tab=list") },
        });
      },
    });
  };

  return (
    <div className="flex items-center gap-2">
      <TimerBody
        timer={timer}
        dataUpdatedAt={dataUpdatedAt}
        isBusy={isBusy}
        showControls={!isViewer}
        onPause={() => pause.mutate()}
        onResume={() => resume.mutate()}
        onStop={() => handleStop(timer)}
      />
    </div>
  );
}

interface TimerBodyProps {
  timer: TimerDto;
  dataUpdatedAt: number;
  isBusy: boolean;
  showControls: boolean;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}

function TimerBody({
  timer,
  dataUpdatedAt,
  isBusy,
  showControls,
  onPause,
  onResume,
  onStop,
}: TimerBodyProps) {
  const { t } = useTranslation();
  const isPaused = timer.state === TimerState.PAUSED;
  const label = timer.taskTitle ? `${timer.projectTitle} · ${timer.taskTitle}` : timer.projectTitle;
  const isLong =
    !isPaused &&
    isLongTimer(
      displayedSeconds(timer, dataUpdatedAt, Date.now()),
      timer.startedAtDate,
      parisToday(new Date()),
    );

  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "h-2 w-2 rounded-full",
          isPaused ? "bg-amber-500" : "animate-pulse bg-green-600 motion-reduce:animate-none",
        )}
      />
      {isPaused ? (
        <span className="text-xs text-amber-700">{t("time-entry:timer.paused")}</span>
      ) : (
        <span className="hidden max-w-[200px] truncate text-xs text-slate-500 lg:block" title={label}>
          {timer.projectTitle}
        </span>
      )}
      {isLong && (
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className={cn("rounded-md", FOCUS_RING)}>
                <Badge className="bg-amber-50 text-amber-700">{t("time-entry:timer.long_badge")}</Badge>
              </span>
            </TooltipTrigger>
            <TooltipContent>{t("time-entry:timer.long_tooltip")}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      <TimerClock
        timer={timer}
        dataUpdatedAt={dataUpdatedAt}
        className={isPaused ? "text-slate-500" : undefined}
      />
      {showControls && (
        <>
          <Button
            variant="ghost"
            size="sm"
            className={cn("w-9 px-0", FOCUS_RING)}
            aria-label={isPaused ? t("time-entry:timer.resume") : t("time-entry:timer.pause")}
            aria-busy={isBusy}
            disabled={isBusy}
            onClick={isPaused ? onResume : onPause}
          >
            {isPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
          </Button>
          <Button
            size="sm"
            className={cn("w-9 px-0", FOCUS_RING)}
            aria-label={t("time-entry:timer.stop")}
            aria-busy={isBusy}
            disabled={isBusy}
            onClick={onStop}
          >
            <Square className="h-4 w-4" />
          </Button>
        </>
      )}
    </>
  );
}
