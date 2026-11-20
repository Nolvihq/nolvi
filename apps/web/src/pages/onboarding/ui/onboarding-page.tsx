import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { PageError, SkeletonForm } from "@/shared/ui/page-states";
import { cn } from "@/shared/lib/utils";
import { useSignOut } from "@/shared/lib/use-session";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import {
  FieldError,
  LEGAL_FIELD_IDS,
  LegalAddressFields,
  OperationCategoryField,
  SiretField,
  type LegalFormErrors,
} from "@/features/legal-identity-form/ui/legal-identity-fields";
import { VatRegimeField } from "@/features/legal-identity-form/ui/vat-regime-field";
import { BrandingFields } from "@/features/branding-form/ui/branding-fields";
import {
  useAccessState,
  useCompleteOnboarding,
  useOnboardingSettings,
  usePatchOrgSettings,
  useUpdateOrgName,
  type OnboardingSettings,
  type OnboardingSettingsPatch,
} from "@/entities/access/api";
import {
  brandingStepColorError,
  brandingStepInitial,
  brandingStepPatch,
  initialOrgName,
  legalStepErrors,
  legalStepInitial,
  legalStepPatch,
  type BrandingStepValues,
  type LegalStepValues,
} from "@/entities/access/model";

// OnboardingPage : assistant d'après inscription en trois écrans (ONB-05, D-12, D-13, UI-SPEC Surface 4).
// Rendu sous AuthGuard (session et textes acceptés) mais hors AppShell. Pas d'index d'écran côté serveur :
// chaque « Enregistrer et continuer » enregistre aussitôt, un rechargement repart de l'écran 1 avec les
// valeurs enregistrées. Réservé à l'owner dont l'assistant n'est pas terminé, sinon retour à /.

const STEP_COUNT = 3;
type Step = 1 | 2 | 3;

const SAVE_ERROR = "Impossible d'enregistrer. Réessayez.";
const READY_TOAST = "Votre espace est prêt.";
const NAME_REQUIRED = "Saisissez le nom de votre organisation.";
// Le serveur refuse plus de 120 points de code ; maxLength borne en unités UTF-16 (strictement plus sûr).
const ORG_NAME_MAX_LENGTH = 120;
const SAVE_LABEL = "Enregistrer et continuer";
const FINISH_LABEL = "Enregistrer et terminer";
const PENDING_LABEL = "Enregistrement…";

const STEP_COPY: Record<Step, { title: string; help: string }> = {
  1: {
    title: "Comment s'appelle votre organisation ?",
    help: "Il apparaît sur vos propositions et vos factures. Vous pourrez le modifier plus tard.",
  },
  2: {
    title: "Vos informations légales",
    help: "Elles sont obligatoires pour émettre une facture. Vous pouvez les compléter plus tard depuis la checklist.",
  },
  3: {
    title: "Votre logo et votre couleur",
    help: "Ils personnalisent le portail de vos clients. Vous pourrez les changer à tout moment dans Branding.",
  },
};

interface StepFooterProps {
  primaryLabel: string;
  isPending: boolean;
  primaryDisabled?: boolean;
  onBack?: () => void;
  onSkip?: () => void;
}

// Boutons de pied : Retour et Passer à gauche, bouton principal à droite ; empilés (principal en haut)
// sous 480 px.
function StepFooter({ primaryLabel, isPending, primaryDisabled, onBack, onSkip }: StepFooterProps) {
  return (
    <div className="flex flex-col-reverse gap-2 min-[480px]:flex-row min-[480px]:items-center min-[480px]:justify-between">
      <div className="flex flex-col gap-2 min-[480px]:flex-row">
        {onBack && (
          <Button type="button" variant="ghost" onClick={onBack} disabled={isPending}>
            Retour
          </Button>
        )}
        {onSkip && (
          <Button type="button" variant="ghost" onClick={onSkip} disabled={isPending}>
            Passer cette étape
          </Button>
        )}
      </div>
      <Button type="submit" disabled={primaryDisabled || isPending} aria-busy={isPending}>
        {isPending ? PENDING_LABEL : primaryLabel}
      </Button>
    </div>
  );
}

