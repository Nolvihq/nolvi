import { NavLink, Navigate, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Bot, Brain, Briefcase, Building2, Clock, Columns3, FileCheck2, FileText, FolderKanban, Key, KeyRound, Landmark, LayoutTemplate, LogOut, Paintbrush, Receipt, ReceiptText, Scale, ShieldCheck, Sparkles, Tag, TrendingUp, Users } from "lucide-react";
import { cn } from "@/shared/lib/utils";
import { useSession, useSignOut } from "@/shared/lib/use-session";
import { TimerWidget } from "@/features/timer-widget/ui/timer-widget";
import { AccessGate } from "@/widgets/access-gate/ui/access-gate";
import { MobileGate } from "@/widgets/mobile-notice/ui/mobile-gate";
import { DepositDraftBanner } from "./deposit-draft-banner";
import { LanguageSwitch } from "./language-switch";
import { MonthlyExportFailedBanner } from "./monthly-export-failed-banner";

// App-shell — couche `widgets` de la FSD. Layout unique (02-UI-SPEC) réutilisé par toutes les
// pages : sidebar fixe 240px (bg-white border-r) + zone content slate-50.
//
// Deux variantes de zone content partageant la MÊME sidebar :
// - AppShell (par défaut) : content capé `max-w-6xl` (pages CRUD denses).
// - WideAppShell : content pleine largeur (éditeur de proposition — 03-UI-SPEC : la page éditeur
//   échappe au cap pour afficher éditeur + quote builder côte à côte).

interface NavItemProps {
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
}

function NavItem({ to, icon: Icon, label }: NavItemProps) {
  return (
    <NavLink
      to={to}
      end
      className={({ isActive }) =>
        cn(
          "flex h-9 items-center gap-2 rounded-md px-3 text-sm",
          isActive
            ? "bg-slate-100 font-semibold text-slate-900"
            : "text-slate-600 hover:bg-slate-50",
        )
      }
    >
      <Icon className="h-4 w-4" />
      {label}
    </NavLink>
  );
}

// Liens permanents vers les textes légaux (RGPD-03) : liste statique, aucune requête, nouvel onglet.
// Le libellé est résolu au rendu (clé littérale, langue active) : la liste ne porte que `to` et la clé.
const LEGAL_LINKS = [
  { to: "/legal/cgu", labelKey: "shell:legal_links.terms" },
  { to: "/legal/confidentialite", labelKey: "shell:legal_links.privacy" },
] as const;

function Sidebar() {
  const signOut = useSignOut();
  const { t } = useTranslation();

  return (
    <aside className="flex w-60 flex-col border-r border-slate-200 bg-white">
      <div className="px-4 py-5 text-base font-semibold tracking-tight">Nolvi</div>
      <nav className="flex flex-col gap-1 px-2">
        <NavItem to="/" icon={Users} label={t("shell:nav.contacts")} />
        <NavItem to="/deals" icon={Briefcase} label={t("shell:nav.deals")} />
        <NavItem to="/pipeline" icon={Columns3} label={t("shell:nav.pipeline")} />
        <NavItem to="/organisations" icon={Building2} label={t("shell:nav.organisations")} />
        <NavItem to="/projects" icon={FolderKanban} label={t("shell:nav.projects")} />
        <NavItem to="/time" icon={Clock} label={t("shell:nav.time")} />
        <NavItem to="/profitability" icon={TrendingUp} label={t("shell:nav.profitability")} />
        <NavItem to="/invoices" icon={ReceiptText} label={t("shell:nav.invoices")} />
        <NavItem to="/banking" icon={Landmark} label={t("shell:nav.banking")} />
        <NavItem to="/proposals" icon={FileText} label={t("shell:nav.proposals")} />
        <NavItem to="/dataset" icon={Brain} label={t("shell:nav.dataset")} />
        <NavItem to="/pricing" icon={Tag} label={t("shell:nav.pricing")} />
        <NavItem to="/templates" icon={LayoutTemplate} label={t("shell:nav.templates")} />
        <NavItem to="/settings/api" icon={Key} label={t("shell:nav.api")} />
        <NavItem to="/settings/assistants" icon={Bot} label={t("shell:nav.assistants")} />
        <NavItem to="/settings/vat" icon={Receipt} label={t("shell:nav.vat")} />
        <NavItem to="/settings/legal" icon={Scale} label={t("shell:nav.legal")} />
        <NavItem to="/settings/einvoicing" icon={FileCheck2} label={t("einvoicing:nav.label")} />
        <NavItem to="/settings/branding" icon={Paintbrush} label={t("shell:nav.branding")} />
        <NavItem to="/settings/ai" icon={Sparkles} label={t("shell:nav.ai")} />
        <NavItem to="/settings/sso" icon={KeyRound} label={t("shell:nav.sso")} />
        <NavItem to="/settings/data" icon={ShieldCheck} label={t("shell:nav.data")} />
      </nav>
      <div className="mt-auto border-t border-slate-200 px-4 py-3 flex flex-col gap-2">
        <LanguageSwitch />
        <button
          onClick={() => signOut().then(() => window.location.replace("/login"))}
          className="flex h-8 items-center gap-2 rounded-md px-3 text-xs text-slate-500 hover:bg-slate-50"
        >
          <LogOut className="h-3.5 w-3.5" />
          {t("shell:sign_out")}
        </button>
        <div className="flex flex-wrap gap-x-3 px-3 text-xs text-slate-500">
          {LEGAL_LINKS.map((link) => (
            <a
              key={link.to}
              href={link.to}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-6 items-center hover:underline"
            >
              {t(link.labelKey)}
            </a>
          ))}
        </div>
      </div>
    </aside>
  );
}

