import { DEFAULT_BRAND_COLOR, isValidBrandColor } from "@kessel/shared";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

// Champs logo (URL, aperçu) et couleur principale partagés entre /settings/branding et l'assistant
// d'onboarding (UI-SPEC U-06). Contrôlés : la validation de couleur (isValidBrandColor, le serveur
// reste l'autorité) et l'enregistrement restent chez le parent.

export type BrandingFieldName = "logo" | "brandColor";

interface BrandingFieldsProps {
  logo: string;
  brandColor: string;
  onChange: (field: BrandingFieldName, value: string) => void;
  errors: { brandColor?: string | null };
  disabled?: boolean;
}

// Aperçu limité aux URL https : l'API refuse le reste, et javascript:/data: ne doivent jamais atteindre <img src>.
const HTTPS_URL = /^https:\/\/\S+$/i;

export function BrandingFields({ logo, brandColor, onChange, errors, disabled }: BrandingFieldsProps) {
  const colorError = errors.brandColor;
  return (
    <>
      {/* Champ Logo */}
      <div className="flex flex-col gap-2">
        <Label htmlFor="branding-logo">Logo de l&apos;organisation</Label>
        <Input
          id="branding-logo"
          type="url"
          value={logo}
          onChange={(e) => onChange("logo", e.target.value)}
          placeholder="https://…"
          disabled={disabled}
          aria-describedby="branding-logo-helper"
        />
        <p id="branding-logo-helper" className="text-xs text-slate-500">
          URL de l&apos;image affichée dans l&apos;en-tête du portail client.
        </p>
        {/* Preview logo si URL non vide */}
        {HTTPS_URL.test(logo) && (
          <img
            src={logo}
            alt="Aperçu du logo"
            className="h-8 object-contain max-w-[160px] rounded border border-slate-200"
          />
        )}
      </div>

      {/* Champ Couleur principale */}
      <div className="flex flex-col gap-2">
        <Label htmlFor="branding-color-text">Couleur principale</Label>
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={isValidBrandColor(brandColor) ? brandColor : DEFAULT_BRAND_COLOR}
            onChange={(e) => onChange("brandColor", e.target.value)}
            className="h-10 w-10 rounded border border-slate-200 cursor-pointer p-1"
            aria-label="Sélecteur de couleur"
            disabled={disabled}
          />
          <Input
            id="branding-color-text"
            type="text"
            value={brandColor}
            onChange={(e) => onChange("brandColor", e.target.value)}
            placeholder="#4F46E5"
            className="font-mono max-w-[120px]"
            aria-label="Couleur en hexadécimal"
            disabled={disabled}
            aria-describedby={colorError ? "branding-color-error" : "branding-color-helper"}
          />
        </div>
        <p id="branding-color-helper" className="text-xs text-slate-500">
          Utilisée pour l&apos;en-tête et les accents du portail client.
        </p>
        {colorError && (
          <p id="branding-color-error" role="alert" className="text-xs text-red-600">
            {colorError}
          </p>
        )}
      </div>
    </>
  );
}
