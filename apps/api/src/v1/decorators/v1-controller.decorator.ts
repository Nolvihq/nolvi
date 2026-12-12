import { Controller, UseFilters, UseGuards, applyDecorators } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { ApiKeyGuard } from "../guards/api-key.guard";
import { ApiKeyThrottlerGuard } from "../guards/api-key-throttler.guard";
import { V1ExceptionFilter } from "../v1-exception.filter";

// @V1Controller("deals") — contrôleur /api/v1/<segment> authentifié par clé API : @AllowAnonymous (la clé API n'est
// pas une session Better Auth), ApiKeyGuard EN PREMIER (il injecte apiOrgId), puis le throttler par clé.
export const V1Controller = (segment: string) =>
  applyDecorators(
    Controller(`api/v1/${segment}`),
    AllowAnonymous(),
    UseFilters(V1ExceptionFilter),
    UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard),
    Throttle({ default: { ttl: 60_000, limit: Number(process.env.API_RATE_LIMIT_PER_MIN ?? 100) } }),
  );
