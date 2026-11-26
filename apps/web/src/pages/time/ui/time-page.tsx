import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { Eye } from "lucide-react";
import { parisToday, weekBounds } from "@kessel/shared";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useSession } from "@/shared/lib/use-session";
import { useTeamMembers } from "@/entities/time-entry/api";
import { StartTimerForm } from "@/features/start-timer-form/ui/start-timer-form";
import { ApprovalsTab } from "./approvals-tab";
import { EntriesList } from "./entries-list";
import { TimeGrid } from "./time-grid";
import { WeekControl } from "./week-control";

// Page « Temps » (D-04). Onglet, semaine et membre consulté vivent dans l'URL (?tab=, ?week=, ?member=,
// remplacement de l'historique, valeurs par défaut omises) : lien partageable, survit au rechargement.
// UX uniquement : l'onglet « À approuver » et le sélecteur de membre ne sont montrés qu'à un owner confirmé
// (fail-closed, D-10/D-14) ; le serveur re-contrôle chaque lecture (403 -> état d'erreur de l'onglet).

const TAB_VALUES = ["grid", "list", "approvals"] as const;
type TabValue = (typeof TAB_VALUES)[number];

const DEFAULT_TAB: TabValue = "grid";
const OWN_TIME_VALUE = "me";

function isTabValue(value: string | null): value is TabValue {
  return value !== null && (TAB_VALUES as readonly string[]).includes(value);
}

// `week` absent ou invalide -> semaine courante ; sinon normalisé au lundi de la semaine demandée.
function resolveMonday(week: string | null, currentMonday: string): string {
  if (week === null) return currentMonday;
  try {
    return weekBounds(week).from;
  } catch {
    // Paramètre d'URL invalide (RangeError) : on retombe sur la semaine courante.
    return currentMonday;
  }
}

export function TimePage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { isOwner } = useIsOwner();
  const { data: session } = useSession();
  const ownUserId = session?.user.id;

  const today = useMemo(() => parisToday(new Date()), []);
  const currentMonday = useMemo(() => weekBounds(today).from, [today]);

  const tabParam = searchParams.get("tab");
  const requestedTab = isTabValue(tabParam) ? tabParam : DEFAULT_TAB;
  const tab: TabValue = requestedTab === "approvals" && !isOwner ? DEFAULT_TAB : requestedTab;

  const monday = resolveMonday(searchParams.get("week"), currentMonday);
  const bounds = useMemo(() => weekBounds(monday), [monday]);

  const memberParam = searchParams.get("member");
  const viewedUserId = isOwner && memberParam ? memberParam : undefined;
  const readOnly = viewedUserId !== undefined && viewedUserId !== ownUserId;

  const { data: members } = useTeamMembers(isOwner);
  const viewed = members?.find((member) => member.userId === viewedUserId);
  const viewedName = viewed?.name ?? viewed?.email ?? t("time:page.this_member");

  const writeParams = (next: { tab: TabValue; monday: string; member: string | undefined }) => {
    const params = new URLSearchParams();
    if (next.tab !== DEFAULT_TAB) params.set("tab", next.tab);
    if (next.monday !== currentMonday) params.set("week", next.monday);
    if (next.member !== undefined) params.set("member", next.member);
    setSearchParams(params, { replace: true });
  };

  const onTabChange = (value: string) => {
    if (isTabValue(value)) writeParams({ tab: value, monday, member: viewedUserId });
  };

  const onWeekChange = (nextMonday: string) => writeParams({ tab, monday: nextMonday, member: viewedUserId });

  const onMemberChange = (value: string) =>
    writeParams({ tab, monday, member: value === OWN_TIME_VALUE ? undefined : value });

  const params = { userId: viewedUserId, from: bounds.from, to: bounds.to };
  const otherMembers = (members ?? []).filter((member) => member.userId !== ownUserId);

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("time:page.title")}</h1>
      </header>

      <div className="mb-6">
        <StartTimerForm />
      </div>

      <Tabs value={tab} onValueChange={onTabChange}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <TabsList>
            <TabsTrigger value="grid">{t("time:tabs.grid")}</TabsTrigger>
            <TabsTrigger value="list">{t("time:tabs.list")}</TabsTrigger>
            {isOwner && <TabsTrigger value="approvals">{t("time:tabs.approvals")}</TabsTrigger>}
          </TabsList>
          {tab === "approvals" ? null : (
            <div className="flex flex-wrap items-center gap-4">
              {isOwner && (
                <Select value={viewedUserId ?? OWN_TIME_VALUE} onValueChange={onMemberChange}>
                  <SelectTrigger className="w-56" aria-label={t("time:page.member_label")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={OWN_TIME_VALUE}>{t("time:page.my_time")}</SelectItem>
                    {otherMembers.map((member) => (
                      <SelectItem key={member.userId} value={member.userId}>
                        {member.name ?? member.email ?? member.userId}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <WeekControl monday={monday} currentMonday={currentMonday} onChange={onWeekChange} />
            </div>
          )}
        </div>

        {readOnly && tab !== "approvals" && (
          <div className="mt-4 flex items-center gap-2 rounded-md bg-slate-100 px-4 py-2 text-xs text-slate-700">
            <Eye className="h-4 w-4" />
            <p>{t("time:page.read_only_notice", { name: viewedName })}</p>
          </div>
        )}

        <TabsContent value="grid" className="mt-6">
          <TimeGrid params={params} bounds={bounds} today={today} readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="list" className="mt-6">
          <EntriesList params={params} readOnly={readOnly} />
        </TabsContent>
        {isOwner && (
          <TabsContent value="approvals" className="mt-6">
            <ApprovalsTab />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
