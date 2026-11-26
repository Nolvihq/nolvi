import { DynamicModule, Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { AcceptLanguageResolver, CookieResolver, I18nModule } from "nestjs-i18n";
import { join } from "node:path";
import { I18nHttpExceptionFilter } from "./i18n-http-exception.filter";

// Infra i18n back : catalogues FR/EN par zone (common, onboarding, api, domain, mcp, exports). Fallback "fr" : une
// clé absente retourne la clé inchangée (comportement i18n par défaut). Résolution de la langue : cookie
// (kessel_lang web, portal_lang portail), puis header Accept-Language, puis fr. watch:false (pas de hot reload serveur).
// Path résolu depuis __dirname : en build, copy-i18n.mjs copie les dossiers `fr/` et `en/` à côté du bundle.
// Le filtre des exceptions à clé est enregistré ici (APP_FILTER) : app.module.ts et test-app.ts en héritent.

@Module({})
class I18nApiModule {}

export const i18nModuleConfig: DynamicModule = {
  module: I18nApiModule,
  imports: [
    I18nModule.forRoot({
      fallbackLanguage: "fr",
      loaderOptions: { path: join(__dirname, "/"), watch: false },
      resolvers: [new CookieResolver(["kessel_lang", "portal_lang"]), AcceptLanguageResolver],
    }),
  ],
  providers: [{ provide: APP_FILTER, useClass: I18nHttpExceptionFilter }],
};
