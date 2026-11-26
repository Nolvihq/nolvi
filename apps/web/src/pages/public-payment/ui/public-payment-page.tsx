import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Elements } from "@stripe/react-stripe-js";
import { CheckCircle2, LinkIcon, Lock } from "lucide-react";
import { Separator } from "@/shared/ui/separator";
import { Skeleton } from "@/shared/ui/skeleton";
import { getStripe } from "@/shared/lib/stripe";
import { applyOrgLanguage, toAppLanguage } from "@/shared/i18n";
import { usePublicPayment, type PublicPayment } from "../api";
import {
  formatPaymentAmount,
  publicErrorState,
  publicPaymentDisplay,
  redirectReturnState,
  type PublicErrorState,
} from "../model";
import { CheckoutForm } from "./checkout-form";

// Page de paiement publique tokenisée — /pay/:token (hors AppShell authentifié).
// Machine à 6 états pilotée par la 03-UI-SPEC §States & Transitions :
//   loading → (410) → expired [terminal, agence + contact] ; (404/réseau) → unavailable [anti-énumération T-3-enum]
//   loading → (client_secret reçu) → ready → processing → succeeded | failed
//   failed → (réessayer) → ready  [bouton "Réessayer" dans CheckoutForm]
//
// Seule la clé publishable (VITE_STRIPE_PUBLISHABLE_KEY) transite côté navigateur (T-3-card SAQ A).

type PageState = "loading" | "ready" | "processing" | "succeeded" | "expired";

export function PublicPaymentPage() {
  const { t } = useTranslation();
  const { token = "" } = useParams();
  const query = usePublicPayment(token);
  const [pageState, setPageState] = useState<PageState>("loading");
  const succeededHeadingRef = useRef<HTMLHeadingElement>(null);

  // La page s'ouvre dans la langue de l'organisation, sauf choix mémorisé du visiteur. Rien n'est écrit :
  // ni stockage ni PATCH (T-06-121), le choix du visiteur reste dans son navigateur.
  const orgLocale = query.data?.locale;
  useEffect(() => {
    if (orgLocale) void applyOrgLanguage(orgLocale);
  }, [orgLocale]);

  // Passer à l'état "ready" une fois le client_secret disponible
  useEffect(() => {
    if (query.data && pageState === "loading") {
      setPageState("ready");
    }
  }, [query.data, pageState]);

  // Passer à l'état "expired" sur toute erreur ; publicErrorState distingue 410 (agence) de 404/réseau
  useEffect(() => {
    if (query.isError) {
      setPageState("expired");
    }
  }, [query.isError]);

  // Focus accessibilité : déplacer le focus vers le heading "Paiement confirmé" au montage succeeded
  useEffect(() => {
    if (pageState === "succeeded") {
      setTimeout(() => succeededHeadingRef.current?.focus(), 50);
    }
  }, [pageState]);

  // Retour de redirection (3DS, moyen asynchrone) : l'issue vient de redirect_status, jamais de la seule
  // présence de payment_intent_client_secret (CR-04). Échec ou absence -> le formulaire reste affiché.
  useEffect(() => {
    const returnState = redirectReturnState(window.location.search);
    if (returnState) setPageState(returnState);
  }, []);

  if (pageState === "expired") {
    return <ExpiredCard state={publicErrorState(query.error)} />;
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-md px-4 py-16">
        {pageState === "loading" ? (
          <PaymentSkeleton />
        ) : query.data ? (
          <PaymentCard
            payment={query.data}
            pageState={pageState}
            succeededHeadingRef={succeededHeadingRef}
            onSucceeded={() => setPageState("succeeded")}
            onProcessing={(processing) => setPageState(processing ? "processing" : "ready")}
          />
        ) : null}
        <footer className="mt-8 text-center text-xs text-slate-500">
          <p>{t("public-payment:page.powered_by")}</p>
        </footer>
      </div>
    </div>
  );
}

interface PaymentCardProps {
  payment: PublicPayment;
  pageState: PageState;
  succeededHeadingRef: React.RefObject<HTMLHeadingElement | null>;
  onSucceeded: () => void;
  onProcessing: (processing: boolean) => void;
}

