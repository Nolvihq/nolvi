import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { isValidBrandColor, DEFAULT_BRAND_COLOR } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageError } from "@/shared/ui/page-states";
import { BrandingFields } from "@/features/branding-form/ui/branding-fields";
import { useSessionRole } from "@/shared/lib/use-session-role";
import { useOrgSettings, useUpdateBranding } from "../api";

// SettingsBrandingPage — page /settings/branding (Plan 08-04, PORT-07).
// Formulaire branding de l'org : logo (URL) + couleur primaire (hex).
// Patterns miroir settings-vat-page : SkeletonForm + ErrorState + viewer gating + toast Sonner.
// Validation brandColor : client-side inline UX + serveur fait autorité (BadRequestException 400).
// Anti CSS injection : isValidBrandColor (@kessel/shared) validé serveur avant persistence (T-8-css).

function SkeletonForm() {
  return (
    <div className="flex flex-col gap-6" aria-hidden="true">
      {Array.from({ length: 2 }).map((_, i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-10 w-full" />
        </div>
      ))}
      <Skeleton className="h-10 w-40" />
    </div>
  );
}

interface BrandingFormProps {
  initialLogo: string | null;
  initialBrandColor: string | null;
  isViewer: boolean;
}

function BrandingForm({ initialLogo, initialBrandColor, isViewer }: BrandingFormProps) {
  const { t } = useTranslation();
  const { mutate: update, isPending } = useUpdateBranding();

  const [logo, setLogo] = useState<string>(initialLogo ?? "");
  const [brandColor, setBrandColor] = useState<string>(initialBrandColor ?? DEFAULT_BRAND_COLOR);
  const [colorError, setColorError] = useState<string | null>(null);

  // Sync si les données initiales changent (refetch).
  useEffect(() => {
    setLogo(initialLogo ?? "");
    setBrandColor(initialBrandColor ?? DEFAULT_BRAND_COLOR);
  }, [initialLogo, initialBrandColor]);

  function handleColorChange(value: string) {
    setBrandColor(value);
    // Validation inline : UX seulement, le serveur est l'autorité.
    if (value && !isValidBrandColor(value)) {
      setColorError(t("settings-branding:branding.form.color_invalid"));
    } else {
      setColorError(null);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Le bouton submit est désactivé tant que colorError est défini (validation inline en continu),
    // donc le chemin d'envoi est déjà protégé — pas de re-validation ici.

    update(
      {
        logo: logo || undefined,
        brandColor: brandColor || undefined,
      },
      {
        onSuccess: () => {
          toast.success(t("settings-branding:branding.form.saved_toast"));
        },
        onError: (err) => {
          if (err.isBrandColorInvalid) {
            setColorError(t("settings-branding:branding.form.color_invalid"));
          } else {
            toast.error(t("settings-branding:branding.form.update_error"));
          }
        },
      },
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex max-w-lg flex-col gap-6">
      <BrandingFields
        logo={logo}
        brandColor={brandColor}
        onChange={(field, value) => (field === "logo" ? setLogo(value) : handleColorChange(value))}
        errors={{ brandColor: colorError }}
        disabled={isViewer || isPending}
      />

      <div>
        <Button type="submit" disabled={isViewer || isPending || !!colorError}>
          {isPending ? t("settings-branding:branding.form.saving") : t("settings-branding:branding.form.save")}
        </Button>
      </div>
    </form>
  );
}

export function SettingsBrandingPage() {
  const { t } = useTranslation();
  const { isViewer } = useSessionRole();
  const { data, isPending, isError, refetch } = useOrgSettings();

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          {t("settings-branding:branding.page.title")}
        </h1>
      </header>

      {isPending ? (
        <SkeletonForm />
      ) : isError ? (
        <PageError onRetry={() => void refetch()} heading={t("settings-branding:branding.page.load_error")} />
      ) : (
        <BrandingForm
          initialLogo={data.logo ?? null}
          initialBrandColor={data.brandColor ?? null}
          isViewer={isViewer}
        />
      )}
    </div>
  );
}
