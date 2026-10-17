import { useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import type { DateWindow, MemberOccupancyDto } from "@kessel/shared";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageError } from "@/shared/ui/page-states";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { useOccupancy } from "@/entities/profitability/api";
import { EM_DASH, formatEur, formatHoursFromMinutes, formatPct } from "@/entities/profitability/model";
import { MemberProfileDialog } from "./member-profile-dialog";
import { isForbidden } from "./owner-only-state";

// Onglet Équipe (PROFIT-03, 04-UI-SPEC Surface 4) : occupation par membre sur la période partagée.
// Occupation > 100 % : chiffre en amber, jamais plafonné ; seule la barre est clampée visuellement.
// Le coût horaire n'est rendu que dans la colonne dédiée (jamais title/aria-label/tooltip).

const SKELETON_ROWS = 5;
const FULL_BAR_PCT = 100;

interface TeamTabProps {
  window: DateWindow | null;
  onForbidden: () => void;
}

export function TeamTab({ window, onForbidden }: TeamTabProps) {
  const { data, isPending, isError, error, refetch } = useOccupancy(window);
  const [editing, setEditing] = useState<MemberOccupancyDto | null>(null);

  useEffect(() => {
    if (isForbidden(error)) onForbidden();
  }, [error, onForbidden]);

  if (isError && isForbidden(error)) return null;
  // Période invalide : aucune requête émise, le PeriodControl affiche le message.
  if (window === null) return null;

  return (
    <div>
      <TableContainer>
        {isPending ? (
          <LoadingState />
        ) : isError ? (
          <PageError
            onRetry={() => refetch()}
            heading="Impossible de charger l'occupation de l'équipe."
          />
        ) : (
          <TeamTable members={data.members} onEdit={setEditing} />
        )}
      </TableContainer>
      <p className="mt-4 text-xs text-slate-500">
        Capacité = heures hebdomadaires × durée de la période (jours ÷ 7). Congés et jours fériés non
        déduits. Saisies rejetées exclues.
      </p>
      {editing && (
        <MemberProfileDialog
          member={editing}
          open
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
        />
      )}
    </div>
  );
}

interface TeamTableProps {
  members: MemberOccupancyDto[];
  onEdit: (member: MemberOccupancyDto) => void;
}

function TeamTable({ members, onEdit }: TeamTableProps) {
  return (
    <TooltipProvider delayDuration={300}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Membre</TableHead>
            <TableHead>Capacité</TableHead>
            <TableHead className="text-right">Coût horaire</TableHead>
            <TableHead className="text-right">Heures facturables</TableHead>
            <TableHead className="text-right">Heures totales</TableHead>
            <TableHead>
              <HeaderWithTooltip
                label="Occupation facturable"
                hint="Heures facturables ÷ capacité de la période"
              />
            </TableHead>
            <TableHead>
              <HeaderWithTooltip
                label="Occupation totale"
                hint="Toutes les heures saisies ÷ capacité de la période"
              />
            </TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((member) => (
            <TableRow key={member.userId} className="h-11">
              <TableCell>
                <p className="text-sm font-semibold text-slate-900">{member.name}</p>
                <p className="text-xs text-slate-500">{member.email}</p>
              </TableCell>
              <TableCell>
                <p className="tabular-nums">{formatCapacity(member.weeklyCapacityHours)} h/sem</p>
                {member.isDefaultCapacity && <p className="text-xs text-slate-500">par défaut</p>}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {member.costRate === null ? (
                  <Badge className="bg-amber-50 text-amber-700">Non renseigné</Badge>
                ) : (
                  `${formatEur(member.costRate)}/h`
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatHoursFromMinutes(member.billableMinutes)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatHoursFromMinutes(member.totalMinutes)}
              </TableCell>
              <TableCell>
                <OccupancyCell pct={member.billableRatePct} fillClass="bg-slate-900" />
              </TableCell>
              <TableCell>
                <OccupancyCell pct={member.totalRatePct} fillClass="bg-slate-400" />
              </TableCell>
              <TableCell className="text-right">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Modifier le profil de ${member.name}`}
                  onClick={() => onEdit(member)}
                >
                  <Pencil className="h-4 w-4" />
                  Modifier le profil
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TooltipProvider>
  );
}

const CAPACITY_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

function formatCapacity(hours: string): string {
  return CAPACITY_FORMAT.format(Number(hours));
}

function HeaderWithTooltip({ label, hint }: { label: string; hint: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help">{label}</span>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

// Pourcentage au-dessus d'une barre décorative (role="presentation") : le texte porte l'information.
// `> 100` décidé sur Number() pour l'affichage uniquement (pas de calcul monétaire).
function OccupancyCell({ pct, fillClass }: { pct: string | null; fillClass: string }) {
  if (pct === null) return <span className="text-slate-400">{EM_DASH}</span>;
  const value = Number(pct);
  const isOver = value > FULL_BAR_PCT;
  const width = Math.max(0, Math.min(value, FULL_BAR_PCT));
  return (
    <div className="flex flex-col gap-1">
      <span className={`tabular-nums ${isOver ? "font-semibold text-amber-700" : ""}`}>
        {formatPct(pct)}
      </span>
      <div role="presentation" className="h-2 w-24 rounded-full bg-slate-100">
        <div className={`h-2 rounded-full ${fillClass}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <div
          key={i}
          className="flex h-11 items-center gap-4 border-b border-slate-100 px-4 last:border-0"
        >
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="ml-auto h-4 w-24" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-24" />
        </div>
      ))}
    </div>
  );
}
