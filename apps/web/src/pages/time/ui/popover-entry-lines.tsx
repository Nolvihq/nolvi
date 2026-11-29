import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, Trash2, X } from "lucide-react";
import {
  formatDuration,
  parseDuration,
  validateMinutes,
  type TimeEntryViewDto,
} from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/lib/utils";
import { useCreateTimeEntry, useUpdateTimeEntry } from "@/entities/time-entry/api";
import { DURATION_MESSAGES, type GridRowSeed } from "@/entities/time-entry/model";
import { useSyncedText } from "./use-synced-text";

// Lignes du popover d'une cellule (Surface 5) : saisie modifiable et nouvelle saisie locale. Chaque ligne reste une saisie distincte : jamais de fusion (D-06).

const MAX_DESCRIPTION_LENGTH = 2000;
const DURATION_INPUT_CLASS = "h-9 w-20 px-2 text-center tabular-nums";

type ParsedMinutes = { minutes: number } | { error: string };

// Durée obligatoire dans le popover : un champ vidé est refusé (contrairement à la cellule en place).
function parseEntryMinutes(raw: string): ParsedMinutes {
  if (raw.trim() === "") return { error: DURATION_MESSAGES.min };
  const minutes = parseDuration(raw);
  if (minutes === null) return { error: DURATION_MESSAGES.invalid };
  const check = validateMinutes(minutes);
  return check === "ok" ? { minutes } : { error: DURATION_MESSAGES[check] };
}

function normalizeDescription(raw: string | null): string | null {
  const text = (raw ?? "").trim();
  return text === "" ? null : text;
}

function FieldError({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <p role="status" className="text-xs text-red-600">
      {message}
    </p>
  );
}

interface EditableLineProps {
  entry: TimeEntryViewDto;
  onDelete: (entry: TimeEntryViewDto) => void;
}

export function EditableLine({ entry, onDelete }: EditableLineProps) {
  const { t } = useTranslation();
  const update = useUpdateTimeEntry();
  const serverDuration = formatDuration(entry.durationMinutes);
  const [duration, setDuration] = useSyncedText(serverDuration);
  const [description, setDescription] = useSyncedText(entry.description ?? "");
  const [error, setError] = useState<string | null>(null);

  const commitDuration = () => {
    if (update.isPending) return;
    const parsed = parseEntryMinutes(duration);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setError(null);
    if (parsed.minutes === entry.durationMinutes) {
      setDuration(serverDuration);
      return;
    }
    update.mutate(
      { id: entry.id, patch: { durationMinutes: parsed.minutes } },
      {
        onSuccess: () => setDuration(formatDuration(parsed.minutes)),
        onError: () => setDuration(serverDuration),
      },
    );
  };

  const commitDescription = () => {
    if (update.isPending) return;
    const next = normalizeDescription(description);
    if (next === normalizeDescription(entry.description)) {
      setDescription(next ?? "");
      return;
    }
    update.mutate(
      { id: entry.id, patch: { description: next } },
      { onError: () => setDescription(entry.description ?? "") },
    );
  };

  const handleEnter = (commit: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    commit();
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Input
          type="text"
          inputMode="decimal"
          className={cn(DURATION_INPUT_CLASS, error !== null && "border-red-400")}
          value={duration}
          aria-label={t("time:popover.line.duration")}
          aria-invalid={error !== null}
          aria-busy={update.isPending}
          onChange={(event) => setDuration(event.target.value)}
          onBlur={commitDuration}
          onKeyDown={handleEnter(commitDuration)}
        />
        <Input
          type="text"
          className="h-9 min-w-0 flex-1"
          placeholder={t("time:popover.line.description")}
          aria-label={t("time:popover.line.description")}
          maxLength={MAX_DESCRIPTION_LENGTH}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          onBlur={commitDescription}
          onKeyDown={handleEnter(commitDescription)}
        />
        <label className="flex shrink-0 items-center gap-1 text-xs text-slate-700">
          <Checkbox
            checked={entry.billable}
            disabled={update.isPending}
            onCheckedChange={(billable) => update.mutate({ id: entry.id, patch: { billable } })}
          />
          {t("time:popover.line.billable")}
        </label>
        <Button
          variant="ghost"
          size="sm"
          className="w-8 shrink-0 px-0"
          aria-label={t("time:popover.line.delete")}
          onClick={() => onDelete(entry)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      <FieldError message={error} />
    </div>
  );
}

interface NewLineProps {
  row: GridRowSeed;
  day: string;
  onClose: () => void;
}

// Ligne locale : la durée est requise avant création (billable à true par défaut, A-06).
export function NewLine({ row, day, onClose }: NewLineProps) {
  const { t } = useTranslation();
  const create = useCreateTimeEntry();
  const [duration, setDuration] = useState("");
  const [description, setDescription] = useState("");
  const [billable, setBillable] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    if (create.isPending) return;
    const parsed = parseEntryMinutes(duration);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setError(null);
    create.mutate(
      {
        projectId: row.projectId,
        taskId: row.taskId,
        date: day,
        durationMinutes: parsed.minutes,
        description: normalizeDescription(description),
        billable,
      },
      { onSuccess: onClose },
    );
  };

  const handleEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    save();
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Input
          type="text"
          inputMode="decimal"
          className={cn(DURATION_INPUT_CLASS, error !== null && "border-red-400")}
          placeholder="0:00"
          value={duration}
          aria-label={t("time:popover.line.new_duration")}
          aria-invalid={error !== null}
          aria-busy={create.isPending}
          disabled={create.isPending}
          onChange={(event) => setDuration(event.target.value)}
          onKeyDown={handleEnter}
        />
        <Input
          type="text"
          className="h-9 min-w-0 flex-1"
          placeholder={t("time:popover.line.description")}
          aria-label={t("time:popover.line.new_description")}
          maxLength={MAX_DESCRIPTION_LENGTH}
          value={description}
          disabled={create.isPending}
          onChange={(event) => setDescription(event.target.value)}
          onKeyDown={handleEnter}
        />
        <label className="flex shrink-0 items-center gap-1 text-xs text-slate-700">
          <Checkbox checked={billable} disabled={create.isPending} onCheckedChange={setBillable} />
          {t("time:popover.line.billable")}
        </label>
        <Button
          variant="ghost"
          size="sm"
          className="w-8 shrink-0 px-0"
          aria-label={t("time:popover.line.save")}
          disabled={create.isPending}
          onClick={save}
        >
          <Check className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="w-8 shrink-0 px-0"
          aria-label={t("time:popover.line.remove")}
          disabled={create.isPending}
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      <FieldError message={error} />
    </div>
  );
}
