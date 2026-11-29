import * as React from "react";
import * as RechartsPrimitive from "recharts";
import type { DefaultLegendContentProps, LegendPayload, TooltipPayloadEntry } from "recharts";
import { i18n } from "@/shared/i18n";
import { cn } from "@/shared/lib/utils";

// Chart — port shadcn manuel (recharts v3), pas de components.json. Adapté de ui.shadcn.com/docs/components/chart :
// couleurs en `var(--chart-N)` (oklch, format recharts v3), pas de thème sombre (non géré par l'app),
// pas d'icônes par série (inutile pour le graphique CA). Le contenu des tooltips/légendes ne reçoit jamais
// de coût interne : ce composant ne formate que ce que l'appelant lui passe.

export type ChartConfig = Record<string, { label?: React.ReactNode; color?: string }>;

interface ChartContextValue {
  config: ChartConfig;
}

const ChartContext = React.createContext<ChartContextValue | null>(null);

function useChart(): ChartContextValue {
  const context = React.useContext(ChartContext);
  if (!context) {
    throw new Error(i18n.t("shell:errors.chart_context"));
  }
  return context;
}

interface ChartContainerProps extends React.ComponentProps<"div"> {
  config: ChartConfig;
  children: React.ComponentProps<typeof RechartsPrimitive.ResponsiveContainer>["children"];
}

// Injecte `--color-<clé>` pour chaque série, scopé par un id unique (plusieurs graphiques sur la page).
function ChartStyle({ id, config }: { id: string; config: ChartConfig }) {
  const declarations = Object.entries(config)
    .filter(([, item]) => item.color)
    .map(([key, item]) => `  --color-${key}: ${item.color};`)
    .join("\n");

  if (!declarations) return null;

  return <style dangerouslySetInnerHTML={{ __html: `[data-chart="${id}"] {\n${declarations}\n}` }} />;
}

export const ChartContainer = React.forwardRef<HTMLDivElement, ChartContainerProps>(function ChartContainer(
  { id, className, children, config, ...props },
  ref,
) {
  const uniqueId = React.useId();
  const chartId = `chart-${id ?? uniqueId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <ChartContext.Provider value={{ config }}>
      <div
        ref={ref}
        data-chart={chartId}
        className={cn(
          "flex w-full justify-center text-xs",
          "[&_.recharts-cartesian-axis-tick_text]:fill-slate-500",
          "[&_.recharts-cartesian-grid_line]:stroke-slate-200",
          "[&_.recharts-curve.recharts-tooltip-cursor]:stroke-slate-300",
          "[&_.recharts-rectangle.recharts-tooltip-cursor]:fill-slate-100",
          "[&_.recharts-layer]:outline-hidden [&_.recharts-surface]:outline-hidden",
          className,
        )}
        {...props}
      >
        <ChartStyle id={chartId} config={config} />
        <RechartsPrimitive.ResponsiveContainer width="100%" height="100%">
          {children}
        </RechartsPrimitive.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
});

export const ChartTooltip = RechartsPrimitive.Tooltip;

interface ChartTooltipContentProps extends React.ComponentProps<"div"> {
  active?: boolean;
  payload?: ReadonlyArray<TooltipPayloadEntry>;
  label?: React.ReactNode;
  labelFormatter?: (label: React.ReactNode, payload: ReadonlyArray<TooltipPayloadEntry>) => React.ReactNode;
  formatter?: (value: number | string, name: string, entry: TooltipPayloadEntry) => React.ReactNode;
  hideLabel?: boolean;
  hideIndicator?: boolean;
  // Clé du payload dont la valeur est utilisée comme libellé de ligne (sinon `dataKey`).
  nameKey?: string;
}

export function ChartTooltipContent({
  active,
  payload,
  className,
  hideLabel = false,
  hideIndicator = false,
  label,
  labelFormatter,
  formatter,
  nameKey,
}: ChartTooltipContentProps) {
  const { config } = useChart();

  if (!active || !payload?.length) return null;

  const items = payload.filter((item) => item.type !== "none");
  const heading = hideLabel
    ? null
    : labelFormatter
      ? labelFormatter(label, payload)
      : label;

  return (
    <div
      className={cn(
        "grid min-w-32 items-start gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md",
        className,
      )}
    >
      {heading ? <div className="font-semibold text-slate-900">{heading}</div> : null}
      <div className="grid gap-1">
        {items.map((item, index) => {
          const key = String(nameKey ?? item.name ?? item.dataKey ?? "value");
          const itemConfig = config[key] ?? config[String(item.dataKey ?? "")];
          const indicatorColor = item.color ?? item.fill ?? itemConfig?.color;
          const rawValue = item.value;

          return (
            <div key={`${key}-${index}`} className="flex w-full items-center gap-2">
              {hideIndicator ? null : (
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                  style={{ backgroundColor: indicatorColor }}
                />
              )}
              <span className="flex flex-1 items-center justify-between gap-4 leading-none">
                <span className="text-slate-500">{itemConfig?.label ?? item.name}</span>
                {rawValue !== undefined && rawValue !== null ? (
                  <span className="font-semibold tabular-nums text-slate-900">
                    {formatter
                      ? formatter(rawValue as number | string, String(item.name ?? key), item)
                      : String(rawValue)}
                  </span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const ChartLegend = RechartsPrimitive.Legend;

interface ChartLegendContentProps extends React.ComponentProps<"div"> {
  payload?: ReadonlyArray<LegendPayload>;
  verticalAlign?: DefaultLegendContentProps["verticalAlign"];
  hideIcon?: boolean;
  nameKey?: string;
}

export function ChartLegendContent({
  className,
  hideIcon = false,
  payload,
  verticalAlign = "bottom",
  nameKey,
}: ChartLegendContentProps) {
  const { config } = useChart();

  if (!payload?.length) return null;

  return (
    <div
      className={cn("flex items-center justify-center gap-4", verticalAlign === "top" ? "pb-3" : "pt-3", className)}
    >
      {payload
        .filter((item) => item.type !== "none")
        .map((item) => {
          const key = String(nameKey ?? item.dataKey ?? item.value ?? "value");
          const itemConfig = config[key];

          return (
            <div key={String(item.value)} className="flex items-center gap-2">
              {hideIcon ? null : (
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                  style={{ backgroundColor: item.color }}
                />
              )}
              <span className="text-slate-600">{itemConfig?.label ?? item.value}</span>
            </div>
          );
        })}
    </div>
  );
}
