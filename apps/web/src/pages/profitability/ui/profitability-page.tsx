import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

interface PageParams extends PeriodChange {
  tab: TabValue;
}

function toSearchParams(next: PageParams): URLSearchParams {
  const params = new URLSearchParams();
  if (next.tab !== DEFAULT_TAB) params.set("tab", next.tab);
  if (next.period !== DEFAULT_PERIOD) params.set("period", next.period);
  if (next.period === CUSTOM_PERIOD) {
    if (next.from) params.set("from", next.from);
    if (next.to) params.set("to", next.to);
  }
  return params;
}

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

  // Dernier état écrit dans l'URL. React Router applique la navigation dans une transition : deux saisies
  // rapprochées (« Du » puis « Au », ou une date puis un onglet) liraient sinon les valeurs du rendu précédent
  // et écraseraient la première. La mise à jour fonctionnelle de setSearchParams part aussi de ce rendu.
  // `pendingSearch` : tant que l'URL n'a pas rattrapé la dernière écriture, un rendu intermédiaire ne
  // resynchronise pas `latest` ; une navigation externe (retour arrière) le resynchronise.
  const latest = useRef<PageParams>({ tab, period, from, to });
  const pendingSearch = useRef<string | null>(null);
  const search = searchParams.toString();
  useEffect(() => {
    if (pendingSearch.current !== null && pendingSearch.current !== search) return;
    pendingSearch.current = null;
    latest.current = { tab, period, from, to };
  }, [search, tab, period, from, to]);

  const writeParams = (change: Partial<PageParams>) => {
    const before = toSearchParams(latest.current).toString();
    const next = { ...latest.current, ...change };
    const params = toSearchParams(next);
    latest.current = next;
    if (params.toString() === before) return;
    pendingSearch.current = params.toString();
    setSearchParams(params, { replace: true });
  };

  const onTabChange = (value: string) => {
    if (isTabValue(value)) writeParams({ tab: value });
  };

  const onPeriodChange = (next: PeriodChange) => writeParams(next);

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
