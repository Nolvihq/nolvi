import { Injectable } from "@nestjs/common";
import { basePrisma } from "@kessel/db";
import { resolveInstanceConfig, type InstanceConfig, type PublicSignupConfigDto } from "@kessel/shared";

// Configuration d'instance de la phase 4 : une seule définition de « configuré » (RESEARCH Pitfall 8),
// relue sur process.env à chaque appel (les specs changent une valeur entre deux requêtes ; en production
// l'env ne bouge pas, le coût est négligeable).
@Injectable()
export class InstanceConfigService {
  get(): InstanceConfig {
    return resolveInstanceConfig(process.env);
  }

  // Table `user` de Better Auth : hors schéma Prisma, donc SQL brut paramétré par construction.
  async countUsers(): Promise<number> {
    const rows = await basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user"`;
    return rows[0]?.n ?? 0;
  }

  // Charge publique : uniquement les clés de PublicSignupConfigDto. Jamais le code d'installation, ni un
  // chemin de fichier légal, ni un secret (T-04-07).
  async publicSignupConfig(): Promise<PublicSignupConfigDto> {
    const config = this.get();
    const users = await this.countUsers();
    const isOpen = config.signupMode === "open";
    return {
      mode: config.signupMode,
      signupOpen: isOpen || users === 0,
      firstAccount: !isOpen && users === 0,
      captchaEnabled: config.captchaEnabled,
      smtpConfigured: config.smtpConfigured,
      termsVersion: config.legalVersions.terms,
      privacyVersion: config.legalVersions.privacy,
      ai: config.ai.provider !== null ? { provider: config.ai.provider, region: config.ai.region } : null,
    };
  }
}
