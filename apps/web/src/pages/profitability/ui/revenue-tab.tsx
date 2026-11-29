import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { TrendingUp } from "lucide-react";
import type { DateWindow, RevenuePointDto } from "@kessel/shared";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { i18n } from "@/shared/i18n";
import { toAppLanguage } from "@/shared/i18n/language";
import { formatNumber, intlLocale } from "@/shared/lib/format";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageError } from "@/shared/ui/page-states";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/shared/ui/chart";
import { useRevenue } from "@/entities/profitability/api";
import { formatEur } from "@/entities/profitability/model";
import { isForbidden } from "./owner-only-state";

// Onglet CA (PROFIT-02, 04-UI-SPEC Surface 2). Les totaux KPI viennent du serveur : l'UI ne somme jamais
// de montants. `Number()` ne sert qu'au dessin des barres ; tooltips et tableau affichent la chaîne d'origine.

const SKELETON_ROWS = 5;
const CHART_HEIGHT_CLASS = "h-[280px] w-full";
const Y_AXIS_WIDTH = 64;
const BAR_GAP = 4;
const BAR_RADIUS: [number, number, number, number] = [4, 4, 0, 0];
const ZERO_LINE_STROKE = "#cbd5e1"; // slate-300
const GRID_STROKE = "#e2e8f0"; // slate-200

// Formateurs de mois construits à l'appel dans la langue active (cache par langue), jamais à l'import.
const monthFormatCache = new Map<string, Intl.DateTimeFormat>();

function monthFormat(kind: "short" | "long"): Intl.DateTimeFormat {
  const lang = toAppLanguage(i18n.language);
  const key = `${lang}|${kind}`;
  let formatter = monthFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(
      intlLocale(lang),
      kind === "short"
        ? { month: "short", year: "2-digit", timeZone: "UTC" }
        : { month: "long", year: "numeric", timeZone: "UTC" },
    );
    monthFormatCache.set(key, formatter);
  }
  return formatter;
}

function formatCompactEur(value: number): string {
  return formatNumber(value, { notation: "compact", style: "currency", currency: "EUR", maximumFractionDigits: 0 });
}

function monthToDate(month: string): Date {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber - 1, 1));
}

function formatMonthShort(month: string): string {
  return monthFormat("short").format(monthToDate(month));
}

function formatMonthLong(month: string): string {
  return monthFormat("long").format(monthToDate(month));
}

// Décision de signe sur la chaîne (pas de Number sur un montant).
function isNegativeAmount(amount: string): boolean {
  return amount.startsWith("-");
}

interface ChartDatum {
  month: string;
  invoiced: number;
  collected: number;
  invoicedRaw: string;
  collectedRaw: string;
  partial: boolean;
}

function toChartData(points: RevenuePointDto[]): ChartDatum[] {
  return points.map((point) => ({
    month: point.month,
    invoiced: Number(point.invoiced),
    collected: Number(point.collected),
    invoicedRaw: point.invoiced,
    collectedRaw: point.collected,
    partial: point.partial,
  }));
}

interface RevenueTabProps {
  window: DateWindow | null;
  onForbidden: () => void;
}

