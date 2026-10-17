import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { formatDuration } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { toast } from "@/shared/ui/sonner";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { cn } from "@/shared/lib/utils";
import { useProjects, useProjectTasks } from "@/entities/project/api";
import { useCurrentTimer, useStartTimer } from "@/entities/timer/api";

// Carte « Démarrer un chrono » (D-04 démarrage détaillé, D-02 remplacement annoncé). Le projet est
// obligatoire (ACTIVE uniquement), tâche/description facultatives, facturable coché par défaut.
// Démarrer pendant un chrono actif l'arrête et crée sa saisie : le bouton et la note le disent.

const NO_TASK_VALUE = "none";
const MAX_DESCRIPTION_LENGTH = 2000;

interface TaskSelectProps {
  projectId: string;
  value: string;
  onChange: (taskId: string) => void;
}

// Monté uniquement quand un projet est choisi : useProjectTasks n'a pas d'option `enabled`.
function TaskSelect({ projectId, value, onChange }: TaskSelectProps) {
  const { data: tasks = [] } = useProjectTasks(projectId);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id="start-timer-task" aria-label="Tâche (facultatif)">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_TASK_VALUE}>Aucune tâche</SelectItem>
        {tasks.map((task) => (
          <SelectItem key={task.id} value={task.id}>
            {task.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function StartTimerForm() {
  const { isViewer } = useActiveRole();
  const { data: projects = [] } = useProjects();
  const { data: current } = useCurrentTimer();
  const start = useStartTimer();

  const [projectId, setProjectId] = useState("");
  const [taskId, setTaskId] = useState(NO_TASK_VALUE);
  const [description, setDescription] = useState("");
  const [billable, setBillable] = useState(true);
  const [showProjectError, setShowProjectError] = useState(false);

  const activeProjects = useMemo(
    () =>
      projects
        .filter((project) => project.status === "ACTIVE")
        .sort((a, b) => a.title.localeCompare(b.title, "fr")),
    [projects],
  );

  if (isViewer) return null;

  const runningTimer = current?.timer ?? null;

  const handleProjectChange = (value: string) => {
    setProjectId(value);
    setTaskId(NO_TASK_VALUE);
    setShowProjectError(false);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) {
      setShowProjectError(true);
      return;
    }
    // Capturé avant la mutation : la réponse remplace le chrono en cache.
    const previousProjectTitle = runningTimer?.projectTitle ?? "";
    start.mutate(
      {
        projectId,
        taskId: taskId === NO_TASK_VALUE ? null : taskId,
        description: description.trim() === "" ? null : description.trim(),
        billable,
      },
      {
        onSuccess: (result) => {
          setTaskId(NO_TASK_VALUE);
          setDescription("");
          if (result.stopped) {
            toast(
              `Chrono précédent arrêté : ${formatDuration(result.stopped.entry.durationMinutes)} sur ${previousProjectTitle}.`,
            );
          }
        },
      },
    );
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-lg border border-slate-200 bg-white p-4"
      aria-label="Démarrer un chrono"
    >
      <h2 className="text-sm font-semibold">Démarrer un chrono</h2>
      <div className="mt-3 grid grid-cols-1 items-end gap-4 md:grid-cols-[1fr_1fr_2fr_auto]">
        <div className="flex flex-col gap-1">
          <Label htmlFor="start-timer-project">Projet</Label>
          {activeProjects.length === 0 ? (
            <p className="text-sm text-slate-500">
              Aucun projet actif.{" "}
              <Link to="/projects" className="underline">
                Voir les projets
              </Link>
            </p>
          ) : (
            <Select value={projectId} onValueChange={handleProjectChange}>
              <SelectTrigger
                id="start-timer-project"
                className={cn(showProjectError && "border-red-400")}
                aria-invalid={showProjectError}
              >
                <SelectValue placeholder="Choisir un projet" />
              </SelectTrigger>
              <SelectContent>
                {activeProjects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {showProjectError && <p className="text-xs text-red-600">Choisissez un projet.</p>}
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="start-timer-task">Tâche (facultatif)</Label>
          {projectId ? (
            <TaskSelect projectId={projectId} value={taskId} onChange={setTaskId} />
          ) : (
            <Select disabled>
              <SelectTrigger id="start-timer-task" aria-label="Tâche (facultatif)">
                <SelectValue placeholder="Aucune tâche" />
              </SelectTrigger>
            </Select>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="start-timer-description">Description (facultatif)</Label>
          <Input
            id="start-timer-description"
            value={description}
            maxLength={MAX_DESCRIPTION_LENGTH}
            placeholder="Sur quoi travaillez-vous ?"
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Checkbox id="start-timer-billable" checked={billable} onCheckedChange={setBillable} />
            <Label htmlFor="start-timer-billable" className="font-normal">
              Facturable
            </Label>
          </div>
          <Button type="submit" disabled={start.isPending} aria-busy={start.isPending}>
            {runningTimer ? "Arrêter et démarrer ce chrono" : "Démarrer le chrono"}
          </Button>
        </div>
      </div>
      {runningTimer && (
        <p className="mt-3 text-xs text-slate-500">
          Un chrono tourne déjà sur « {runningTimer.projectTitle} ». Le démarrer ici l'arrête et crée sa
          saisie.
        </p>
      )}
    </form>
  );
}