interface NameStepProps {
  savedName: string;
  onSaved: () => void;
}

function NameStep({ savedName, onSaved }: NameStepProps) {
  const { mutate: updateName, isPending } = useUpdateOrgName();
  const [name, setName] = useState(() => initialOrgName(savedName));
  const [touched, setTouched] = useState(false);
  const isEmpty = name.trim() === "";
  const error = touched && isEmpty ? NAME_REQUIRED : undefined;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (isEmpty) {
      setTouched(true);
      document.getElementById("onboarding-name")?.focus();
      return;
    }
    updateName(name.trim(), { onSuccess: onSaved, onError: () => toast.error(SAVE_ERROR) });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Label htmlFor="onboarding-name">Nom de l'organisation</Label>
        <Input
          id="onboarding-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => setTouched(true)}
          maxLength={ORG_NAME_MAX_LENGTH}
          disabled={isPending}
          className={cn(error && "border-red-400")}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? "onboarding-name-error" : undefined}
        />
        <FieldError id="onboarding-name-error" message={error} />
      </div>
      <StepFooter primaryLabel={SAVE_LABEL} isPending={isPending} primaryDisabled={isEmpty} />
    </form>
  );
}

interface LegalStepProps {
  settings: OnboardingSettings;
  onSaved: () => void;
  onBack: () => void;
  onSkip: () => void;
}

function LegalStep({ settings, onSaved, onBack, onSkip }: LegalStepProps) {
  const { mutate: patchSettings, isPending } = usePatchOrgSettings();
  const [initial] = useState(() => legalStepInitial(settings));
  const [values, setValues] = useState<LegalStepValues>(initial);
  const [errors, setErrors] = useState<LegalFormErrors>({});

  function setField<K extends keyof LegalStepValues>(field: K, value: LegalStepValues[K]) {
    setValues((prev) => ({ ...prev, [field]: value }));
    if (field in errors) setErrors((prev) => ({ ...prev, [field]: undefined }));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const found = legalStepErrors(values, settings.siret);
    setErrors(found);
    const firstInvalid = (Object.keys(found) as (keyof typeof found)[])[0];
    if (firstInvalid) {
      document.getElementById(LEGAL_FIELD_IDS[firstInvalid])?.focus();
      return;
    }
    const patch = legalStepPatch(values, initial);
    if (Object.keys(patch).length === 0) {
      onSaved();
      return;
    }
    patchSettings(patch, { onSuccess: onSaved, onError: () => toast.error(SAVE_ERROR) });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-6">
      <SiretField
        value={values.siret}
        onChange={(value) => setField("siret", value)}
        error={errors.siret}
        legacyWarning={false}
        disabled={isPending}
      />
      <LegalAddressFields values={values} onChange={setField} errors={errors} disabled={isPending} />
      <VatRegimeField value={values.vatRegime} onChange={(value) => setField("vatRegime", value)} disabled={isPending} />
      <OperationCategoryField
        value={values.defaultOperationCategory}
        onChange={(value) => setField("defaultOperationCategory", value)}
        disabled={isPending}
      />
      <StepFooter primaryLabel={SAVE_LABEL} isPending={isPending} onBack={onBack} onSkip={onSkip} />
    </form>
  );
}

interface BrandingStepProps {
  settings: OnboardingSettings;
  onBack: () => void;
  onDone: () => void;
}