export function RevenueTab({ window, onForbidden }: RevenueTabProps) {
  const { t } = useTranslation();
  const { data, isPending, isError, isFetching, error, refetch } = useRevenue(window);

  useEffect(() => {
    if (isForbidden(error)) onForbidden();
  }, [error, onForbidden]);

  // Fenêtre invalide ou en cours de saisie : aucune requête, le PeriodControl affiche le message.
  if (window === null) return null;
  if (isError && isForbidden(error)) return null;
  if (isPending) return <LoadingState />;
  if (isError) {
    return (
      <PageError onRetry={() => refetch()} heading={t("profitability:revenue.load_error")} />
    );
  }
  // État vide = aucun document sur la période (flag serveur), pas des montants nets à 0 : une facture et son
  // avoir du même mois s'annulent mais le graphique et le tableau doivent rester visibles.
  if (!data.hasActivity) return <EmptyState />;

  const chartData = toChartData(data.points);
  const chartConfig: ChartConfig = {
    invoiced: { label: t("profitability:chart.invoiced"), color: "var(--chart-1)" },
    collected: { label: t("profitability:chart.collected"), color: "var(--chart-2)" },
  };

  return (
    <div className={isFetching ? "opacity-60 transition-opacity" : "transition-opacity"}>
      <div className="mb-6 grid grid-cols-2 gap-4 md:max-w-xl">
        <KpiCard label={t("profitability:revenue.kpi_invoiced")} value={formatEur(data.totals.invoiced)} />
        <KpiCard label={t("profitability:revenue.kpi_collected")} value={formatEur(data.totals.collected)} />
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <ChartContainer
          config={chartConfig}
          className={CHART_HEIGHT_CLASS}
          role="img"
          aria-label={t("profitability:chart.aria_label")}
        >
          <BarChart data={chartData} barGap={BAR_GAP}>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <ReferenceLine y={0} stroke={ZERO_LINE_STROKE} />
            <XAxis
              dataKey="month"
              tickFormatter={formatMonthShort}
              tickLine={false}
              axisLine={false}
              interval={0}
            />
            <YAxis
              width={Y_AXIS_WIDTH}
              tickLine={false}
              axisLine={false}
              tickFormatter={(value: number) => formatCompactEur(value)}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(label, payload) => {
                    const datum = payload[0]?.payload as ChartDatum | undefined;
                    return (
                      <>
                        <span>{formatMonthLong(String(label))}</span>
                        {datum?.partial ? (
                          <span className="block text-xs font-normal text-slate-500">
                            {t("profitability:chart.partial_month")}
                          </span>
                        ) : null}
                      </>
                    );
                  }}
                  formatter={(_value, _name, entry) => {
                    const datum = entry.payload as ChartDatum;
                    const raw = entry.dataKey === "collected" ? datum.collectedRaw : datum.invoicedRaw;
                    return (
                      <span className={isNegativeAmount(raw) ? "text-red-600" : undefined}>
                        {formatEur(raw)}
                      </span>
                    );
                  }}
                />
              }
            />
            <ChartLegend content={<ChartLegendContent />} />
            <Bar
              dataKey="invoiced"
              fill="var(--color-invoiced)"
              radius={BAR_RADIUS}
              isAnimationActive={false}
            />
            <Bar
              dataKey="collected"
              fill="var(--color-collected)"
              radius={BAR_RADIUS}
              isAnimationActive={false}
            />
          </BarChart>
        </ChartContainer>
      </div>
      <p className="mb-6 mt-2 text-xs text-slate-500">
        {t("profitability:revenue.note")}
      </p>

      <TableContainer>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("profitability:revenue.col_month")}</TableHead>
              <TableHead className="text-right">{t("profitability:revenue.kpi_invoiced")}</TableHead>
              <TableHead className="text-right">{t("profitability:revenue.kpi_collected")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.points.map((point) => (
              <TableRow key={point.month} className="h-11">
                <TableCell className="capitalize">{formatMonthLong(point.month)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatEur(point.invoiced)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatEur(point.collected)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </div>
  );
}

function KpiCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{value}</p>
    </div>
  );
}

function LoadingState() {
  return (
    <div>
      <div className="mb-6 grid grid-cols-2 gap-4 md:max-w-xl">
        <Skeleton className="h-20 w-full rounded-lg" />
        <Skeleton className="h-20 w-full rounded-lg" />
      </div>
      <Skeleton className="mb-6 h-[280px] w-full rounded-lg" />
      <TableContainer>
        {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
          <div
            key={i}
            className="flex h-11 items-center gap-4 border-b border-slate-100 px-4 last:border-0"
          >
            <Skeleton className="h-4 w-32" />
            <Skeleton className="ml-auto h-4 w-24" />
            <Skeleton className="h-4 w-24" />
          </div>
        ))}
      </TableContainer>
    </div>
  );
}

function EmptyState() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <TrendingUp className="h-10 w-10 text-slate-300" />
      <h2 className="text-sm font-semibold text-slate-900">{t("profitability:revenue.empty_title")}</h2>
      <p className="max-w-sm text-sm text-slate-500">{t("profitability:revenue.empty_body")}</p>
    </div>
  );
}
