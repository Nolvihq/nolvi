import { IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { PaginationDto } from "./pagination.dto";

// ContactsQueryV1Dto (INT-01) — ?q=&page=&limit= pour GET /api/v1/contacts.
// q est limité à 200 caractères (coût d'un ILIKE sur une requête hostile) : au-delà, le ValidationPipe global répond 400.
// Il est rogné par CrmService.searchContacts. Un octet NUL est refusé en 400 : Postgres le rejette dans un paramètre texte,
// ce qui ferait un 500.
export class ContactsQueryV1Dto extends PaginationDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  // eslint-disable-next-line no-control-regex -- le but est justement de refuser l'octet NUL
  @Matches(/^[^\u0000]*$/, { message: "q must not contain a NUL character" })
  q?: string;
}
