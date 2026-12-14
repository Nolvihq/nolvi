import { useTranslation } from "react-i18next";
import type { TimeEntryViewDto } from "@nolvi/shared";
import { Skeleton } from "@/shared/ui/skeleton";
import { TableCell } from "@/shared/ui/table";
import { EM_DASH } from "@/shared/lib/format";

// Morceaux communs aux tableaux de saisies (onglets « Liste » et « À approuver »).

const SKELETON_ROWS = 5;

export function ProjectTaskCell({ entry }: { entry: TimeEntryViewDto }) {
  const { t } = useTranslation();
  return (
    <TableCell>
      <p className="text-sm font-semibold text-slate-900">{entry.projectTitle}</p>
      <p className="text-xs text-slate-500">{entry.taskTitle ?? t("time:grid.no_task")}</p>
    </TableCell>
  );
}

export function DescriptionCell({ entry }: { entry: TimeEntryViewDto }) {
  const description = entry.description?.trim() ? entry.description : null;
  return (
    <TableCell>
      {description ? (
        <p className="max-w-xs truncate">{description}</p>
      ) : (
        <span className="text-slate-400">{EM_DASH}</span>
      )}
    </TableCell>
  );
}

export function EntriesLoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <div key={i} className="flex items-center border-b border-slate-100 px-4 last:border-0">
          <Skeleton className="h-11 w-full" />
        </div>
      ))}
    </div>
  );
}
