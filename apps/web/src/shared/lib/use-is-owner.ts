import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";

// Rôle réel du membre dans l'organisation active (Better Auth, plugin organization).
//
// Pourquoi pas `useSessionRole` : il lit `data.member.role` dans la réponse de get-session, qui ne contient
// pas ce champ. Son `isViewer` vaut donc toujours false et ne doit pas piloter les contrôles de la Phase 5.
// Ici le rôle vient de l'endpoint dédié, via UNE seule requête (clé ["session", "role"]) partagée par
// `useActiveRole` et `useIsOwner` : un seul appel réseau quel que soit le nombre de consommateurs.
//
// Consommateurs : écrans temps (saisie, chrono) -> `useActiveRole().isViewer` pour masquer les contrôles
// d'écriture ; onglet « À approuver » et sélecteur de membre -> `useIsOwner()`.
//
// Sécurité (D-10/D-14) : usage UX uniquement, l'autorité reste le serveur (RolesGuard 403, assertOwner).
//  - `isOwner` est fail-closed : false pendant le chargement et en cas d'erreur.
//  - `isViewer` est fail-open : false tant qu'un rôle viewer n'est pas confirmé (convention de use-session-role) ;
//    mieux vaut un bouton inutile, refusé par le serveur, qu'une fonction légitime masquée.

const ROLE_STALE_TIME_MS = 5 * 60 * 1000;

export interface RoleFlags {
  isOwner: boolean;
  isViewer: boolean;
}

export function roleFlags(role: string | null | undefined): RoleFlags {
  return { isOwner: role === "owner", isViewer: role === "viewer" };
}

export interface ActiveRole extends RoleFlags {
  role: string | null;
  isLoading: boolean;
}

export function useActiveRole(): ActiveRole {
  const { data, isLoading } = useQuery({
    queryKey: ["session", "role"],
    queryFn: () => api.get<{ role: string }>("/auth/organization/get-active-member-role"),
    staleTime: ROLE_STALE_TIME_MS,
    retry: false,
  });
  const role = data?.role ?? null;
  return { role, ...roleFlags(role), isLoading };
}

export function useIsOwner(): { isOwner: boolean; isLoading: boolean } {
  const { isOwner, isLoading } = useActiveRole();
  return { isOwner, isLoading };
}