function PaymentCard({ payment, pageState, succeededHeadingRef, onSucceeded, onProcessing }: PaymentCardProps) {
  const { t, i18n } = useTranslation();
  const display = publicPaymentDisplay(payment);
  const isInvoice = Boolean(payment.invoice);
  const formattedAmount = formatPaymentAmount(payment.amountCents, payment.currency);
  // Stripe Elements reçoit la langue active ; la clé remonte le formulaire quand la langue change.
  const stripeLocale = toAppLanguage(i18n.language);

  // Facture déjà réglée : pas de formulaire, calqué sur l'état succeeded.
  if (display.mode === "alreadyPaid") {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex flex-col items-center gap-4 py-12 text-center">
          <CheckCircle2 className="h-10 w-10 text-green-600" aria-hidden="true" />
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">{display.heading}</h1>
          <p className="text-sm leading-relaxed text-slate-600">{display.body}</p>
        </div>
      </div>
    );
  }

  // Type guard : mode "pay" garantit un clientSecret non null (publicPaymentDisplay).
  const clientSecret = payment.clientSecret as string;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6">
      {pageState === "succeeded" ? (
        // État succeeded : remplace le corps de la carte in-place
        <div className="flex flex-col items-center gap-4 py-12 text-center">
          <CheckCircle2 className="h-10 w-10 text-green-600" aria-hidden="true" />
          <h2
            ref={succeededHeadingRef as React.RefObject<HTMLHeadingElement>}
            tabIndex={-1}
            className="text-xl font-semibold tracking-tight text-slate-900"
          >
            {display.successHeading}
          </h2>
          <p className="text-sm leading-relaxed text-slate-600">{display.successBody}</p>
        </div>
      ) : (
        // États ready / processing
        <>
          <p className="text-sm font-semibold text-slate-900">{payment.orgName}</p>
          {display.subtitle && <p className="text-xs text-slate-500">{display.subtitle}</p>}
          <Separator className="my-4 bg-slate-200" />
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">{display.title}</h1>
          <p
            className={
              isInvoice
                ? "mt-2 text-xl font-semibold tabular-nums text-slate-900"
                : "my-4 text-3xl font-semibold text-slate-900"
            }
          >
            {formattedAmount}
          </p>
          {display.dueDateLabel && <p className="mt-1 text-sm text-slate-600">{display.dueDateLabel}</p>}
          <Separator className="my-4 bg-slate-200" />

          <Elements key={stripeLocale} stripe={getStripe()} options={{ clientSecret, locale: stripeLocale }}>
            <CheckoutForm
              amountCents={payment.amountCents}
              currency={payment.currency}
              onSucceeded={onSucceeded}
              onProcessing={onProcessing}
            />
          </Elements>

          <div className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("public-payment:page.stripe_notice")}</span>
          </div>
        </>
      )}
    </div>
  );
}

function PaymentSkeleton() {
  const { t } = useTranslation();
  return (
    <div
      className="rounded-lg border border-slate-200 bg-white p-6"
      role="status"
      aria-label={t("public-payment:page.loading")}
    >
      <Skeleton className="h-6 w-32" aria-hidden="true" />
      <Skeleton className="mt-4 h-20 w-full" aria-hidden="true" />
      <Skeleton className="mt-4 h-11 w-full" aria-hidden="true" />
    </div>
  );
}

// Carte « lien expiré » (410 : nom d'agence + email de contact) ou « lien indisponible » (404/réseau : aucun
// nom d'agence, anti-énumération T-3-enum). Aucun montant, numéro, logo ni couleur d'org (D-03, C-08).
// Rendu JSX uniquement : les champs du corps 410 sont validés par publicErrorState (T-01-43).
function ExpiredCard({ state }: { state: PublicErrorState }) {
  const { t } = useTranslation();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const isExpired = state.kind === "expired";
  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-md px-4 py-12">
        <div className="rounded-lg border border-slate-200 bg-white p-6 text-center">
          <LinkIcon className="mx-auto h-10 w-10 text-slate-400" aria-hidden="true" />
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="mt-4 text-xl font-semibold tracking-tight text-slate-900 focus:outline-none"
          >
            {isExpired ? t("public-payment:expired.heading_expired") : t("public-payment:expired.heading_unavailable")}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {state.kind === "expired"
              ? t("public-payment:expired.body_expired", { org: state.orgName })
              : t("public-payment:expired.body_unavailable")}
          </p>
          {isExpired && state.contactEmail && (
            <p className="mt-4 text-sm">
              <a
                href={`mailto:${state.contactEmail}`}
                className="font-semibold text-slate-900 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
              >
                {state.contactEmail}
              </a>
            </p>
          )}
        </div>
        <p className="mt-8 text-center text-xs text-slate-500">{t("public-payment:page.powered_by")}</p>
      </div>
    </div>
  );
}
