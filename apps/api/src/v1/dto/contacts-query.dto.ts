import { IsOptional, IsString, MaxLength } from "class-validator";
import { PaginationDto } from "./pagination.dto";

// ContactsQueryV1Dto (INT-01) — ?q=&page=&limit= pour GET /api/v1/contacts.
// q est limité à 200 caractères (coût d'un ILIKE sur une requête hostile) : au-delà, le ValidationPipe global répond 400.
// Il est rogné par CrmService.searchContacts.
export class ContactsQueryV1Dto extends PaginationDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}
