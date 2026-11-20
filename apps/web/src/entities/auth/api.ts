import { useMutation, useQuery } from "@tanstack/react-query";
import type { PublicSignupConfigDto } from "@kessel/shared";
import { publicApi } from "@/shared/api/public-client";
import { sendVerificationEmail } from "@/shared/lib/auth";

// Config publique d'inscription : lue sans cookie (publicApi, credentials "omit"), aucun secret dedans.
export const PUBLIC_SIGNUP_CONFIG_KEY = ["public-signup-config"] as const;

export function usePublicSignupConfig() {
  return useQuery({
    queryKey: PUBLIC_SIGNUP_CONFIG_KEY,
    queryFn: () => publicApi.get<PublicSignupConfigDto>("/public/signup-config"),
    retry: 1,
  });
}

export function useResendVerificationEmail() {
  return useMutation({ mutationFn: (email: string) => sendVerificationEmail(email) });
}
