import { ForbiddenException, SetMetadata, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ERROR_CODE } from "@nolvi/shared";
import type { AccessService } from "./access.service";

// Test unitaire du guard (aucune requête en base) : le comportement de bout en bout est dans terms-guard.spec.ts.
// @nolvi/db lit DATABASE_URL à l'import (transitif via AccessService) : URL factice, jamais utilisée pour se connecter.
let AllowPendingTerms: typeof import("./terms.guard").AllowPendingTerms;
let TermsGuard: typeof import("./terms.guard").TermsGuard;

beforeAll(async () => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  ({ AllowPendingTerms, TermsGuard } = await import("./terms.guard"));
  Exempt = decorateExempt();
});

let Exempt: typeof PlainController;

class PlainController {
  handler(): void {
    // Corps vide voulu : seules les métadonnées comptent.
  }
}
// Décorée au chargement (le décorateur vient de l'import dynamique ci-dessus).
function decorateExempt(): typeof PlainController {
  class ExemptController {
    handler(): void {
      // Corps vide voulu : seules les métadonnées comptent.
    }
  }
  AllowPendingTerms()(ExemptController);
  return ExemptController;
}
// Même clé que @AllowAnonymous() de @thallesp/nestjs-better-auth.
@SetMetadata("PUBLIC", true)
class PublicController {
  handler(): void {
    // Corps vide voulu : seules les métadonnées comptent.
  }
}

type Controller = typeof PlainController | typeof PublicController;

function setup(pending: { document: "terms" | "privacy"; version: string }[] = []) {
  const getPendingTerms = vi.fn().mockResolvedValue(pending);
  const guard = new TermsGuard(new Reflector(), { getPendingTerms } as unknown as AccessService);
  const context = (controller: Controller, request: object): ExecutionContext =>
    ({
      getType: () => "http",
      getHandler: () => controller.prototype.handler,
      getClass: () => controller,
      switchToHttp: () => ({ getRequest: () => request }),
    }) as unknown as ExecutionContext;
  return { guard, getPendingTerms, context };
}

const SESSION = { session: { user: { id: "user-1" } }, path: "/api/contacts" };

describe("TermsGuard", () => {
  it("échoue fermé : une route non exemptée sans session lève 401 et ne lit rien en base", async () => {
    const { guard, getPendingTerms, context } = setup();

    await expect(guard.canActivate(context(PlainController, { path: "/api/contacts" }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(guard.canActivate(context(PlainController, { session: null, path: "/api/contacts" }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(getPendingTerms).not.toHaveBeenCalled();
  });

  it("laisse passer sans session une route publique ou exemptée explicitement", async () => {
    const { guard, getPendingTerms, context } = setup();

    await expect(guard.canActivate(context(PublicController, { path: "/health" }))).resolves.toBe(true);
    await expect(guard.canActivate(context(Exempt, { path: "/api/me/access" }))).resolves.toBe(true);
    expect(getPendingTerms).not.toHaveBeenCalled();
  });

  it("refuse 403 TERMS_PENDING avec des textes en attente, laisse passer sinon", async () => {
    const pending = setup([{ document: "terms", version: "2027-01-01" }]);
    const upToDate = setup([]);

    const refusal = await pending.guard.canActivate(pending.context(PlainController, SESSION)).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: ACCOUNT_ERROR_CODE.TERMS_PENDING });
    await expect(upToDate.guard.canActivate(upToDate.context(PlainController, SESSION))).resolves.toBe(true);
  });

  it("une route publique ou exemptée n'est pas bloquée même avec la session d'un compte en attente", async () => {
    const { guard, getPendingTerms, context } = setup([{ document: "terms", version: "2027-01-01" }]);

    await expect(guard.canActivate(context(PublicController, SESSION))).resolves.toBe(true);
    await expect(guard.canActivate(context(Exempt, SESSION))).resolves.toBe(true);
    expect(getPendingTerms).not.toHaveBeenCalled();
  });

  it("n'exempte par chemin que /api/auth : les autres familles ne comptent que par la métadonnée PUBLIC", async () => {
    const { guard, getPendingTerms, context } = setup([{ document: "terms", version: "2027-01-01" }]);

    for (const path of ["/api/v1/deals", "/api/public/signup-config", "/portal/me", "/api/webhooks/stripe", "/health"]) {
      await expect(guard.canActivate(context(PlainController, { ...SESSION, path })), path).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
    for (const path of ["/api/auth", "/api/auth/sign-out", "/api/auth/organization/set-active"]) {
      await expect(guard.canActivate(context(PlainController, { ...SESSION, path })), path).resolves.toBe(true);
    }
    await expect(guard.canActivate(context(PlainController, { ...SESSION, path: "/api/authors" }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(getPendingTerms).toHaveBeenCalledTimes(6);
  });
});