// Guard de session — bloque le rendu du dashboard tant que la session n'est pas vérifiée.
// Pas de session → redirect /login. Better Auth pose le cookie httpOnly ; l'app ne stocke aucun token.
// Ordre des gardes (04-UI-SPEC U-01) : session, textes en attente, assistant (owner), application.
// AccessGate porte les trois dernières ; AppShell, WideAppShell et /onboarding passent par ce guard.
// Sous 768 px (md), MobileGate affiche la page « version mobile à venir » à la place de l'interface.
// Les routes publiques n'utilisent pas ce guard.
// `allowMobile` : écran à ouvrir aussi sur mobile (consentement d'un assistant IA, lancé depuis un téléphone),
// sans la page « version mobile à venir ». Les gardes de session et d'accès restent appliquées.
interface AuthGuardProps {
  children: React.ReactNode;
  allowMobile?: boolean;
}

export function AuthGuard({ children, allowMobile = false }: AuthGuardProps) {
  const { data: session, isPending } = useSession();
  const { t } = useTranslation();

  if (isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-400">
        {t("shell:loading")}
      </div>
    );
  }

  if (!session) {
    return <Navigate to="/login" replace />;
  }

  if (allowMobile) return <AccessGate>{children}</AccessGate>;

  return (
    <MobileGate>
      <AccessGate>{children}</AccessGate>
    </MobileGate>
  );
}

// Barre haute globale (A-01) : h-12 sticky, ne contient que le widget chrono (D-04).
function AppTopBar() {
  return (
    <div className="sticky top-0 z-30 flex h-12 items-center justify-end border-b border-slate-200 bg-white px-8">
      <TimerWidget />
    </div>
  );
}

// Layout capé (pages CRUD denses) : content px-8 py-8 + cap max-w-6xl centré.
export function AppShell() {
  return (
    <AuthGuard>
      <div className="flex min-h-screen bg-slate-50 text-slate-900">
        <Sidebar />
        <main className="min-w-0 flex-1">
          <AppTopBar />
          <div className="px-8 py-8">
            <div className="mx-auto max-w-6xl">
              <DepositDraftBanner />
              <MonthlyExportFailedBanner />
              <Outlet />
            </div>
          </div>
        </main>
      </div>
    </AuthGuard>
  );
}

// Layout pleine largeur (éditeur de proposition) : pas de cap, pas de padding (la page éditeur gère
// son header sticky et son body en pleine largeur — 03-UI-SPEC §Proposal Editor page).
export function WideAppShell() {
  return (
    <AuthGuard>
      <div className="flex min-h-screen bg-slate-50 text-slate-900">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col">
          <AppTopBar />
          <Outlet />
        </main>
      </div>
    </AuthGuard>
  );
}
