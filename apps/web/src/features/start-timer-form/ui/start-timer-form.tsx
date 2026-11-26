import { useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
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
import { autoStopMessage } from "@/entities/timer/model";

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
  const { t } = useTranslation();
  const { data: tasks = [] } = useProjectTasks(projectId);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id="start-timer-task" aria-label={t("time-entry:start_form.task_label")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_TASK_VALUE}>{t("time-entry:start_form.no_task")}</SelectItem>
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
  const { t, i18n } = useTranslation();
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
        .sort((a, b) => a.title.localeCompare(b.title, i18n.language)),
    [projects, i18n.language],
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
            toast(autoStopMessage(result.stopped, previousProjectTitle));
          }
        },
      },
    );
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-lg border border-slate-200 bg-white p-4"
      aria-label={t("time-entry:start_form.title")}
    >
      <h2 className="text-sm font-semibold">{t("time-entry:start_form.title")}</h2>
      <div className="mt-3 grid grid-cols-1 items-end gap-4 md:grid-cols-[1fr_1fr_2fr_auto]">
        <div className="flex flex-col gap-1">
          <Label htmlFor="start-timer-project">{t("time-entry:start_form.project")}</Label>
          {activeProjects.length === 0 ? (
            <p className="text-sm text-slate-500">
              {t("time-entry:start_form.no_active_projects")}{" "}
              <Link to="/projects" className="underline">
                {t("time-entry:start_form.see_projects")}
              </Link>
            </p>
          ) : (
            <Select value={projectId} onValueChange={handleProjectChange}>
              <SelectTrigger
                id="start-timer-project"
                className={cn(showProjectError && "border-red-400")}
                aria-invalid={showProjectError}
              >
                <SelectValue placeholder={t("time-entry:start_form.choose_project")} />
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
          {showProjectError && <p className="text-xs text-red-600">{t("time-entry:start_form.project_required")}</p>}
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="start-timer-task">{t("time-entry:start_form.task_label")}</Label>
          {projectId ? (
            <TaskSelect projectId={projectId} value={taskId} onChange={setTaskId} />
          ) : (
            <Select disabled>
              <SelectTrigger id="start-timer-task" aria-label={t("time-entry:start_form.task_label")}>
                <SelectValue placeholder={t("time-entry:start_form.no_task")} />
              </SelectTrigger>
            </Select>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="start-timer-description">{t("time-entry:start_form.description_label")}</Label>
          <Input
            id="start-timer-description"
            value={description}
            maxLength={MAX_DESCRIPTION_LENGTH}
            placeholder={t("time-entry:start_form.description_placeholder")}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Checkbox id="start-timer-billable" checked={billable} onCheckedChange={setBillable} />
            <Label htmlFor="start-timer-billable" className="font-normal">
              {t("time-entry:start_form.billable")}
            </Label>
          </div>
          <Button type="submit" disabled={start.isPending} aria-busy={start.isPending}>
            {runningTimer ? t("time-entry:start_form.stop_and_start") : t("time-entry:start_form.start")}
          </Button>
        </div>
      </div>
      {runningTimer && (
        <p className="mt-3 text-xs text-slate-500">
          {t("time-entry:start_form.running_note", { project: runningTimer.projectTitle })}
        </p>
      )}
    </form>
  );
}
