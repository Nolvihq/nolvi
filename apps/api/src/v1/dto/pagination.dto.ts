import { IsInt, IsOptional, Max, Min } from "class-validator";
import { Type } from "class-transformer";

// PaginationDto (API-02) — query params ?page=&limit= pour les listes /api/v1/*.
//
// Contraintes :
//   - page >= 1 (défaut 1) et <= 100000 (@Max : sans borne, page=1e30 donne un `skip` hors plage pour Prisma, donc un 500)
//   - limit >= 1 (défaut 20)
//   - limit <= 100 (@Max(100)) — limit=500 → 400 rejeté par le ValidationPipe global.
//
// T-5-v1-input : class-validator rejette les valeurs hors bornes → 400 (pas de clamp silencieux).
export class PaginationDto {
  // eslint-disable-next-line @typescript-eslint/no-inferrable-types -- sans annotation, emitDecoratorMetadata émet Object
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page: number = 1;

  // eslint-disable-next-line @typescript-eslint/no-inferrable-types -- sans annotation, emitDecoratorMetadata émet Object
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}
