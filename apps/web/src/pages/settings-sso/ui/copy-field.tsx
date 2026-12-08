import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { toast } from "@/shared/ui/sonner";

// Champ en lecture seule avec bouton de copie, pour les enregistrements TXT de la preuve DNS (D9). Même comportement
// que RedirectUriField (presse-papiers, toast, icône cochée 2 s, sélection en repli) ; les textes viennent de
// l'appelant, résolus au rendu. RedirectUriField reste tel quel : les fusionner est un suivi à part.

const COPIED_FEEDBACK_MS = 2000;

export interface CopyFieldProps {
  id: string;
  label: string;
  value: string;
  /** aria-label du bouton : nomme ce qui est copié (plusieurs champs voisins). */
  copyLabel: string;
  copiedMessage: string;
  copyFailedMessage: string;
  help?: string;
}

export function CopyField({ id, label, value, copyLabel, copiedMessage, copyFailedMessage, help }: CopyFieldProps) {
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const helpId = `${id}-help`;

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(copiedMessage);
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      // Presse-papiers refusé : le texte est sélectionné pour une copie à la main.
      inputRef.current?.select();
      toast.error(copyFailedMessage);
    }
  }

  const CopyIcon = copied ? Check : Copy;

  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          ref={inputRef}
          id={id}
          readOnly
          value={value}
          aria-describedby={help ? helpId : undefined}
          className="min-w-0 overflow-x-auto font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          type="button"
          variant="outline"
          className="w-10 shrink-0 px-0"
          aria-label={copyLabel}
          onClick={() => void handleCopy()}
        >
          <CopyIcon className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      {help && (
        <p id={helpId} className="text-xs text-slate-500">
          {help}
        </p>
      )}
    </div>
  );
}
