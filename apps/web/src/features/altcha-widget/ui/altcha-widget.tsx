import { useEffect, useRef, useState } from "react";
import type {} from "altcha/types/react";

// Widget ALTCHA invisible (ONB-03, D-10) : preuve de travail résolue dans le navigateur à la soumission du
// formulaire parent (auto="onsubmit"), sans tiers ni cookie. Le paquet n'est importé qu'au montage : quand le
// captcha est désactivé, ce composant n'est pas rendu et rien n'est chargé. Contexte sécurisé (HTTPS ou
// localhost) et Web Workers requis ; sinon l'état passe à "error" et l'API répond CAPTCHA_INVALID.

export const ALTCHA_CHALLENGE_URL = "/api/public/altcha/challenge";

export type AltchaState = "unverified" | "verifying" | "verified" | "error" | "expired" | "code";

export interface AltchaWidgetProps {
  challengeUrl: string;
  /** Charge utile base64 une fois le défi résolu ; null dès que la solution n'est plus valable. */
  onPayload: (payload: string | null) => void;
  onStateChange: (state: AltchaState) => void;
}

interface StateChangeDetail {
  state: AltchaState;
}

interface VerifiedDetail {
  payload: string;
}

export function AltchaWidget({ challengeUrl, onPayload, onStateChange }: AltchaWidgetProps) {
  const widgetRef = useRef<HTMLElement>(null);
  const [loaded, setLoaded] = useState(false);
  // Les rappels du parent changent à chaque rendu : on lit toujours la dernière version sans réabonner.
  const callbacks = useRef({ onPayload, onStateChange });
  callbacks.current = { onPayload, onStateChange };

  useEffect(() => {
    let cancelled = false;
    // `altcha` d'abord : il pose le global $altcha dont les textes fr-fr ont besoin.
    import("altcha")
      .then(() => import("altcha/i18n/fr-fr"))
      .then(() => {
        if (!cancelled) setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) callbacks.current.onStateChange("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const widget = widgetRef.current;
    if (!loaded || widget === null) return;
    const handleStateChange = (event: Event) => {
      const { state } = (event as CustomEvent<StateChangeDetail>).detail;
      callbacks.current.onStateChange(state);
      if (state !== "verified") callbacks.current.onPayload(null);
    };
    const handleVerified = (event: Event) => {
      callbacks.current.onPayload((event as CustomEvent<VerifiedDetail>).detail.payload);
    };
    widget.addEventListener("statechange", handleStateChange);
    widget.addEventListener("verified", handleVerified);
    return () => {
      widget.removeEventListener("statechange", handleStateChange);
      widget.removeEventListener("verified", handleVerified);
    };
  }, [loaded]);

  if (!loaded) return null;
  return (
    <altcha-widget
      ref={widgetRef}
      challenge={challengeUrl}
      auto="onsubmit"
      display="invisible"
      language="fr-fr"
    />
  );
}
