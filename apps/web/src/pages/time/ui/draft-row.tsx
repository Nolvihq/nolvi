import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { TableCell, TableRow } from "@/shared/ui/table";
import { cn } from "@/shared/lib/utils";
import { useProjects, useProjectTasks } from "@/entities/project/api";
import type { GridRowSeed } from "@/entities/time-entry/model";
import { GridCell } from "./grid-cell";
import { isWeekendColumn } from "./grid-layout";

// Ligne brouillon de la grille (D-07, Surface 4 « Ajouter une ligne ») : deux Select empilés (projet ACTIVE,
// tâche) et un bouton d'abandon fourni par l'appelant (`removeButton`). Les cellules restent désactivées tant qu'aucun projet n'est choisi
// ou que le couple choisi existe déjà dans la grille. La ligne n'est pas persistée tant qu'elle est vide.

const NO_TASK_VALUE = "none";
const ZERO_TOTAL = "0:00";

export interface DraftState extends GridRowSeed {
  duplicate: boolean;
}

export const EMPTY_DRAFT: DraftState = {
  projectId: "",
  projectTitle: "",
  taskId: null,
  taskTitle: null,
  duplicate: false,
};

interface TaskSelectProps {
  projectId: string;
  taskId: string | null;
  onChange: (task: { id: string; title: string } | null) => void;
}

// Monté uniquement quand un projet est choisi : useProjectTasks n'a pas d'option `enabled`.
function TaskSelect({ projectId, taskId, onChange }: TaskSelectProps) {
  const { t } = useTranslation();
  const { data: tasks = [] } = useProjectTasks(projectId);
  return (
    <Select
      value={taskId ?? NO_TASK_VALUE}
      onValueChange={(value) => {
        const task = tasks.find((candidate) => candidate.id === value);
        onChange(task ? { id: task.id, title: task.title } : null);
      }}
    >
      <SelectTrigger className="h-9" aria-label={t("time:draft.task")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_TASK_VALUE}>{t("time:draft.no_task")}</SelectItem>
        {tasks.map((task) => (
          <SelectItem key={task.id} value={task.id}>
            {task.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

interface DraftRowProps {
  draft: DraftState;
  days: string[];
  onChange: (next: GridRowSeed) => void;
  removeButton: ReactNode;
  onInvalid: (message: string | null) => void;
}

export function DraftRow({ draft, days, onChange, removeButton, onInvalid }: DraftRowProps) {
  const { t, i18n } = useTranslation();
  const { data: projects = [] } = useProjects();
  const projectTriggerRef = useRef<HTMLButtonElement>(null);
  const activeProjects = useMemo(
    () =>
      projects
        .filter((project) => project.status === "ACTIVE")
        .sort((a, b) => a.title.localeCompare(b.title, i18n.language)),
    [projects, i18n.language],
  );

  useEffect(() => {
    projectTriggerRef.current?.focus();
  }, []);

  const cellsDisabled = draft.projectId === "" || draft.duplicate;

  return (
    <TableRow>
      <th scope="row" className="sticky left-0 z-10 min-w-60 bg-white px-4 py-1 text-left align-middle font-normal">
        <div className="flex items-start gap-1">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Select
              value={draft.projectId}
              onValueChange={(projectId) => {
                const project = activeProjects.find((candidate) => candidate.id === projectId);
                if (!project) return;
                onChange({ projectId, projectTitle: project.title, taskId: null, taskTitle: null });
              }}
            >
              <SelectTrigger ref={projectTriggerRef} className="h-9" aria-label={t("time:draft.project")}>
                <SelectValue placeholder={t("time:draft.project")} />
              </SelectTrigger>
              <SelectContent>
                {activeProjects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {draft.projectId !== "" && (
              <TaskSelect
                key={draft.projectId}
                projectId={draft.projectId}
                taskId={draft.taskId}
                onChange={(task) =>
                  onChange({
                    projectId: draft.projectId,
                    projectTitle: draft.projectTitle,
                    taskId: task?.id ?? null,
                    taskTitle: task?.title ?? null,
                  })
                }
              />
            )}
          </div>
          {removeButton}
        </div>
      </th>
      {days.map((day, index) => (
        <TableCell key={day} className={cn("p-0.5", isWeekendColumn(index) && "bg-slate-50")}>
          <GridCell
            row={draft}
            day={day}
            column={index}
            entries={[]}
            readOnly={false}
            disabled={cellsDisabled}
            onInvalid={onInvalid}
          />
        </TableCell>
      ))}
      <TableCell className="text-right font-semibold tabular-nums text-slate-400">{ZERO_TOTAL}</TableCell>
    </TableRow>
  );
}
