import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { I18nValidationPipe, I18nValidationExceptionFilter } from "nestjs-i18n";
import bodyParser from "body-parser";
import { AppModule } from "./app.module";
import { isAuthMailerRegistered } from "@kessel/auth";
import { aiStartupWarnings, assertAuthMailerRegistered, assertStartupConfig, StartupConfigError } from "./config/startup-guard";

// rawBodyBuffer — capture le raw Buffer UNIQUEMENT sur les requêtes Stripe (stripe-signature header).
// Stocké dans req.rawBody (Buffer) pour stripe.webhooks.constructEvent dans StripeWebhookController.
// Pattern : RESEARCH Pattern 3 / Pitfall 1 — bodyParser.json({ verify }) réinstallé après
// NestFactory.create({ bodyParser: false }), compatible avec Better Auth.
// T-3-card : rawBody (contient le payload webhook) jamais loggé.
function rawBodyBuffer(
  req: { headers: Record<string, string | string[] | undefined>; rawBody?: Buffer },
  _res: unknown,
  buffer: Buffer,
): void {
  if (req.headers["stripe-signature"]) {
    req.rawBody = buffer;
  }
}

// Bootstrap NestJS — Better Auth EXIGE bodyParser:false (Pitfall 2 / T-1-09) :
// Better Auth consomme le raw body des routes auth ; un body-parser global le casserait.
// Le module @thallesp/nestjs-better-auth réinstalle ses propres parsers sur les routes non-auth.
export async function bootstrap() {
  // D-03 : le mode ouvert sans SMTP ne démarre pas. Avant NestFactory.create, donc avant toute connexion.
  assertStartupConfig(process.env);
  for (const warning of aiStartupWarnings(process.env)) new Logger("Bootstrap").warn(warning);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });

  // trust proxy — l'API tourne derrière Caddy (reverse-proxy). Sans ceci, req.ip = IP de Caddy
  // (jamais celle du client) et X-Forwarded-For est ignoré : audit RGPD et IP de signature PAdES
  // seraient faux. "1" = faire confiance au premier proxy (Caddy) uniquement.
  app.set("trust proxy", 1);

  // Réinstaller bodyParser.json avec verify callback (RESEARCH Pattern 3) :
  //   - capture req.rawBody = Buffer si stripe-signature header présent (webhook route)
  //   - parse req.body en JSON pour toutes les routes (remplace le bodyParser désactivé)
  // ORDRE : après NestFactory.create, avant listen.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use(bodyParser.json({ verify: rawBodyBuffer as any }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use(bodyParser.urlencoded({ verify: rawBodyBuffer as any, extended: true }));

  // ValidationPipe GLOBAL (Pitfall 3) — sans lui, les décorateurs class-validator des DTO sont
  // décoratifs et ne valident RIEN (un amount: -5 passerait). Requis pour CRM-01/02 (V5 Input Validation).
  //   whitelist: true   -> strip les propriétés non décorées (anti-overposting).
  //   transform: true    -> instancie le DTO (plainToInstance via class-transformer) + coerce les types
  //                         (ex: query string -> enum), nécessaire pour que @IsEnum/@IsNumber s'appliquent.
  app.useGlobalPipes(new I18nValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new I18nValidationExceptionFilter({ detailedErrors: false }));

  // Après tous les app.use (init() enregistre les routes, un middleware ajouté ensuite serait contourné) et
  // avant listen : le pont mailer s'enregistre dans onModuleInit, donc init() d'abord.
  await app.init();
  assertAuthMailerRegistered(process.env, isAuthMailerRegistered());

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  return app;
}

// Démarrage seulement si exécuté directement (pas à l'import en test).
if (process.argv[1] && process.argv[1].includes("main")) {
  bootstrap()
    .then((app) => {
      const url = app.getHttpServer().address();
      console.log(`Kessel API listening on`, url);
    })
    .catch((err: unknown) => {
      // Refus de configuration : message seul, sans trace. Autre erreur : trace complète. Code non nul dans les deux cas.
      console.error(err instanceof StartupConfigError ? err.message : err);
      process.exit(1);
    });
}
