import * as React from "react";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import { cn } from "@/shared/lib/utils";

// Switch — port Radix UI (couche `shared/ui`), miroir du pattern checkbox.tsx.
// Utilisé pour le toggle "endpoint actif/inactif" dans la page settings webhooks (Phase 5).
// API alignée sur shadcn/ui Switch pour un futur swap sans changer les appelants.
//
// Track : h-6 w-11 rounded-full bg-slate-200 data-[state=checked]:bg-slate-900 (24 px de haut : cible
// tactile minimale WCAG 2.5.8)
// Thumb : h-5 w-5 rounded-full bg-white, translate via Radix data-state

interface SwitchProps
  extends React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root> {
  className?: string;
}

export const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitive.Root>,
  SwitchProps
>(function Switch({ className, ...props }, ref) {
  return (
    <SwitchPrimitive.Root
      ref={ref}
      className={cn(
        "peer inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent",
        "transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        "disabled:cursor-not-allowed disabled:opacity-50",
        "bg-slate-200 data-[state=checked]:bg-slate-900",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block h-5 w-5 rounded-full bg-white shadow-lg ring-0",
          "transition-transform data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0",
        )}
      />
    </SwitchPrimitive.Root>
  );
});
