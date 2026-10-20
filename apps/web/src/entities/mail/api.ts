import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";

// Couche data de l'entité `mail` : statut SMTP (aucun détail de config exposé) et email de test.

const MAIL_STATUS_STALE_MS = 5 * 60_000;

export interface MailStatus {
  configured: boolean;
}

export function useMailStatus() {
  return useQuery({
    queryKey: ["mail", "status"],
    queryFn: () => api.get<MailStatus>("/settings/email/status"),
    staleTime: MAIL_STATUS_STALE_MS,
    refetchOnWindowFocus: false,
  });
}

export function useSendTestEmail() {
  return useMutation({
    mutationFn: (input: { to?: string }) => api.post<{ sent: true; to: string }>("/settings/email/test", input),
  });
}
