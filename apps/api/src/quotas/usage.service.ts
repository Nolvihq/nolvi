import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import { I18nContext } from "nestjs-i18n";
import { basePrisma, forOrg } from "@kessel/db";
import {
  ACCOUNT_ERROR_CODE,
  ORG_TIMEZONE,
  quotaPeriod,
  quotaResetAt,
  type QuotaExceededBody,
  type UsageKind,
  type UsageSummaryDto,
} from "@kessel/shared";
import { InstanceConfigService } from "../instance/instance-config.service";
import { toApiLocale } from "../i18n/locale";

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const USAGE_KINDS: readonly UsageKind[] = ["AI", "PDF"];

/** HTTP 429 : limite mensuelle atteinte. Le web lit `code`, jamais le statut seul. */
export class QuotaExceededException extends HttpException {
  constructor(body: QuotaExceededBody & { i18nKey?: string; i18nArgs?: Record<string, unknown> }) {
    super(body, HttpStatus.TOO_MANY_REQUESTS);
  }
}

// Date de remise à zéro dans la langue de la requête (I18N-01) : jour et mois en toutes lettres, fuseau de l'organisation.
function formatResetDate(resetAt: string): string {
  const lang = toApiLocale(I18nContext.current()?.lang);
  const tag = lang === "en" ? "en-GB" : "fr-FR";
  return new Date(resetAt).toLocaleDateString(tag, { timeZone: ORG_TIMEZONE, day: "numeric", month: "long" });
}

// Quotas mensuels IA et PDF de proposition (ONB-03, D-08, D-09, D-11). Compteur par (org, nature, mois de
// Paris). Ce service n'est appelé que par les contrôleurs authentifiés des deux points d'usage : jamais
// par les packages de proposition ou de facturation (D-09, la facturation n'est jamais bloquée).
@Injectable()
export class UsageService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(InstanceConfigService) private readonly instance: InstanceConfigService) {}

  private limitFor(kind: UsageKind): number | null {
    const { quotas } = this.instance.get();
    return kind === "AI" ? quotas.ai : quotas.pdf;
  }

  // Ce contrôle de période et de nature remplace les CHECK absents de la table (revue 04-01).
  private assertInputs(kind: UsageKind, period: string): void {
    if (!USAGE_KINDS.includes(kind)) throw new Error(`Nature de quota invalide : ${String(kind)}.`);
    if (!PERIOD_PATTERN.test(period)) throw new Error(`Période de quota invalide : ${period}.`);
  }

  private exceeded(kind: UsageKind, limit: number, period: string): QuotaExceededException {
    const resetAt = quotaResetAt(period);
    const resetDate = formatResetDate(resetAt);
    return new QuotaExceededException({
      code: ACCOUNT_ERROR_CODE.QUOTA_EXCEEDED,
      message: `Quota du mois atteint (${limit}/${limit}), remis à zéro le ${resetDate}.`,
      i18nKey: "api.quotas.exceeded",
      i18nArgs: { limit, resetDate },
      kind,
      used: limit,
      limit,
      resetAt,
    });
  }

  // Réserve une unité. Upsert conditionnel unique : INSERT ... ON CONFLICT verrouille la ligne, donc N appels
  // concurrents se sérialisent et le N+1-ème échoue au WHERE (T-04-30). orgId, nature et période sont
  // explicites : forOrg ne scope pas le SQL brut (T-04-32). Renvoie la période réservée : release doit la
  // recevoir, sinon un changement de mois entre les deux rendrait l'unité sur le mauvais compteur.
  async reserve(orgId: string, kind: UsageKind, now: Date = new Date()): Promise<string> {
    const period = quotaPeriod(now);
    this.assertInputs(kind, period);
    const limit = this.limitFor(kind);
    if (limit === 0) throw this.exceeded(kind, 0, period);

    const id = randomUUID();
    if (limit === null) {
      await basePrisma.$queryRaw`
        INSERT INTO "UsageCounter" (id, "orgId", kind, period, count)
        VALUES (${id}, ${orgId}, ${kind}::"UsageKind", ${period}, 1)
        ON CONFLICT ("orgId", kind, period) DO UPDATE SET count = "UsageCounter".count + 1
        RETURNING count`;
      return period;
    }
    const rows = await basePrisma.$queryRaw<{ count: number }[]>`
      INSERT INTO "UsageCounter" (id, "orgId", kind, period, count)
      VALUES (${id}, ${orgId}, ${kind}::"UsageKind", ${period}, 1)
      ON CONFLICT ("orgId", kind, period) DO UPDATE SET count = "UsageCounter".count + 1
      WHERE "UsageCounter".count < ${limit}
      RETURNING count`;
    if (rows.length === 0) throw this.exceeded(kind, limit, period);
    return period;
  }

  // Rend une unité (appel ou rendu en échec) de la période réservée, jamais sous zéro.
  async release(orgId: string, kind: UsageKind, period: string): Promise<void> {
    this.assertInputs(kind, period);
    await basePrisma.$executeRaw`
      UPDATE "UsageCounter" SET count = GREATEST(count - 1, 0)
      WHERE "orgId" = ${orgId} AND kind = ${kind}::"UsageKind" AND period = ${period}`;
  }

  async summary(orgId: string, now: Date = new Date()): Promise<UsageSummaryDto> {
    const period = quotaPeriod(now);
    const rows = (await forOrg(orgId).usageCounter.findMany({ where: { period } })) as {
      kind: UsageKind;
      count: number;
    }[];
    const used = (kind: UsageKind): number => rows.find((r) => r.kind === kind)?.count ?? 0;
    return {
      period,
      resetAt: quotaResetAt(period),
      ai: { used: used("AI"), limit: this.limitFor("AI") },
      pdf: { used: used("PDF"), limit: this.limitFor("PDF") },
    };
  }
}
