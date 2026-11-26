import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FAKE_LOST_RESPONSE,
  FakePaAdapter,
  type PaFetchResult,
} from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e du fichier figé et du renvoi par l'owner (EINV-05, D-10, D-11, A-21) : Postgres réel, faux adaptateur du harnais.
// Le cron est arrêté dans les apps de test : les specs appellent le service d'envoi directement.

const KEYRING = `k1:${"ab".repeat(32)}`;
const CREATE_ORG = "/api/auth/organization/create";
const CONNECTION = "/api/einvoicing/connection";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];
const ORIGINAL_BYTES = Buffer.from("%PDF-1.7 factur-x fige au premier envoi");
const REGENERATED_BYTES = Buffer.from("%PDF-1.7 factur-x regenere apres coup, octets differents");
const MINUTE_MS = 60_000;

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

// Faux dont la recherche par external_id peut répondre « incomplet » (le faux du harnais ne le sait pas).
class ScriptedPa extends FakePaAdapter {
  lookupOverride: PaFetchResult<{ paInvoiceId: string } | null> | null = null;

  override async findSubmitted(
    creds: Parameters<FakePaAdapter["findSubmitted"]>[0],
    query: Parameters<FakePaAdapter["findSubmitted"]>[1],
  ): Promise<PaFetchResult<{ paInvoiceId: string } | null>> {
    if (this.lookupOverride) {
      this.calls.findSubmitted.push(query.externalId);
      return this.lookupOverride;
    }
    return super.findSubmitted(creds, query);
  }
}

interface TestOrg {
  orgId: string;
  cookie: string;
  userId: string;
}

interface Queued {
  invoiceId: string;
  transmissionId: string;
}

type DispatchModule = typeof import("./transmission-dispatch.service");
type StorageModule = typeof import("@kessel/proposals");
type InvoicingModule = typeof import("@kessel/invoicing");

