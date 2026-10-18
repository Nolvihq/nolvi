import { Matches } from "class-validator";

// DTO PATCH /api/projects/:id/hourly-rate — taux horaire du projet (D-01, D-02, T-07-09).
// String Decimal au boundary : jamais de number JSON (flottants). 0 est autorisé = « taux non défini ».
// Pas de négatif, 7 chiffres entiers max, 2 décimales max. La virgule est normalisée côté web.
export class UpdateProjectHourlyRateDto {
  @Matches(/^\d{1,7}(\.\d{1,2})?$/)
  hourlyRate!: string;
}
