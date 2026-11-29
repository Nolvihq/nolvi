import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/shared/lib/utils";
import { i18n } from "@/shared/i18n";

// Dialog — port shadcn manuel (wrap @radix-ui/react-dialog). Modale 02-UI-SPEC :
// overlay bg-slate-900/40, content max-w-md p-6, close sur Esc / overlay / bouton X.
// Radix gère focus-trap + a11y ; on ne re-câble que le style.
// Hauteur plafonnée au viewport (dvh : suit la barre d'adresse mobile) avec défilement interne : en paysage
// mobile (375 px de haut) le titre, la croix et les boutons restent atteignables au lieu de sortir de l'écran.
// Seul le div interne défile ; la croix est son sœur absolu, hors de la zone qui défile, donc elle reste en haut à
// droite pendant que le corps défile (04 IN-01).
// `className` de DialogContent style le cadre externe (largeur, bordure) ; le rembourrage p-6 du corps est fixe. Le titre
// réserve pr-8 à droite pour qu'un titre long ne passe pas sous la croix (07.1 IN-01).

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;

export const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(function DialogContent({ className, children, ...props }, ref) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        className="fixed inset-0 z-50 bg-slate-900/40 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0"
      />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          "fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2",
          "flex max-h-[calc(100dvh-2rem)] flex-col rounded-lg border border-slate-200 bg-white shadow-lg focus:outline-none",
          className,
        )}
        {...props}
      >
        <div className="min-h-0 overflow-y-auto p-6">{children}</div>
        <DialogPrimitive.Close
          className="absolute right-3 top-3 rounded-md p-1 text-slate-400 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={i18n.t("common:actions.close")}
        >
          <X className="h-4 w-4" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
});

export function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mb-4 flex flex-col gap-1", className)} {...props} />;
}

export const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(function DialogTitle({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Title
      ref={ref}
      className={cn("pr-8 text-xl font-semibold tracking-tight text-slate-900", className)}
      {...props}
    />
  );
});

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("mt-6 flex justify-end gap-2", className)} {...props} />
  );
}
