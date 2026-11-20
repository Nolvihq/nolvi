import type { ReactNode } from "react";
import { cn } from "@/shared/lib/utils";

// Carte d'authentification partagée (login, vérification, réinitialisation, assistant) : fond plein écran
// slate-50, marge p-4 pour garder 16px de part et d'autre à 375px, carte centrée (04-UI-SPEC).
// `sm` pour les formulaires, `lg` pour l'assistant et l'écran d'acceptation.
const SIZE_CLASS = { sm: "max-w-sm", lg: "max-w-lg" } as const;

interface AuthCardProps {
  size: keyof typeof SIZE_CLASS;
  children: ReactNode;
}

export function AuthCard({ size, children }: AuthCardProps) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div
        className={cn(
          "w-full rounded-lg border border-slate-200 bg-white p-8 shadow-sm",
          SIZE_CLASS[size],
        )}
      >
        {children}
      </div>
    </div>
  );
}