function BrandingStep({ settings, onBack, onDone }: BrandingStepProps) {
  const { mutateAsync: patchSettings } = usePatchOrgSettings();
  const { mutateAsync: completeOnboarding } = useCompleteOnboarding();
  const [initial] = useState(() => brandingStepInitial(settings));
  const [values, setValues] = useState<BrandingStepValues>(initial);
  const [isBusy, setIsBusy] = useState(false);
  const colorError = brandingStepColorError(values.brandColor);

  // Enregistre ce qui est saisi (sauf si on passe l'étape), puis pose la fin d'assistant côté API.
  async function finish(patch: OnboardingSettingsPatch) {
    setIsBusy(true);
    try {
      if (Object.keys(patch).length > 0) await patchSettings(patch);
      await completeOnboarding();
      toast.success(READY_TOAST);
      onDone();
    } catch {
      toast.error(SAVE_ERROR);
    } finally {
      setIsBusy(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (colorError) return;
    void finish(brandingStepPatch(values, initial));
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-6">
      <BrandingFields
        logo={values.logo}
        brandColor={values.brandColor}
        onChange={(field, value) => setValues((prev) => ({ ...prev, [field]: value }))}
        errors={{ brandColor: colorError }}
        disabled={isBusy}
      />
      <StepFooter
        primaryLabel={FINISH_LABEL}
        isPending={isBusy}
        primaryDisabled={colorError !== null}
        onBack={onBack}
        onSkip={() => void finish({})}
      />
    </form>
  );
}

interface ProgressProps {
  step: Step;
}

function Progress({ step }: ProgressProps) {
  return (
    <div className="mb-6 flex flex-col gap-2">
      <p className="text-xs text-slate-500">
        Étape {step} sur {STEP_COUNT}
      </p>
      <div
        role="progressbar"
        aria-label="Progression de l'assistant"
        aria-valuemin={1}
        aria-valuemax={STEP_COUNT}
        aria-valuenow={step}
        aria-valuetext={`Étape ${step} sur ${STEP_COUNT}`}
        className="flex gap-1"
      >
        {([1, 2, 3] as const).map((n) => (
          <div key={n} className={cn("h-1 flex-1 rounded-full", n <= step ? "bg-slate-900" : "bg-slate-200")} />
        ))}
      </div>
    </div>
  );
}

interface WithSettingsProps {
  settings: ReturnType<typeof useOnboardingSettings>;
  children: (data: OnboardingSettings) => ReactNode;
}

// Les écrans 2 et 3 partent des valeurs enregistrées : attente (ou échec fermé) avant d'afficher les champs.
function WithSettings({ settings, children }: WithSettingsProps) {
  if (settings.isPending) return <SkeletonForm fields={4} />;
  if (settings.isError) return <PageError onRetry={() => void settings.refetch()} />;
  return <>{children(settings.data)}</>;
}

interface WizardProps {
  orgName: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

function Wizard({ orgName, headingRef }: WizardProps) {
  const navigate = useNavigate();
  const signOut = useSignOut();
  const settings = useOnboardingSettings();
  const [step, setStep] = useState<Step>(1);
  const shownStep = useRef<Step>(step);

  // Le focus va au H1 à chaque changement d'écran (pas au premier rendu : le point focal est le champ nom).
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    headingRef.current?.focus();
  }, [step, headingRef]);

  const copy = STEP_COPY[step];

  return (
    <AuthCard size="lg">
      <Progress step={step} />
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="break-words text-xl font-semibold tracking-tight text-slate-900 outline-none"
      >
        {copy.title}
      </h1>
      <p className="mb-6 mt-1 break-words text-sm text-slate-500">{copy.help}</p>

      {step === 1 && <NameStep savedName={orgName} onSaved={() => setStep(2)} />}
      {step === 2 && (
        <WithSettings settings={settings}>
          {(data) => (
            <LegalStep settings={data} onSaved={() => setStep(3)} onBack={() => setStep(1)} onSkip={() => setStep(3)} />
          )}
        </WithSettings>
      )}
      {step === 3 && (
        <WithSettings settings={settings}>
          {(data) => <BrandingStep settings={data} onBack={() => setStep(2)} onDone={() => navigate("/")} />}
        </WithSettings>
      )}

      <button
        type="button"
        onClick={() => void signOut().then(() => window.location.replace("/login"))}
        className="mt-6 text-xs text-slate-500 underline underline-offset-2"
      >
        Se déconnecter
      </button>
    </AuthCard>
  );
}

export function OnboardingPage() {
  const { data: access } = useAccessState();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // AuthGuard n'ouvre la page qu'avec un état d'accès chargé ; sans état, rien n'est rendu (échec fermé).
  if (!access) return null;
  if (access.onboardingCompleted || access.role !== "owner") return <Navigate to="/" replace />;

  return <Wizard orgName={access.orgName} headingRef={headingRef} />;
}
