import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e des lectures de transmission (EINV-03, D-11, D-12) : détail d'une facture et résumé de la liste. Postgres réel,
// faux adaptateur du harnais, aucun appel réseau. Les états sont posés par basePrisma (le relevé est couvert ailleurs).

const KEYRING = `k1:${"ab".repeat(32)}`;
const CREATE_ORG = "/api/auth/organization/create";
const CONNECTION = "/api/einvoicing/connection";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];
const PA_INVOICE_ID = "pa-read-secret-id";
const SHA256 = "a".repeat(64);

interface TestOrg {
  orgId: string;
  cookie: string;
}

interface Issued {
  invoiceId: string;
  transmissionId: string;
}

interface DetailBody {
  transmission: {
    id: string;
    invoiceId: string;
    status: string;
    lifecycleCode: string | null;
    reasonCode: string | null;
    paReason: string | null;
    canRetry: boolean;
    connectionBlocked: boolean;
    frozenSha256: string | null;
    collection: { state: string; nextAttemptAt: string | null; canResend: boolean } | null;
    events: { id: string; kind: string; lifecycleCode: string | null; reason: string | null; occurredAt: string }[];
  } | null;
}

describe("lecture de la transmission d'une facture (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let orgA: TestOrg;
  let orgB: TestOrg;
  let memberCookie: string;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const get = (cookie: string, path: string): Promise<Response> => fetch(`${app.baseUrl}${path}`, { headers: { cookie } });
  const detailPath = (invoiceId: string): string => `/api/einvoicing/invoices/${invoiceId}/transmission`;

  async function newOrg(label: string): Promise<TestOrg> {
    const owner = await signup(app, label);
    const res = await post(owner.cookie, CREATE_ORG, {
      name: label,
      slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    return { orgId, cookie: owner.cookie };
  }

  async function connect(org: TestOrg): Promise<void> {
    const res = await fetch(`${app.baseUrl}${CONNECTION}`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: org.cookie },
      body: JSON.stringify({ clientId: "client-read", clientSecret: "secret-read" }),
    });
    expect(res.status).toBe(200);
  }

  async function draftOf(org: TestOrg): Promise<string> {
    const draft = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: await createIssuableClient(app, org.orgId),
    });
    expect(draft.status).toBe(201);
    return ((await draft.json()) as { id: string }).id;
  }

  // Facture émise sur une org connectée : une transmission PENDING.
  async function issued(org: TestOrg): Promise<Issued> {
    const invoiceId = await draftOf(org);
    expect((await post(org.cookie, `/api/invoices/${invoiceId}/issue`)).status).toBe(201);
    const transmission = await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId } });
    return { invoiceId, transmissionId: transmission.id };
  }

  const detailOf = async (cookie: string, invoiceId: string): Promise<DetailBody> => {
    const res = await get(cookie, detailPath(invoiceId));
    expect(res.status).toBe(200);
    return (await res.json()) as DetailBody;
  };

  const setConnectionStatus = (orgId: string, status: "ACTIVE" | "BLOCKED" | "DISCONNECTED") =>
    app.basePrisma.eInvoiceConnection.update({ where: { orgId }, data: { status } });

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: fake, disableThrottle: true });
    orgA = await newOrg("ReadA");
    await connect(orgA);
    orgB = await newOrg("ReadB");
    await connect(orgB);
    const member = await signup(app, "ReadMember");
    await addMember(app, orgA.cookie, orgA.orgId, member.userId, "member");
    await setActive(app, member.cookie, orgA.orgId);
    memberCookie = member.cookie;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("détail d'une transmission", () => {
    it("FAILED PRECHECK sans identifiant PA : renvoi permis, jamais présenté comme rejeté", async () => {
      const { invoiceId, transmissionId } = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "FAILED", reasonCode: "PRECHECK" },
      });

      const { transmission } = await detailOf(orgA.cookie, invoiceId);

      expect(transmission).toMatchObject({ id: transmissionId, invoiceId, status: "FAILED", reasonCode: "PRECHECK", canRetry: true });
      expect(transmission?.status).not.toBe("REJECTED");
    });

    it("H-1 : FAILED PRECHECK d'une facture déjà créditée : pas de renvoi (canRetry faux)", async () => {
      const { invoiceId, transmissionId } = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "FAILED", reasonCode: "PRECHECK" },
      });
      expect((await detailOf(orgA.cookie, invoiceId)).transmission).toMatchObject({ canRetry: true });

      expect((await post(orgA.cookie, `/api/invoices/${invoiceId}/credit-note`)).status).toBe(201);

      expect((await detailOf(orgA.cookie, invoiceId)).transmission).toMatchObject({ status: "FAILED", canRetry: false });
    });

    it("DEPOSITED : dernier code, pas de renvoi", async () => {
      const { invoiceId, transmissionId } = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "DEPOSITED", lifecycleCode: "200", paInvoiceId: PA_INVOICE_ID },
      });

      const { transmission } = await detailOf(orgA.cookie, invoiceId);

      expect(transmission).toMatchObject({ status: "DEPOSITED", lifecycleCode: "200", canRetry: false });
    });

    it("FAILED CONNECTION_REPLACED avec identifiant PA : raison conservée, pas de renvoi", async () => {
      const { invoiceId, transmissionId } = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "FAILED", reasonCode: "CONNECTION_REPLACED", paInvoiceId: PA_INVOICE_ID },
      });

      const { transmission } = await detailOf(orgA.cookie, invoiceId);

      expect(transmission).toMatchObject({ status: "FAILED", reasonCode: "CONNECTION_REPLACED", canRetry: false });
    });

    it("empreinte du fichier figé et motif de la PA présents", async () => {
      const { invoiceId, transmissionId } = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "REJECTED", lifecycleCode: "213", frozenSha256: SHA256, paReason: "Numéro de TVA invalide" },
      });

      const { transmission } = await detailOf(orgA.cookie, invoiceId);

      expect(transmission).toMatchObject({ frozenSha256: SHA256, paReason: "Numéro de TVA invalide", status: "REJECTED" });
    });

    it("connexion BLOCKED : connectionBlocked vrai", async () => {
      const { invoiceId } = await issued(orgB);
      await setConnectionStatus(orgB.orgId, "BLOCKED");
      try {
        const { transmission } = await detailOf(orgB.cookie, invoiceId);
        expect(transmission?.connectionBlocked).toBe(true);
      } finally {
        await setConnectionStatus(orgB.orgId, "ACTIVE");
      }
      expect((await detailOf(orgB.cookie, invoiceId)).transmission?.connectionBlocked).toBe(false);
    });

    it("historique du plus récent au plus ancien, sans code brut ni identifiant PA", async () => {
      const { invoiceId, transmissionId } = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "DEPOSITED", lifecycleCode: "200", paInvoiceId: PA_INVOICE_ID },
      });
      const base = Date.now();
      await app.basePrisma.invoiceTransmissionEvent.createMany({
        data: [
          { orgId: orgA.orgId, transmissionId, kind: "PA_LIFECYCLE", paEventId: "9001", lifecycleCode: "200", rawCode: "fr:200", occurredAt: new Date(base + 1000) },
          { orgId: orgA.orgId, transmissionId, kind: "PA_OTHER", paEventId: "9002", lifecycleCode: null, rawCode: "fr:220", occurredAt: new Date(base + 2000) },
        ],
      });

      const res = await get(orgA.cookie, detailPath(invoiceId));
      const raw = await res.text();
      const { transmission } = JSON.parse(raw) as DetailBody;

      expect(transmission?.events.slice(0, 2).map((event) => event.kind)).toEqual(["PA_OTHER", "PA_LIFECYCLE"]);
      const times = (transmission?.events ?? []).map((event) => new Date(event.occurredAt).getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
      for (const forbidden of ["rawCode", "credentialsCipher", "paInvoiceId", PA_INVOICE_ID, "fr:220"]) {
        expect(raw).not.toContain(forbidden);
      }
    });

    it("facture sans transmission : { transmission: null }", async () => {
      const invoiceId = await draftOf(orgA);
      expect(await detailOf(orgA.cookie, invoiceId)).toEqual({ transmission: null });
    });

    it("facture de l'org B demandée par l'org A : 404", async () => {
      const { invoiceId } = await issued(orgB);
      expect((await get(orgA.cookie, detailPath(invoiceId))).status).toBe(404);
      expect((await get(orgB.cookie, detailPath(invoiceId))).status).toBe(200);
    });

    it("identifiant qui n'est pas un UUID : 404", async () => {
      expect((await get(orgA.cookie, detailPath("pas-un-uuid"))).status).toBe(404);
    });

    it("un membre (non owner) lit le détail : 200", async () => {
      const { invoiceId } = await issued(orgA);
      const res = await get(memberCookie, detailPath(invoiceId));
      expect(res.status).toBe(200);
      expect(((await res.json()) as DetailBody).transmission?.invoiceId).toBe(invoiceId);
    });

    it("sans session : refusé", async () => {
      const res = await fetch(`${app.baseUrl}${detailPath("00000000-0000-4000-8000-000000000000")}`);
      expect([401, 403]).toContain(res.status);
    });
  });

  describe("résumé de transmission sur la liste des factures", () => {
    interface ListItem {
      id: string;
      transmission?: {
        status: string;
        lifecycleCode: string | null;
        reasonCode: string | null;
        connectionBlocked: boolean;
      } | null;
    }

    const listOf = async (cookie: string): Promise<ListItem[]> => {
      const res = await get(cookie, "/api/invoices");
      expect(res.status).toBe(200);
      return (await res.json()) as ListItem[];
    };
    const itemOf = async (cookie: string, invoiceId: string): Promise<ListItem | undefined> =>
      (await listOf(cookie)).find((item) => item.id === invoiceId);

    it("une facture sans transmission porte transmission: null", async () => {
      const invoiceId = await draftOf(orgA);
      expect((await itemOf(orgA.cookie, invoiceId))?.transmission).toBeNull();
    });

    it("PENDING avec connexion ACTIVE : résumé sans code ni raison", async () => {
      const { invoiceId } = await issued(orgA);
      expect((await itemOf(orgA.cookie, invoiceId))?.transmission).toEqual({
        status: "PENDING",
        lifecycleCode: null,
        reasonCode: null,
        connectionBlocked: false,
      });
    });

    it("connexion BLOCKED : connectionBlocked vrai, et seulement pour l'org concernée", async () => {
      const mine = await issued(orgA);
      const theirs = await issued(orgB);
      await setConnectionStatus(orgA.orgId, "BLOCKED");
      try {
        expect((await itemOf(orgA.cookie, mine.invoiceId))?.transmission?.connectionBlocked).toBe(true);
        expect((await itemOf(orgB.cookie, theirs.invoiceId))?.transmission?.connectionBlocked).toBe(false);
      } finally {
        await setConnectionStatus(orgA.orgId, "ACTIVE");
      }
    });

    it("NOT_APPLICABLE porte sa raison, DEPOSITED son dernier code", async () => {
      const notApplicable = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: notApplicable.transmissionId },
        data: { status: "NOT_APPLICABLE", reasonCode: "PRIVATE_BUYER" },
      });
      const deposited = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: deposited.transmissionId },
        data: { status: "DEPOSITED", lifecycleCode: "200", paInvoiceId: PA_INVOICE_ID },
      });

      expect((await itemOf(orgA.cookie, notApplicable.invoiceId))?.transmission).toMatchObject({
        status: "NOT_APPLICABLE",
        reasonCode: "PRIVATE_BUYER",
      });
      expect((await itemOf(orgA.cookie, deposited.invoiceId))?.transmission).toMatchObject({
        status: "DEPOSITED",
        lifecycleCode: "200",
      });
    });

    it("la liste d'une org ne montre jamais les factures ni les transmissions d'une autre", async () => {
      const mine = await issued(orgA);
      const theirs = await issued(orgB);
      const idsA = (await listOf(orgA.cookie)).map((item) => item.id);
      const idsB = (await listOf(orgB.cookie)).map((item) => item.id);
      expect(idsA).toContain(mine.invoiceId);
      expect(idsA).not.toContain(theirs.invoiceId);
      expect(idsB).toContain(theirs.invoiceId);
      expect(idsB).not.toContain(mine.invoiceId);
    });

    it("le résumé de la liste ne porte ni identifiant PA ni empreinte", async () => {
      const { invoiceId, transmissionId } = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "DEPOSITED", lifecycleCode: "200", paInvoiceId: PA_INVOICE_ID, frozenSha256: SHA256 },
      });
      const raw = await (await get(orgA.cookie, "/api/invoices")).text();
      expect(raw).not.toContain(PA_INVOICE_ID);
      expect(raw).not.toContain(SHA256);
      expect(JSON.parse(raw).find((item: ListItem) => item.id === invoiceId).transmission).not.toHaveProperty("paInvoiceId");
    });
  });

  // Bloc d'encaissement dérivé côté serveur (D-05, UI-SPEC S4) : chaque état du tableau, posé par basePrisma.
  describe("état d'encaissement du détail", () => {
    const NEXT_ATTEMPT = new Date("2035-06-01T10:00:00.000Z");
    const AMOUNTS = [{ vatRatePercent: "20", amount: "120.00" }];

    interface NoticeSeed {
      transmission?: "SUBMITTED" | "DEPOSITED" | "REJECTED" | "FAILED";
      // FAILED renvoyable : la PA n'a jamais accepté le fichier (pas d'identifiant PA) et aucune raison définitive.
      retryableFailure?: boolean;
      notice?: {
        status: "QUEUED" | "SENDING" | "SENT" | "FAILED" | "NOT_DUE";
        attempts?: number;
        lastErrorCode?: string | null;
        nextAttemptAt?: Date | null;
      };
    }

    async function seeded(seed: NoticeSeed): Promise<string> {
      const { invoiceId, transmissionId } = await issued(orgA);
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: {
          status: seed.transmission ?? "DEPOSITED",
          paInvoiceId: seed.retryableFailure ? null : PA_INVOICE_ID,
          ...(seed.retryableFailure ? { reasonCode: "PRECHECK" } : {}),
        },
      });
      if (seed.notice) {
        await app.basePrisma.invoiceCollectionNotice.create({
          data: {
            orgId: orgA.orgId,
            invoiceId,
            transmissionId,
            status: seed.notice.status,
            attempts: seed.notice.attempts ?? 0,
            lastErrorCode: seed.notice.lastErrorCode ?? null,
            nextAttemptAt: seed.notice.nextAttemptAt ?? null,
            reportedData: seed.notice.status === "NOT_DUE" ? [] : AMOUNTS,
            paidOn: "2026-11-26",
          },
        });
      }
      return invoiceId;
    }

    const collectionOf = async (invoiceId: string) => (await detailOf(orgA.cookie, invoiceId)).transmission?.collection;

    it.each([
      ["QUEUED sur une transmission SUBMITTED : WAITING_DEPOSIT", { transmission: "SUBMITTED", notice: { status: "QUEUED" } }, { state: "WAITING_DEPOSIT", nextAttemptAt: null, canResend: false }],
      ["QUEUED sur une transmission FAILED encore renvoyable : WAITING_DEPOSIT", { transmission: "FAILED", retryableFailure: true, notice: { status: "QUEUED" } }, { state: "WAITING_DEPOSIT", nextAttemptAt: null, canResend: false }],
      ["QUEUED sans essai sur DEPOSITED : QUEUED", { notice: { status: "QUEUED" } }, { state: "QUEUED", nextAttemptAt: null, canResend: false }],
      [
        "QUEUED après 2 essais en erreur 503 : RETRYING avec l'heure du prochain essai",
        { notice: { status: "QUEUED", attempts: 2, lastErrorCode: "503", nextAttemptAt: NEXT_ATTEMPT } },
        { state: "RETRYING", nextAttemptAt: NEXT_ATTEMPT.toISOString(), canResend: false },
      ],
      ["SENDING sans essai : QUEUED", { notice: { status: "SENDING" } }, { state: "QUEUED", nextAttemptAt: null, canResend: false }],
      ["SENT : SENT", { notice: { status: "SENT" } }, { state: "SENT", nextAttemptAt: null, canResend: false }],
      [
        "FAILED RETRIES_EXHAUSTED sur DEPOSITED : FAILED renvoyable",
        { notice: { status: "FAILED", attempts: 8, lastErrorCode: "RETRIES_EXHAUSTED" } },
        { state: "FAILED", nextAttemptAt: null, canResend: true },
      ],
      [
        "FAILED NEGATIVE_RATE_SPLIT : FAILED non renvoyable",
        { notice: { status: "FAILED", lastErrorCode: "NEGATIVE_RATE_SPLIT" } },
        { state: "FAILED", nextAttemptAt: null, canResend: false },
      ],
      [
        "FAILED SPLIT_MISMATCH : FAILED non renvoyable (WR-02)",
        { notice: { status: "FAILED", lastErrorCode: "SPLIT_MISMATCH" } },
        { state: "FAILED", nextAttemptAt: null, canResend: false },
      ],
      [
        "FAILED UNREADABLE_INVOICE : FAILED non renvoyable (WR-03)",
        { notice: { status: "FAILED", lastErrorCode: "UNREADABLE_INVOICE" } },
        { state: "FAILED", nextAttemptAt: null, canResend: false },
      ],
    ] as [string, NoticeSeed, object][])("%s", async (_label, seed, expected) => {
      const invoiceId = await seeded(seed);

      expect(await collectionOf(invoiceId)).toEqual(expected);
    });

    it.each([
      ["NOT_DUE : aucun bloc", { notice: { status: "NOT_DUE", lastErrorCode: "GOODS" } }],
      ["facture sans notice : aucun bloc", {}],
      ["transmission REJECTED avec notice : aucun bloc", { transmission: "REJECTED", notice: { status: "QUEUED" } }],
      ["transmission FAILED non renvoyable avec notice QUEUED : aucune attente de dépôt (WR-06)", { transmission: "FAILED", notice: { status: "QUEUED" } }],
    ] as [string, NoticeSeed][])("%s", async (_label, seed) => {
      const invoiceId = await seeded(seed);

      expect(await collectionOf(invoiceId)).toBeNull();
    });

    // Renvoi d'une notice FAILED (UI-SPEC A-10, T-07-34 à T-07-36) : owner seul, orgs étanches, jamais NEGATIVE_RATE_SPLIT.
    describe("renvoi d'une notice FAILED", () => {
      // Le filtre global remplace l'i18nKey par le message traduit (langue par défaut : français), lu dans le catalogue.
      const NOT_FOUND_MESSAGE = "Notification d'encaissement introuvable dans l'organisation.";
      const NOT_ALLOWED_MESSAGE = "Cette notification d'encaissement ne peut pas être renvoyée.";
      const SEND_STARTED_AT = new Date("2026-11-26T09:00:00.000Z");
      const resendPath = (transmissionId: string): string => `/api/einvoicing/transmissions/${transmissionId}/collection/retry`;
      const noticeOf = (invoiceId: string) => app.basePrisma.invoiceCollectionNotice.findUniqueOrThrow({ where: { invoiceId } });
      const failed = (lastErrorCode: string): NoticeSeed => ({ notice: { status: "FAILED", attempts: 8, lastErrorCode } });

      async function seededFailed(seed: NoticeSeed): Promise<{ invoiceId: string; transmissionId: string }> {
        const invoiceId = await seeded(seed);
        await app.basePrisma.invoiceCollectionNotice.update({ where: { invoiceId }, data: { sendStartedAt: SEND_STARTED_AT } });
        const { id } = await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId } });
        return { invoiceId, transmissionId: id };
      }

      it("owner : 204, notice QUEUED essais remis à zéro, sendStartedAt conservé, événement COLLECTION_QUEUED", async () => {
        const { invoiceId, transmissionId } = await seededFailed(failed("RETRIES_EXHAUSTED"));
        const before = Date.now();

        const res = await post(orgA.cookie, resendPath(transmissionId));

        expect(res.status).toBe(204);
        const notice = await noticeOf(invoiceId);
        expect(notice).toMatchObject({ status: "QUEUED", attempts: 0, lastErrorCode: null, lockedUntil: null });
        expect(notice.sendStartedAt?.toISOString()).toBe(SEND_STARTED_AT.toISOString());
        expect(notice.nextAttemptAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
        const events = await app.basePrisma.invoiceTransmissionEvent.findMany({ where: { transmissionId, kind: "COLLECTION_QUEUED" } });
        expect(events).toHaveLength(1);
        expect(await collectionOf(invoiceId)).toEqual({ state: "QUEUED", nextAttemptAt: null, canResend: false });
      });

      it("double clic : le second renvoi est refusé 409 sans second événement", async () => {
        const { transmissionId } = await seededFailed(failed("503"));

        expect((await post(orgA.cookie, resendPath(transmissionId))).status).toBe(204);
        const second = await post(orgA.cookie, resendPath(transmissionId));

        expect(second.status).toBe(409);
        const events = await app.basePrisma.invoiceTransmissionEvent.findMany({ where: { transmissionId, kind: "COLLECTION_QUEUED" } });
        expect(events).toHaveLength(1);
      });

      it("membre : 403, la notice reste FAILED", async () => {
        const { invoiceId, transmissionId } = await seededFailed(failed("RETRIES_EXHAUSTED"));

        expect((await post(memberCookie, resendPath(transmissionId))).status).toBe(403);

        expect((await noticeOf(invoiceId)).status).toBe("FAILED");
      });

      it("autre org : 404 (message collection_not_found), la notice reste FAILED", async () => {
        const { invoiceId, transmissionId } = await seededFailed(failed("RETRIES_EXHAUSTED"));

        const res = await post(orgB.cookie, resendPath(transmissionId));

        expect(res.status).toBe(404);
        expect(await res.json()).toMatchObject({ message: NOT_FOUND_MESSAGE });
        expect((await noticeOf(invoiceId)).status).toBe("FAILED");
      });

      it("identifiant invalide ou transmission sans notice : 404", async () => {
        const { transmissionId } = await issued(orgA);

        expect((await post(orgA.cookie, resendPath("pas-un-uuid"))).status).toBe(404);
        const res = await post(orgA.cookie, resendPath(transmissionId));
        expect(res.status).toBe(404);
        expect(await res.json()).toMatchObject({ message: NOT_FOUND_MESSAGE });
      });

      it.each(["NEGATIVE_RATE_SPLIT", "SPLIT_MISMATCH", "INVALID_TOTAL", "UNREADABLE_INVOICE"])("%s : 409 (message collection_resend_not_allowed), rien n'est modifié", async (code) => {
        const { invoiceId, transmissionId } = await seededFailed(failed(code));

        const res = await post(orgA.cookie, resendPath(transmissionId));

        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ code: "RETRY_NOT_ALLOWED", message: NOT_ALLOWED_MESSAGE });
        expect(await noticeOf(invoiceId)).toMatchObject({ status: "FAILED", attempts: 8 });
        expect(await app.basePrisma.invoiceTransmissionEvent.count({ where: { transmissionId, kind: "COLLECTION_QUEUED" } })).toBe(0);
      });

      it.each([
        ["notice SENT", { notice: { status: "SENT" } }],
        ["notice FAILED sur une transmission non déposée", { transmission: "SUBMITTED", notice: { status: "FAILED", lastErrorCode: "503" } }],
      ] as [string, NoticeSeed][])("%s : 409", async (_label, seed) => {
        const { transmissionId } = await seededFailed(seed);

        const res = await post(orgA.cookie, resendPath(transmissionId));

        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ code: "RETRY_NOT_ALLOWED", message: NOT_ALLOWED_MESSAGE });
      });
    });
  });
});
