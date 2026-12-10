import { IsEnum, IsNotEmpty, IsNumber, IsString, MaxLength, Max, Min, ValidateIf } from "class-validator";
import { DealStatus } from "@nolvi/shared";

// PATCH partiel de /api/v1/deals/:id (INT-01) : title, status et amount, tous facultatifs.
//
// Pas de @IsOptional() sur title et status : il laisse passer null, que Prisma rejette ensuite en 500.
// @ValidateIf ne valide que si la valeur est fournie (non undefined) : null est alors refusé en 400.
// amount accepte null (efface le montant) : on ne le valide que s'il est ni undefined ni null.
// Ni contactId, ni reason, ni position, ni orgId : le ValidationPipe global (whitelist) les retire.
export class PatchDealV1Dto {
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(DealStatus)
  status?: DealStatus;

  // Colonne Decimal(12, 2) : 2 décimales et 9 999 999 999,99 au plus.
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999.99)
  amount?: number | null;
}
