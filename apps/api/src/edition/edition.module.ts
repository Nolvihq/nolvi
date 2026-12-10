import { Logger, Module, type DynamicModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PRODUCTION_PUBLIC_KEYS, type EditionLogLevel } from "@nolvi/edition";
import { resolveEeModule } from "./edition-resolver";

// Module d'édition (D5, D7) : porte d'entrée unique du module entreprise. Sans clé valide il reste vide :
// aucun contrôleur, aucun fournisseur, aucun appel réseau, donc aucune route ajoutée à l'édition libre.

/**
 * Lecteur par défaut de la clé. `ConfigModule.envVariablesLoaded` ne se résout qu'après `ConfigModule.forRoot` :
 * seul AppModule utilise ce lecteur, les specs injectent le leur, sinon elles restent suspendues.
 */
export async function readLicenseKeyFromEnv(): Promise<string | undefined> {
  await ConfigModule.envVariablesLoaded;
  return process.env.NOLVI_LICENSE_KEY;
}

@Module({})
export class EditionModule {
  static async registerAsync(
    readLicenseKey: () => Promise<string | undefined> = readLicenseKeyFromEnv,
  ): Promise<DynamicModule> {
    const logger = new Logger("Edition");
    const eeModule = await resolveEeModule({
      licenseKey: await readLicenseKey(),
      publicKeys: PRODUCTION_PUBLIC_KEYS,
      now: new Date(),
      log: (level: EditionLogLevel, message: string) => (level === "warn" ? logger.warn(message) : logger.log(message)),
    });
    return eeModule ? { module: EditionModule, imports: [eeModule] } : { module: EditionModule };
  }
}
