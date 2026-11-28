import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Inject } from "@nestjs/common";
import { I18nService } from "nestjs-i18n";
import { requestedLocale } from "../i18n/locale";
import { translateExceptionBody, type I18nErrorBody } from "../i18n/translate-exception";
import type { RequestWithApiOrg } from "./guards/api-key.guard";

// V1ExceptionFilter (API-02) — transforme les HttpException de la zone /api/v1/* en enveloppe
// { success:false, error:{ code, message } } (05-CONTEXT.md format erreur uniforme).
// Filtre unique de la zone v1 (l'ancien ApiExceptionFilter dupliqué a été supprimé).
//
// Codes HTTP → codes d'erreur sémantiques (lowercase, T-5-v1-enum) :
//   401 → "unauthorized"   (message toujours "Unauthorized" — anti-énumération)
//   403 → "forbidden"
//   404 → "not_found"
//   429 → "rate_limited"
//   400 → "bad_request"
//   422 → "validation_error"
//   *   → "error"
//
// Langue du message (06 IN-03, D-23) : une exception à clé (`i18nKey`) est traduite dans la langue demandée par la
// requête (cookie ou Accept-Language pris en charge), sinon dans celle de l'organisation de la clé (`apiOrgLocale`,
// posée par ApiKeyGuard), sinon en français. `error.code` ne change jamais : c'est lui que les partenaires testent.

@Catch(HttpException)
export class V1ExceptionFilter implements ExceptionFilter {
  // @Inject explicite : le token DI ne dépend pas de design:paramtypes (build esbuild + SWC).
  constructor(@Inject(I18nService) private readonly i18n: I18nService) {}

  catch(exception: HttpException, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<{ status(code: number): { json(body: unknown): void } }>();
    const request = ctx.getRequest<RequestWithApiOrg>();
    const status = exception.getStatus();

    const codeMap: Record<number, string> = {
      [HttpStatus.UNAUTHORIZED]: "unauthorized",
      [HttpStatus.FORBIDDEN]: "forbidden",
      [HttpStatus.NOT_FOUND]: "not_found",
      [HttpStatus.TOO_MANY_REQUESTS]: "rate_limited",
      [HttpStatus.BAD_REQUEST]: "bad_request",
      [HttpStatus.UNPROCESSABLE_ENTITY]: "validation_error",
    };

    const code = codeMap[status] ?? "error";
    // T-5-v1-enum : 401 retourne toujours "Unauthorized" — aucune distinction de la cause.
    const message =
      status === HttpStatus.UNAUTHORIZED ? "Unauthorized" : this.messageOf(exception, request);

    response.status(status).json({
      success: false,
      error: { code, message },
    });
  }

  private messageOf(exception: HttpException, request: RequestWithApiOrg): string {
    const body = exception.getResponse();
    if (typeof body !== "object" || body === null || typeof (body as { i18nKey?: unknown }).i18nKey !== "string") {
      return exception.message;
    }
    const locale = requestedLocale(request) ?? request.apiOrgLocale ?? "fr";
    const { message } = translateExceptionBody(this.i18n, body as I18nErrorBody, locale);
    return typeof message === "string" ? message : exception.message;
  }
}
