import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PaymentService, StripeLike } from "@nolvi/payments";
import type { CollectionNoticeService } from "../einvoicing/collection-notice.service";
import type { RefundRowsWriter } from "../refunds/refund-rows.writer";

// PROD-02 : avertissement de repli émis une seule fois à la construction du service (un par boot).
// Fichier séparé de invoice-pay-link.spec.ts : l'import de @nolvi/db exige DATABASE_URL et le module serait
// mis en cache avec une URL factice, ce qui casserait bootTestApp dans le même fichier.

const SECRET_A = "test-payment-link-secret-min-32-chars-ok";
const SECRET_B = "rotated-payment-link-secret-32-chars-minimum";

describe("avertissement de repli PAYMENT_LINK_SECRET", () => {
  const fakePayments = {} as unknown as PaymentService;
  const fakeStripe = {} as unknown as StripeLike;
  const fakeCollection = {} as unknown as CollectionNoticeService;
  const fakeRefundRows = {} as unknown as RefundRowsWriter;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function loadService() {
    vi.stubEnv("DATABASE_URL", "postgresql://unused:unused@localhost:5432/unused");
    // Le plugin OAuth de @nolvi/auth construit une URL depuis BETTER_AUTH_URL à l'initialisation.
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    return (await import("./invoice-pay.service")).InvoicePayService;
  }

  it("émet un seul avertissement quand PAYMENT_LINK_SECRET est vide", async () => {
    const InvoicePayService = await loadService();
    vi.stubEnv("BETTER_AUTH_SECRET", SECRET_A);
    vi.stubEnv("PAYMENT_LINK_SECRET", "");
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    new InvoicePayService(fakePayments, fakeStripe, fakeCollection, fakeRefundRows);
    const matching = warn.mock.calls.filter((call) => String(call[0]).includes("PAYMENT_LINK_SECRET absent"));
    expect(matching).toHaveLength(1);
  });

  it("n'émet aucun avertissement quand le secret est défini", async () => {
    const InvoicePayService = await loadService();
    vi.stubEnv("BETTER_AUTH_SECRET", SECRET_A);
    vi.stubEnv("PAYMENT_LINK_SECRET", SECRET_B);
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    new InvoicePayService(fakePayments, fakeStripe, fakeCollection, fakeRefundRows);
    expect(warn).not.toHaveBeenCalled();
  });
});
