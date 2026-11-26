import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakePaAdapter, fakeLifecycleEvents, type PaEvent } from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e du relevé des événements de la plateforme agréée (EINV-03, D-06, D-09) : Postgres réel, faux adaptateur du
// harnais, aucun appel réseau. Le cron est arrêté dans les apps de test : les specs appellent job.run() ou le service.

const KEYRING = `k1:${"ab".repeat(32)}`;
const CREATE_ORG = "/api/auth/organization/create";
const CONNECTION = "/api/einvoicing/connection";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];
const MINUTE_MS = 60_000;

interface TestOrg {
  orgId: string;
  cookie: string;
}

interface Submitted {
  org: TestOrg;
  invoiceId: string;
  transmissionId: string;
  paInvoiceId: string;
}

interface DetailBody {
  transmission: {
    id: string;
    status: string;
    lifecycleCode: string | null;
    reasonCode: string | null;
    paReason: string | null;
    canRetry: boolean;
    connectionBlocked: boolean;
    frozenSha256: string | null;
    events: { id: string; kind: string; lifecycleCode: string | null; reason: string | null; occurredAt: string }[];
  } | null;
}

type JobModule = typeof import("./transmission-poll.job");
type PollModule = typeof import("./transmission-poll.service");

describe("relevé des événements de la plateforme agréée (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let jobModule: JobModule;
  let pollModule: PollModule;
  let sharedOrg: TestOrg;
  let nextPaEventId = 1000;
  let nextPaInvoice = 1;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const get = (cookie: string, path: string): Promise<Response> => fetch(`${app.baseUrl}${path}`, { headers: { cookie } });

  const job = () => app._nestApp.get(jobModule.TransmissionPollJob) as InstanceType<JobModule["TransmissionPollJob"]>;
  const service = () =>
    app._nestApp.get(pollModule.TransmissionPollService) as InstanceType<PollModule["TransmissionPollService"]>;

  async function detailOf(org: TestOrg, invoiceId: string): Promise<DetailBody["transmission"]> {
    const res = await get(org.cookie, `/api/einvoicing/invoices/${invoiceId}/transmission`);
    expect(res.status).toBe(200);
    return ((await res.json()) as DetailBody).transmission;
  }

  const rowOf = (id: string) => app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { id } });
  const cursorOf = async (orgId: string) =>
    (await app.basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { orgId } })).lastEventId;

  // Événements du faux : identifiants croissants, dates proches de maintenant (l'historique est trié par date).
  function lifecycle(paInvoiceId: string, codes: Parameters<typeof fakeLifecycleEvents>[1]): PaEvent[] {
    const events = fakeLifecycleEvents(paInvoiceId, codes, nextPaEventId).map((event, index) => ({
      ...event,
      occurredAt: new Date(Date.now() + (index + 1) * 1000).toISOString(),
    }));
    nextPaEventId += codes.length;
    return events;
  }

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
      body: JSON.stringify({ clientId: "client-poll", clientSecret: "secret-poll" }),
    });
    expect(res.status).toBe(200);
  }

  // Facture émise puis transmission posée SUBMITTED avec un identifiant PA, comme après un envoi réussi (06-05).
  async function submitted(
    options: { org?: TestOrg; submitStartedAt?: Date; status?: "SUBMITTED" | "DEPOSITED" | "FAILED" } = {},
  ): Promise<Submitted> {
    const org = options.org ?? sharedOrg;
    const draft = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: await createIssuableClient(app, org.orgId),
    });
    expect(draft.status).toBe(201);
    const invoiceId = ((await draft.json()) as { id: string }).id;
    expect((await post(org.cookie, `/api/invoices/${invoiceId}/issue`)).status).toBe(201);
    const transmission = await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId } });

    const paInvoiceId = `pa-poll-${nextPaInvoice++}`;
    await app.basePrisma.invoiceTransmission.update({
      where: { id: transmission.id },
      data: {
        status: options.status ?? "SUBMITTED",
        paInvoiceId,
        submitStartedAt: options.submitStartedAt ?? new Date(),
        nextAttemptAt: null,
      },
    });
    return { org, invoiceId, transmissionId: transmission.id, paInvoiceId };
  }

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: fake, disableThrottle: true });
    jobModule = await import("./transmission-poll.job");
    pollModule = await import("./transmission-poll.service");
    sharedOrg = await newOrg("PollShared");
    await connect(sharedOrg);
  });

  afterAll(async () => {
    await app?.stop();
  });

  beforeEach(() => {
    fake.calls.listEvents.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("tracer : la PA dit Déposée, le relevé l'applique et le détail de la facture le montre", async () => {
    const sub = await submitted();
    const events = lifecycle(sub.paInvoiceId, ["200"]);
    fake.push(...events);

    await job().run();

    const detail = await detailOf(sub.org, sub.invoiceId);
    expect(detail).toMatchObject({ id: sub.transmissionId, status: "DEPOSITED", lifecycleCode: "200", canRetry: false });
    expect(detail?.events[0]).toMatchObject({ kind: "PA_LIFECYCLE", lifecycleCode: "200" });
    expect(await cursorOf(sub.org.orgId)).toBe(BigInt(events[0].paEventId));
    expect((await rowOf(sub.transmissionId)).status).toBe("DEPOSITED");
  });
});

export { MINUTE_MS };
