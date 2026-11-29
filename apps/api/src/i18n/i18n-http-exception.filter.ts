import { ArgumentsHost, Catch, HttpException, Inject } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { I18nContext, I18nService, I18nValidationException, I18nValidationExceptionFilter } from "nestjs-i18n";
import { STATUS_CODES } from "node:http";
import { localeFromRequest, toApiLocale, type ApiLocale } from "./locale";
import { translateExceptionBody, type I18nErrorBody } from "./translate-exception";

// Filtre global (APP_FILTER, I18N-01) : une exception dont le corps porte `i18nKey` répond dans la langue de la
// requête. Les erreurs de validation gardent leur format (filtre nestjs-i18n) ; tout autre corps passe par le filtre
// par défaut de Nest, donc reste identique.

function hasI18nKey(response: unknown): response is I18nErrorBody {
  return typeof response === "object" && response !== null && typeof (response as { i18nKey?: unknown }).i18nKey === "string";
}

@Catch(HttpException)
export class I18nHttpExceptionFilter extends BaseExceptionFilter {
  private readonly validationFilter = new I18nValidationExceptionFilter({ detailedErrors: false });

  // @Inject explicite : le token DI ne dépend pas de design:paramtypes (build esbuild + SWC).
  constructor(@Inject(I18nService) private readonly i18n: I18nService) {
    super();
  }

  override catch(exception: HttpException, host: ArgumentsHost): void {
    if (exception instanceof I18nValidationException) {
      this.validationFilter.catch(exception, host);
      return;
    }
    const response = exception.getResponse();
    if (!hasI18nKey(response) || host.getType() !== "http") {
      super.catch(exception, host);
      return;
    }
    // Adaptateur HTTP absent : jamais de requête laissée sans réponse, le filtre par défaut répond (ou échoue bruyamment).
    const adapter = this.httpAdapterHost?.httpAdapter;
    if (!adapter) {
      super.catch(exception, host);
      return;
    }
    const status = exception.getStatus();
    const body = {
      statusCode: status,
      error: STATUS_CODES[status] ?? "Error",
      ...translateExceptionBody(this.i18n, response, this.languageOf(host)),
    };
    adapter.reply(host.switchToHttp().getResponse(), body, status);
  }

  private languageOf(host: ArgumentsHost): ApiLocale {
    const resolved = I18nContext.current(host)?.lang;
    return resolved ? toApiLocale(resolved) : localeFromRequest(host.switchToHttp().getRequest());
  }
}
