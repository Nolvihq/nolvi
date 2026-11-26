import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { OwnerOnlyState } from "./owner-only-state";
import {
  CUSTOM_PERIOD,
  DEFAULT_PERIOD,
  PeriodControl,
  isPeriodValue,
  resolvePageWindow,
  type PeriodChange,
} from "./period-control";
import { RevenueTab } from "./revenue-tab";
import { ProjectsTab } from "./projects-tab";
import { TeamTab } from "./team-tab";
import { ExportsTab } from "./exports-tab";

// Page Rentabilité (couche `pages`, D-10). Onglet et période vivent dans l'URL (?tab=, ?period=,
// ?from=&to= si personnalisée) : lien partageable, survit au rechargement. Un 403 sur n'importe quelle
// requête remplace tout le contenu sous le h1 par « Réservé au propriétaire ».

const TAB_VALUES = ["revenue", "projects", "team", "exports"] as const;
type TabValue = (typeof TAB_VALUES)[number];

const DEFAULT_TAB: TabValue = "revenue";

function isTabValue(value: string | null): value is TabValue {
  return value !== null && (TAB_VALUES as readonly string[]).includes(value);
}

export function ProfitabilityPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [forbidden, setForbidden] = useState(false);
  const onForbidden = useCallback(() => setForbidden(true), []);

  const tabParam = searchParams.get("tab");
  const periodParam = searchParams.get("period");
  const tab = isTabValue(tabParam) ? tabParam : DEFAULT_TAB;
  const period = isPeriodValue(periodParam) ? periodParam : DEFAULT_PERIOD;
  const from = period === CUSTOM_PERIOD ? (searchParams.get("from") ?? undefined) : undefined;
  const to = period === CUSTOM_PERIOD ? (searchParams.get("to") ?? undefined) : undefined;

  // `new Date()` n'est que l'horloge passée à la résolution partagée (fuseau Europe/Paris).
  const resolved = useMemo(() => resolvePageWindow(period, from, to, new Date()), [period, from, to]);

  const writeParams = (nextTab: TabValue, next: PeriodChange) => {
    const params = new URLSearchParams();
    if (nextTab !== DEFAULT_TAB) params.set("tab", nextTab);
    if (next.period !== DEFAULT_PERIOD) params.set("period", next.period);
    if (next.period === CUSTOM_PERIOD) {
      if (next.from) params.set("from", next.from);
      if (next.to) params.set("to", next.to);
    }
    setSearchParams(params, { replace: true });
  };

  const onTabChange = (value: string) => {
    if (isTabValue(value)) writeParams(value, { period, from, to });
  };

  const onPeriodChange = (next: PeriodChange) => writeParams(tab, next);

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("profitability:tabs.title")}</h1>
      </header>

      {forbidden ? (
        <OwnerOnlyState />
      ) : (
        <Tabs value={tab} onValueChange={onTabChange}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <TabsList>
              <TabsTrigger value="revenue">{t("profitability:tabs.revenue")}</TabsTrigger>
              <TabsTrigger value="projects">{t("profitability:tabs.projects")}</TabsTrigger>
              <TabsTrigger value="team">{t("profitability:tabs.team")}</TabsTrigger>
              <TabsTrigger value="exports">{t("profitability:tabs.exports")}</TabsTrigger>
            </TabsList>
            {tab === "projects" ? null : (
              <PeriodControl
                period={period}
                from={from}
                to={to}
                onChange={onPeriodChange}
                resolved={resolved}
              />
            )}
          </div>

          <TabsContent value="revenue">
            <RevenueTab window={resolved.window} onForbidden={onForbidden} />
          </TabsContent>
          <TabsContent value="projects">
            <ProjectsTab onForbidden={onForbidden} />
          </TabsContent>
          <TabsContent value="team">
            <TeamTab window={resolved.window} onForbidden={onForbidden} />
          </TabsContent>
          <TabsContent value="exports">
            <ExportsTab window={resolved.window} onForbidden={onForbidden} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