describe("fichier figé et renvoi par l'owner (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let dispatchModule: DispatchModule;
  let storageModule: StorageModule;
  let invoicingModule: InvoicingModule;
  let owner: TestOrg;
  const fake = new ScriptedPa({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const call = (cookie: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const service = () =>
    app._nestApp.get(dispatchModule.TransmissionDispatchService) as InstanceType<DispatchModule["TransmissionDispatchService"]>;
  const storage = () =>
    app._nestApp.get(storageModule.StorageService) as unknown as {
      putFacturxPdf(orgId: string, invoiceId: string, pdf: Buffer): Promise<string>;
    };
  const inMinutes = (minutes: number): Date => new Date(Date.now() + minutes * MINUTE_MS);
  const rowOf = (id: string) => app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { id } });
  const retry = (cookie: string, id: string) => call(cookie, "POST", `/api/einvoicing/transmissions/${id}/retry`);
  const errorCode = async (res: Response): Promise<string | undefined> => ((await res.json()) as { code?: string }).code;

  async function newOrg(label: string): Promise<TestOrg> {
    const user = await signup(app, label);
    const res = await call(user.cookie, "POST", CREATE_ORG, {
      name: label,
      slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, user.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    return { orgId, cookie: user.cookie, userId: user.userId };
  }

  async function connect(org: TestOrg): Promise<void> {
    const res = await call(org.cookie, "PUT", CONNECTION, { clientId: "client-freeze", clientSecret: "secret-freeze" });
    expect(res.status).toBe(200);
  }

  // Facture émise avec Factur-X DONE (octets d'origine posés), une transmission PENDING.
  async function queued(org: TestOrg = owner): Promise<Queued> {
    const draft = await call(org.cookie, "POST", "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: await createIssuableClient(app, org.orgId),
    });
    expect(draft.status).toBe(201);
    const invoiceId = ((await draft.json()) as { id: string }).id;
    expect((await call(org.cookie, "POST", `/api/invoices/${invoiceId}/issue`)).status).toBe(201);
    const transmission = await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId } });
    await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { facturxStatus: "DONE", facturxError: null } });
    await storage().putFacturxPdf(org.orgId, invoiceId, ORIGINAL_BYTES);
    return { invoiceId, transmissionId: transmission.id };
  }

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: fake, disableThrottle: true });
    dispatchModule = await import("./transmission-dispatch.service");
    storageModule = await import("@kessel/proposals");
    invoicingModule = await import("@kessel/invoicing");
    owner = await newOrg("FreezeOwner");
    await connect(owner);
  });

  afterAll(async () => {
    await app?.stop();
  });

  beforeEach(async () => {
    await app.basePrisma.invoiceTransmission.updateMany({
      where: { status: { in: ["PENDING", "SUBMITTING"] } },
      data: { nextAttemptAt: null },
    });
    fake.calls.submit.length = 0;
    fake.calls.findSubmitted.length = 0;
    fake.setSubmitResults([]);
    fake.lookupOverride = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("octets figés", () => {
    it("WR-08 : un gel survenu pendant la génération refuse la régénération (409) et facturx.pdf garde les octets figés", async () => {
      const { transmissionId, invoiceId } = await queued();
      const facturx = app._nestApp.get(invoicingModule.FacturxClientService) as InstanceType<
        InvoicingModule["FacturxClientService"]
      >;
      // Le contrôle « non figé » est passé ; le gel s'engage pendant l'appel au service Factur-X.
      vi.spyOn(facturx, "generateFacturx").mockImplementation(async () => {
        await app.basePrisma.invoiceTransmission.update({
          where: { id: transmissionId },
          data: { frozenKey: "frozen-key", frozenSha256: sha256(ORIGINAL_BYTES) },
        });
        return REGENERATED_BYTES;
      });

      const res = await call(owner.cookie, "POST", `/api/invoices/${invoiceId}/facturx/regenerate`);

      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("TRANSMISSION_FROZEN");
      const stored = await (
        app._nestApp.get(storageModule.StorageService) as unknown as { getFacturxPdf(key: string): Promise<Buffer> }
      ).getFacturxPdf(`invoices/${owner.orgId}/${invoiceId}/facturx.pdf`);
      expect(stored.equals(ORIGINAL_BYTES)).toBe(true);
    });

    it("un nouvel essai renvoie exactement les octets figés, même si facturx.pdf a été régénéré entre-temps", async () => {
      const { transmissionId, invoiceId } = await queued();
      await service().dispatchDue(new Date());
      const frozen = await rowOf(transmissionId);
      expect(frozen.frozenSha256).toBe(sha256(ORIGINAL_BYTES));

      // Régénération simulée : le fichier d'origine change, puis la PA n'a finalement jamais accepté l'envoi.
      await storage().putFacturxPdf(owner.orgId, invoiceId, REGENERATED_BYTES);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "SUBMITTING", paInvoiceId: null, nextAttemptAt: new Date(Date.now() - MINUTE_MS) },
      });

      await service().dispatchDue(inMinutes(1));

      expect(fake.calls.submit).toHaveLength(2);
      expect(sha256(fake.calls.submit[1].bytes)).toBe(frozen.frozenSha256);
      expect(Buffer.from(fake.calls.submit[1].bytes).equals(ORIGINAL_BYTES)).toBe(true);
      expect((await rowOf(transmissionId)).frozenKey).toBe(frozen.frozenKey);
    });

    it("WR-09 : une copie figée altérée donne FAILED FILE_ALTERED sans envoi, et le renvoi est refusé (canRetry faux, 409)", async () => {
      const { transmissionId, invoiceId } = await queued();
      await service().dispatchDue(new Date());
      const frozen = await rowOf(transmissionId);
      expect(frozen.frozenKey).not.toBeNull();
      // Copie figée altérée dans le stockage, la PA n'a jamais accepté l'envoi : la ligne repart en file.
      await (
        app._nestApp.get(storageModule.StorageService) as unknown as {
          putTransmittedPdf(orgId: string, invoiceId: string, transmissionId: string, pdf: Buffer): Promise<string>;
        }
      ).putTransmittedPdf(owner.orgId, invoiceId, transmissionId, REGENERATED_BYTES);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "SUBMITTING", paInvoiceId: null, nextAttemptAt: new Date(Date.now() - MINUTE_MS) },
      });
      fake.calls.submit.length = 0;

      await service().dispatchDue(inMinutes(1));

      expect(fake.calls.submit).toHaveLength(0);
      expect(await rowOf(transmissionId)).toMatchObject({ status: "FAILED", reasonCode: "FILE_ALTERED" });
      const detail = (await (await call(owner.cookie, "GET", `/api/einvoicing/invoices/${invoiceId}/transmission`)).json()) as {
        transmission: { canRetry: boolean };
      };
      expect(detail.transmission.canRetry).toBe(false);
      const res = await retry(owner.cookie, transmissionId);
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("RETRY_NOT_ALLOWED");
      expect(await rowOf(transmissionId)).toMatchObject({ status: "FAILED", reasonCode: "FILE_ALTERED" });
    });

    it("POST facturx/regenerate est refusé en 409 TRANSMISSION_FROZEN dès que le fichier est figé", async () => {
      const { invoiceId } = await queued();
      await service().dispatchDue(new Date());

      const res = await call(owner.cookie, "POST", `/api/invoices/${invoiceId}/facturx/regenerate`);

      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("TRANSMISSION_FROZEN");
    });

    it("sans fichier figé la régénération reste possible", async () => {
      const { invoiceId } = await queued();

      const res = await call(owner.cookie, "POST", `/api/invoices/${invoiceId}/facturx/regenerate`);

      expect(res.status).toBeLessThan(300);
    });

    it("un avoir sur une facture transmise reste possible", async () => {
      const { invoiceId } = await queued();
      await service().dispatchDue(new Date());

      const res = await call(owner.cookie, "POST", `/api/invoices/${invoiceId}/credit-note`);

      expect(res.status).toBe(201);
    });
  });

  describe("renvoi par l'owner", () => {
    it("FAILED PRECHECK sans identifiant PA : 204, remise en file, mêmes octets figés, submitStartedAt conservé", async () => {
      const { transmissionId } = await queued();
      fake.setSubmitResults([{ kind: "REFUSED", code: "http_400" }]);
      await service().dispatchDue(new Date());
      const failed = await rowOf(transmissionId);
      expect(failed).toMatchObject({ status: "FAILED", reasonCode: "PRECHECK" });
      expect(failed.submitStartedAt).not.toBeNull();

      const res = await retry(owner.cookie, transmissionId);

      expect(res.status).toBe(204);
      const requeued = await rowOf(transmissionId);
      expect(requeued).toMatchObject({ status: "PENDING", attempts: 0, fileAttempts: 0, reasonCode: null, lockedUntil: null });
      expect(requeued.nextAttemptAt).not.toBeNull();
      expect(requeued.submitStartedAt?.getTime()).toBe(failed.submitStartedAt?.getTime());
      const kinds = (await app.basePrisma.invoiceTransmissionEvent.findMany({ where: { transmissionId } })).map((e) => e.kind);
      expect(kinds).toContain("RETRIED");

      await service().dispatchDue(inMinutes(1));

      expect(fake.calls.submit).toHaveLength(2);
      expect(sha256(fake.calls.submit[1].bytes)).toBe(failed.frozenSha256);
      expect(await rowOf(transmissionId)).toMatchObject({ status: "SUBMITTED" });
    });

    it("échec ambigu : la PA avait accepté, le renvoi adopte son identifiant sans second submit", async () => {
      const { transmissionId } = await queued();
      fake.setSubmitResults([FAKE_LOST_RESPONSE]);
      await service().dispatchDue(new Date());
      const accepted = (fake as unknown as { acceptedExternalIds: Record<string, string> }).acceptedExternalIds[transmissionId];
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "FAILED", reasonCode: "RETRIES_EXHAUSTED", attempts: 8, nextAttemptAt: null },
      });

      expect((await retry(owner.cookie, transmissionId)).status).toBe(204);
      await service().dispatchDue(inMinutes(1));

      expect(fake.calls.submit).toHaveLength(1);
      expect(fake.calls.findSubmitted).toEqual([transmissionId]);
      expect(await rowOf(transmissionId)).toMatchObject({ status: "SUBMITTED", paInvoiceId: accepted });
    });

    it("recherche incomplète (LOOKUP_INCOMPLETE) : aucun submit, nouvel essai au palier", async () => {
      const { transmissionId } = await queued();
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "SUBMITTING", attempts: 1, submitStartedAt: new Date(Date.now() - 5 * MINUTE_MS), nextAttemptAt: new Date() },
      });
      fake.lookupOverride = { kind: "RETRYABLE", code: "LOOKUP_INCOMPLETE" };
      const now = inMinutes(1);

      await service().dispatchDue(now);

      expect(fake.calls.submit).toHaveLength(0);
      const row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "SUBMITTING", attempts: 2, lockedUntil: null });
      expect(row.nextAttemptAt?.getTime()).toBe(now.getTime() + 5 * MINUTE_MS);
    });

    it("FAILED avec identifiant PA : 409 RETRY_NOT_ALLOWED, rien ne change", async () => {
      const { transmissionId } = await queued();
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "FAILED", reasonCode: "CONNECTION_REPLACED", paInvoiceId: "pa-deja-accepte", nextAttemptAt: null },
      });

      const res = await retry(owner.cookie, transmissionId);

      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("RETRY_NOT_ALLOWED");
      expect(await rowOf(transmissionId)).toMatchObject({ status: "FAILED", reasonCode: "CONNECTION_REPLACED" });
    });

    it.each(["PRECHECK", "RETRIES_EXHAUSTED", "FILE_NOT_READY"] as const)(
      "H-1 : FAILED %s d'une facture déjà créditée (avoir CORRECTS_UNACCEPTED) : 409 RETRY_NOT_ALLOWED CREDITED, rien ne repart",
      async (reasonCode) => {
        const { invoiceId, transmissionId } = await queued();
        await app.basePrisma.invoiceTransmission.update({
          where: { id: transmissionId },
          data: { status: "FAILED", reasonCode, nextAttemptAt: null },
        });
        const creditRes = await call(owner.cookie, "POST", `/api/invoices/${invoiceId}/credit-note`);
        expect(creditRes.status).toBe(201);
        const creditId = ((await creditRes.json()) as { id: string }).id;
        expect(await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId: creditId } })).toMatchObject({
          status: "NOT_APPLICABLE",
          reasonCode: "CORRECTS_UNACCEPTED",
        });
        const submitsBefore = fake.calls.submit.length;

        const res = await retry(owner.cookie, transmissionId);

        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ code: "RETRY_NOT_ALLOWED", reason: "CREDITED" });
        expect(await rowOf(transmissionId)).toMatchObject({ status: "FAILED", reasonCode });
        await service().dispatchDue(inMinutes(1));
        expect(fake.calls.submit).toHaveLength(submitsBefore);
      },
    );

    it("statut non FAILED : 409 RETRY_NOT_ALLOWED", async () => {
      const { transmissionId } = await queued();

      const res = await retry(owner.cookie, transmissionId);

      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("RETRY_NOT_ALLOWED");
    });

    it("FILE_NOT_READY avec Factur-X non DONE : 409 FILE_NOT_READY ; une fois DONE, le renvoi passe", async () => {
      const { transmissionId, invoiceId } = await queued();
      await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { facturxStatus: "FAILED" } });
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "FAILED", reasonCode: "FILE_NOT_READY", fileAttempts: 3, nextAttemptAt: null },
      });

      const blocked = await retry(owner.cookie, transmissionId);
      expect(blocked.status).toBe(409);
      expect(await errorCode(blocked)).toBe("FILE_NOT_READY");

      await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { facturxStatus: "DONE" } });
      expect((await retry(owner.cookie, transmissionId)).status).toBe(204);
      expect(await rowOf(transmissionId)).toMatchObject({ status: "PENDING", fileAttempts: 0 });
    });

    it("un membre reçoit 403, une transmission d'une autre org 404, rien ne change", async () => {
      const { transmissionId } = await queued();
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "FAILED", reasonCode: "PRECHECK", nextAttemptAt: null },
      });
      const member = await signup(app, "FreezeMember");
      await addMember(app, owner.cookie, owner.orgId, member.userId, "member");
      await setActive(app, member.cookie, owner.orgId);
      const other = await newOrg("FreezeOther");

      expect((await retry(member.cookie, transmissionId)).status).toBe(403);
      expect((await retry(other.cookie, transmissionId)).status).toBe(404);
      expect(await rowOf(transmissionId)).toMatchObject({ status: "FAILED", reasonCode: "PRECHECK" });
    });
  });
});
