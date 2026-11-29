import type { ReactNode } from "react";
import { cn } from "@/shared/lib/utils";

// Carte d'authentification partagée (login, vérification, réinitialisation, assistant) : fond plein écran
// slate-50, marge p-4 pour garder 16px de part et d'autre à 375px, carte centrée (04-UI-SPEC).
// `sm` pour les formulaires, `lg` pour l'assistant et l'écran d'acceptation.
// La carte est le repère `main` de ces écrans, tous montés hors AppShell. MobileNotice est monté à côté de
// l'AppShell, mais MobileGate masque l'un des deux en CSS : un seul `main` visible à la fois.
const SIZE_CLASS = { sm: "max-w-sm", lg: "max-w-lg" } as const;

interface AuthCardProps {
  size: keyof typeof SIZE_CLASS;
  children: ReactNode;
}

export function AuthCard({ size, children }: AuthCardProps) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div
        className={cn(
          "w-full rounded-lg border border-slate-200 bg-white p-8 shadow-sm",
          SIZE_CLASS[size],
        )}
      >
        {children}
      </div>
    </main>
  );
}
