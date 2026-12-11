import type { ReactNode } from "react";
import type { OverviewDealDto, OverviewProjectDto, OverviewProposalDto } from "@nolvi/shared";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { formatEur } from "@/shared/lib/format";

// Sections « Deals / Propositions / Projets » de la vue 360 (contact et organisation cliente). Les libellés
// viennent de la page, qui garde ses propres clés de traduction.

export interface OverviewLabels {
  colTitle: string;
  colStatus: string;
  colAmount: string;
  empty: string;
}

interface SectionProps {
  heading: string;
  labels: OverviewLabels;
  isEmpty: boolean;
  children: ReactNode;
}

function OverviewSection({ heading, labels, isEmpty, children }: SectionProps) {
  return (
    <section>
      <h2 className="mb-3 mt-6 text-sm font-semibold text-slate-700">{heading}</h2>
      <TableContainer>
        {isEmpty ? <p className="py-4 text-center text-sm text-slate-400">{labels.empty}</p> : children}
      </TableContainer>
    </section>
  );
}

export function OverviewDealsSection({
  heading,
  labels,
  deals,
}: {
  heading: string;
  labels: OverviewLabels;
  deals: OverviewDealDto[];
}) {
  return (
    <OverviewSection heading={heading} labels={labels} isEmpty={deals.length === 0}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{labels.colTitle}</TableHead>
            <TableHead>{labels.colStatus}</TableHead>
            <TableHead className="text-right">{labels.colAmount}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {deals.map((deal) => (
            <TableRow key={deal.id} className="h-10">
              <TableCell className="font-medium">{deal.title}</TableCell>
              <TableCell className="text-slate-500">{deal.status}</TableCell>
              <TableCell className="text-right tabular-nums">{formatEur(deal.amount)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OverviewSection>
  );
}

// Propositions et projets : mêmes colonnes (titre, statut).
export function OverviewStatusSection({
  heading,
  labels,
  rows,
}: {
  heading: string;
  labels: OverviewLabels;
  rows: Array<OverviewProposalDto | OverviewProjectDto>;
}) {
  return (
    <OverviewSection heading={heading} labels={labels} isEmpty={rows.length === 0}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{labels.colTitle}</TableHead>
            <TableHead>{labels.colStatus}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id} className="h-10">
              <TableCell className="font-medium">{row.title}</TableCell>
              <TableCell className="text-slate-500">{row.status}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OverviewSection>
  );
}
