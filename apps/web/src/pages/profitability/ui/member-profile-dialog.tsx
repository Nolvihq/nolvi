import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { zodResolver } from "@hookform/resolvers/zod";
import type { MemberOccupancyDto } from "@kessel/shared";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { cn } from "@/shared/lib/utils";
import { useUpdateMemberProfile } from "@/entities/profitability/api";
import {
  memberProfileFormSchema,
  type MemberProfileFormInput,
  type MemberProfileFormValues,
} from "@/entities/profitability/model";

// Dialog « Profil de {nom} » (PROFIT-03, D-11..D-14, 04-UI-SPEC Surface 4). Capacité hebdomadaire +
// coût horaire interne (vide = pas de coût). Le schéma zod reflète les bornes serveur (T-04-36) ;
// le serveur reste l'autorité. Le coût n'apparaît que dans le champ : jamais en title/aria-label.

const DEFAULT_CAPACITY_HOURS = "35";

interface MemberProfileDialogProps {
  member: MemberOccupancyDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function initialValues(member: MemberOccupancyDto): MemberProfileFormInput {
  return {
    weeklyCapacityHours: member.weeklyCapacityHours || DEFAULT_CAPACITY_HOURS,
    costRate: member.costRate ?? "",
  };
}

export function MemberProfileDialog({ member, open, onOpenChange }: MemberProfileDialogProps) {
  const { t } = useTranslation();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<MemberProfileFormInput, unknown, MemberProfileFormValues>({
    resolver: zodResolver(memberProfileFormSchema),
    mode: "onBlur",
    defaultValues: initialValues(member),
  });

  useEffect(() => {
    if (open) reset(initialValues(member));
  }, [open, member, reset]);

  const close = () => onOpenChange(false);
  const updateProfile = useUpdateMemberProfile(member.userId, close);

  const onSubmit = (values: MemberProfileFormValues) => {
    updateProfile.mutate({ weeklyCapacityHours: values.weeklyCapacityHours, costRate: values.costRate });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("profitability:member.title", { name: member.name })}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col">
            <Label htmlFor="member-capacity" className="mb-1.5">
              {t("profitability:member.capacity_label")}
            </Label>
            <Input
              id="member-capacity"
              type="number"
              inputMode="decimal"
              step="0.5"
              min="0.5"
              max="80"
              {...register("weeklyCapacityHours")}
              className={cn(errors.weeklyCapacityHours && "border-red-400")}
              autoFocus
            />
            {errors.weeklyCapacityHours && (
              <p className="mt-1 text-xs text-red-600">{errors.weeklyCapacityHours.message}</p>
            )}
          </div>

          <div className="flex flex-col">
            <Label htmlFor="member-cost" className="mb-1.5">
              {t("profitability:member.cost_label")}
            </Label>
            <Input
              id="member-cost"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              {...register("costRate")}
              className={cn(errors.costRate && "border-red-400")}
            />
            {errors.costRate && <p className="mt-1 text-xs text-red-600">{errors.costRate.message}</p>}
            <p className="mt-1 text-xs text-slate-500">
              {t("profitability:member.cost_hint")}
            </p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={updateProfile.isPending}>
              {t("profitability:member.close")}
            </Button>
            <Button type="submit" disabled={updateProfile.isPending}>
              {updateProfile.isPending ? t("profitability:member.saving") : t("profitability:member.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
