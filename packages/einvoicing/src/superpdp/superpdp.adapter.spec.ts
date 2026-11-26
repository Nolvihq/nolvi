import { describe, expect, it } from "vitest";
import type { components } from "./generated/superpdp";
import { SUPER_PDP_BASE_URL, SuperPdpAdapter } from "./superpdp.adapter";
import { toPaEvent } from "./superpdp-events";
import { paEventSchema } from "./superpdp.schemas";

// Aucun appel réel à SUPER PDP (D-03) : chaque réponse vient d'un fetch remplacé, et le double lève sur toute URL
// non prévue. Les corps de réponse sont typés par les types générés depuis la spec épinglée.

type Company = components["schemas"]["company"];

const CREDS = { clientId: "client-abc", clientSecret: "secret-xyz-do-not-leak" };
const TOKEN_URL = `${SUPER_PDP_BASE_URL}/oauth2/token`;
const COMPANY_URL = `${SUPER_PDP_BASE_URL}/v1.beta/companies/me`;

const COMPANY_BODY = {
  id: 1,
  created_at: "2026-11-01T10:00:00Z",
  env: "sandbox",
  number_scheme: "fr_siren",
  number: "552100554",
  formal_name: "ACME SAS",
  trade_name: "ACME",
  address: "1 rue de la Paix",
  postcode: "75002",
  city: "Paris",
  country: "FR",
  vat_regime: "monthly",
  has_vat_on_debits: false,
} satisfies Company;

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: "error" | "follow" | "manual" | undefined;
}

type Handler = (request: RecordedRequest) => Response | Promise<Response>;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Double de fetch : file de réponses par URL (sans la query), enregistre les requêtes, lève sur URL inconnue.
function fakeFetch(routes: Record<string, Handler[]>): { fetchImpl: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const queues = new Map(Object.entries(routes).map(([url, handlers]) => [url, [...handlers]]));
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const key = url.split("?")[0];
    const recorded: RecordedRequest = {
      url,
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string> | undefined) },
      body: init?.body,
      redirect: init?.redirect,
    };
    requests.push(recorded);
    const handler = queues.get(key)?.shift();
    if (!handler) throw new Error(`appel réseau non prévu : ${url}`);
    return handler(recorded);
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const tokenOk = (token = "tok-1", expiresIn?: number): Handler => () =>
  json(expiresIn === undefined ? { access_token: token } : { access_token: token, expires_in: expiresIn });

describe("SuperPdpAdapter.testConnection", () => {
  it("demande un jeton en formulaire puis appelle companies/me avec le Bearer et renvoie env et SIREN", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1")],
      [COMPANY_URL]: [() => json(COMPANY_BODY)],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);

    expect(result).toEqual({ ok: true, env: "sandbox", companySiren: "552100554" });
    const [tokenRequest, companyRequest] = requests;
    expect(tokenRequest.method).toBe("POST");
    expect(tokenRequest.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(tokenRequest.body as string);
    expect(form.get("grant_type")).toBe("client_credentials");
    expect(form.get("client_id")).toBe(CREDS.clientId);
    expect(form.get("client_secret")).toBe(CREDS.clientSecret);
    expect(companyRequest.headers.Authorization).toBe("Bearer tok-1");
  });

  it("renvoie l'environnement production tel que le déclare la PA", async () => {
    const { fetchImpl } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [COMPANY_URL]: [() => json({ ...COMPANY_BODY, env: "production" } satisfies Company)],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);

    expect(result).toEqual({ ok: true, env: "production", companySiren: "552100554" });
  });

  it("ne demande qu'un seul jeton pour deux tests successifs (cache par clientId)", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1")],
      [COMPANY_URL]: [() => json(COMPANY_BODY), () => json(COMPANY_BODY)],
    });
    const adapter = new SuperPdpAdapter({ fetchImpl });

    await adapter.testConnection(CREDS);
    await adapter.testConnection(CREDS);

    expect(requests.filter((request) => request.url === TOKEN_URL)).toHaveLength(1);
  });

  it("redemande un jeton une fois l'expiration (expires_in moins la marge) atteinte", async () => {
    let now = 1_000_000;
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1", 120), tokenOk("tok-2", 120)],
      [COMPANY_URL]: [() => json(COMPANY_BODY), () => json(COMPANY_BODY), () => json(COMPANY_BODY)],
    });
    const adapter = new SuperPdpAdapter({ fetchImpl, now: () => now });

    await adapter.testConnection(CREDS);
    now += 59_000;
    await adapter.testConnection(CREDS);
    expect(requests.filter((request) => request.url === TOKEN_URL)).toHaveLength(1);
    now += 2_000;
    await adapter.testConnection(CREDS);
    expect(requests.filter((request) => request.url === TOKEN_URL)).toHaveLength(2);
  });

  it("utilise 25 minutes de repli quand expires_in est absent", async () => {
    let now = 0;
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1"), tokenOk("tok-2")],
      [COMPANY_URL]: [() => json(COMPANY_BODY), () => json(COMPANY_BODY), () => json(COMPANY_BODY)],
    });
    const adapter = new SuperPdpAdapter({ fetchImpl, now: () => now });

    await adapter.testConnection(CREDS);
    now = 24 * 60_000 - 1;
    await adapter.testConnection(CREDS);
    expect(requests.filter((request) => request.url === TOKEN_URL)).toHaveLength(1);
    now = 24 * 60_000 + 1;
    await adapter.testConnection(CREDS);
    expect(requests.filter((request) => request.url === TOKEN_URL)).toHaveLength(2);
  });

  it("ne valide pas un secret différent avec le jeton mis en cache d'un autre secret", async () => {
    const { fetchImpl } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1"), () => json({ error: "invalid_client" }, 401)],
      [COMPANY_URL]: [() => json(COMPANY_BODY)],
    });
    const adapter = new SuperPdpAdapter({ fetchImpl });

    await adapter.testConnection(CREDS);
    const result = await adapter.testConnection({ ...CREDS, clientSecret: "autre-secret" });

    expect(result).toEqual({ ok: false, code: "INVALID_CREDENTIALS" });
  });

  it.each([400, 401])("jeton refusé en %i donne INVALID_CREDENTIALS", async (status) => {
    const { fetchImpl } = fakeFetch({ [TOKEN_URL]: [() => json({ error: "invalid_client" }, status)] });

    const result = await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);

    expect(result).toEqual({ ok: false, code: "INVALID_CREDENTIALS" });
  });

  it("companies/me en 401 : un seul nouveau jeton, puis INVALID_CREDENTIALS au second 401", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1"), tokenOk("tok-2")],
      [COMPANY_URL]: [() => json({ code: 1 }, 401), () => json({ code: 1 }, 401)],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);

    expect(result).toEqual({ ok: false, code: "INVALID_CREDENTIALS" });
    expect(requests.filter((request) => request.url === TOKEN_URL)).toHaveLength(2);
    expect(requests[3].headers.Authorization).toBe("Bearer tok-2");
  });

  it("une société dont le numéro n'est pas un SIREN français donne UNSUPPORTED_COMPANY", async () => {
    const { fetchImpl } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [COMPANY_URL]: [() => json({ ...COMPANY_BODY, number_scheme: "be_numero_entreprise" } satisfies Company)],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);

    expect(result).toEqual({ ok: false, code: "UNSUPPORTED_COMPANY" });
  });

  it.each([429, 500, 503])("%i sur le jeton donne UNAVAILABLE", async (status) => {
    const { fetchImpl } = fakeFetch({ [TOKEN_URL]: [() => json({}, status)] });

    const result = await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);

    expect(result).toEqual({ ok: false, code: "UNAVAILABLE" });
  });

  it.each([429, 502])("%i sur companies/me donne UNAVAILABLE", async (status) => {
    const { fetchImpl } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [COMPANY_URL]: [() => json({}, status)] });

    const result = await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);

    expect(result).toEqual({ ok: false, code: "UNAVAILABLE" });
  });

  it("une erreur réseau et un délai dépassé donnent UNAVAILABLE", async () => {
    const network = fakeFetch({
      [TOKEN_URL]: [
        () => {
          throw new TypeError("fetch failed");
        },
      ],
    });
    const timeout = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [COMPANY_URL]: [
        () => {
          throw new DOMException("timed out", "TimeoutError");
        },
      ],
    });

    expect(await new SuperPdpAdapter({ fetchImpl: network.fetchImpl }).testConnection(CREDS)).toEqual({
      ok: false,
      code: "UNAVAILABLE",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: timeout.fetchImpl }).testConnection(CREDS)).toEqual({
      ok: false,
      code: "UNAVAILABLE",
    });
  });

  it("une réponse illisible donne UNKNOWN", async () => {
    const notJson = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [COMPANY_URL]: [() => new Response("<html>oups</html>", { status: 200 })],
    });
    const badShape = fakeFetch({ [TOKEN_URL]: [tokenOk()], [COMPANY_URL]: [() => json({ env: "mars" })] });
    const badToken = fakeFetch({ [TOKEN_URL]: [() => json({ pas_de_jeton: true })] });
    const badSiren = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [COMPANY_URL]: [() => json({ ...COMPANY_BODY, number: "12" } satisfies Company)],
    });

    for (const { fetchImpl } of [notJson, badShape, badToken, badSiren]) {
      expect(await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS)).toEqual({ ok: false, code: "UNKNOWN" });
    }
  });

  it("ne laisse fuiter ni le secret ni le jeton dans un résultat d'erreur", async () => {
    const statuses = [400, 401, 429, 500];
    for (const status of statuses) {
      const { fetchImpl } = fakeFetch({
        [TOKEN_URL]: [() => json({ error_description: CREDS.clientSecret, message: CREDS.clientSecret }, status)],
      });
      const result = await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);
      expect(JSON.stringify(result)).not.toContain(CREDS.clientSecret);
    }
    const authFailed = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-secret-token"), tokenOk("tok-secret-token")],
      [COMPANY_URL]: [() => json({ message: "tok-secret-token" }, 403)],
    });
    const result = await new SuperPdpAdapter({ fetchImpl: authFailed.fetchImpl }).testConnection(CREDS);
    expect(JSON.stringify(result)).not.toContain("tok-secret-token");
  });

  it("n'appelle que l'URL de base constante", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [COMPANY_URL]: [() => json(COMPANY_BODY)],
    });

    await new SuperPdpAdapter({ fetchImpl }).testConnection(CREDS);

    expect(SUPER_PDP_BASE_URL).toBe("https://api.superpdp.tech");
    for (const request of requests) expect(request.url.startsWith("https://api.superpdp.tech/")).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Envoi, récupération par external_id, événements (Task 2)
// ---------------------------------------------------------------------------------------------------------------

type Event = components["schemas"]["event"];
type Invoice = components["schemas"]["invoice"];
type InvoiceOverview = components["schemas"]["invoice_overview"];
type ListEvents = components["schemas"]["list_events"];
type ListInvoices = components["schemas"]["list_invoices"];
type HttpKo = components["schemas"]["http_ko"];

const INVOICES_URL = `${SUPER_PDP_BASE_URL}/v1.beta/invoices`;
const EVENTS_URL = `${SUPER_PDP_BASE_URL}/v1.beta/invoice_events`;
const EXTERNAL_ID = "0b6f2a3c-1d4e-4f5a-8b9c-0d1e2f3a4b5c";
const PA_MESSAGE = "pre-check: receiver address does not exist in peppol directory";

const event = (id: number, overrides: Partial<Event> = {}): Event => ({
  id,
  invoice_id: 42,
  status_code: "fr:200",
  status_text: "Déposée",
  created_at: "2026-11-26T10:00:00Z",
  ...overrides,
});

const invoiceBody = (overrides: Partial<Invoice> = {}): Invoice => ({
  id: 42,
  company_id: 1,
  created_at: "2026-11-26T10:00:00Z",
  direction: "out",
  ...overrides,
});

const overview = (id: number, createdAt: string, externalId?: string): InvoiceOverview => ({
  id,
  company_id: 1,
  created_at: createdAt,
  direction: "out",
  ...(externalId === undefined ? {} : { external_id: externalId }),
});

const invoiceList = (data: InvoiceOverview[], hasBefore: boolean): ListInvoices => ({
  count: data.length,
  data,
  has_before: hasBefore,
  has_after: false,
});

const eventList = (data: Event[], hasAfter: boolean): ListEvents => ({ data, has_after: hasAfter });

const httpKo = (status: number, code?: number): HttpKo => ({
  http_status_code: status,
  message: PA_MESSAGE,
  ...(code === undefined ? {} : { code }),
});

const searchParams = (request: RecordedRequest): URLSearchParams => new URL(request.url).searchParams;
const tokenRequests = (requests: RecordedRequest[]): RecordedRequest[] =>
  requests.filter((request) => request.url === TOKEN_URL);
const callsTo = (requests: RecordedRequest[], url: string): RecordedRequest[] =>
  requests.filter((request) => request.url.startsWith(url));

const throwNetwork = (): never => {
  throw new TypeError("fetch failed");
};
const throwTimeout = (): never => {
  throw new DOMException("timed out", "TimeoutError");
};

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x00, 0xff]);
const SUBMIT_INPUT = { bytes: PDF_BYTES, externalId: EXTERNAL_ID };

describe("SuperPdpAdapter.submit", () => {
  it("envoie le PDF brut avec external_id et processing_rule=B2B et renvoie ACCEPTED avec les événements présents", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1")],
      [INVOICES_URL]: [
        () => json(invoiceBody({ events: [event(7, { status_code: "api:uploaded", status_text: "Reçue" })] })),
      ],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    const submitRequest = requests[1];
    expect(submitRequest.method).toBe("POST");
    expect(submitRequest.url.startsWith(`${INVOICES_URL}?`)).toBe(true);
    expect(searchParams(submitRequest).get("external_id")).toBe(EXTERNAL_ID);
    expect(searchParams(submitRequest).get("processing_rule")).toBe("B2B");
    expect(submitRequest.headers["Content-Type"]).toBe("application/pdf");
    expect(submitRequest.headers.Authorization).toBe("Bearer tok-1");
    expect(submitRequest.body).toBe(PDF_BYTES);
    expect(result).toEqual({
      kind: "ACCEPTED",
      paInvoiceId: "42",
      events: [
        {
          paEventId: "7",
          paInvoiceId: "42",
          occurredAt: "2026-11-26T10:00:00Z",
          kind: "OTHER",
          lifecycleCode: null,
          rawCode: "api:uploaded",
          reason: "Reçue",
        },
      ],
    });
  });

  it("ACCEPTED sans événement quand la PA n'en renvoie aucun", async () => {
    const { fetchImpl } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(invoiceBody())] });

    const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    expect(result).toEqual({ kind: "ACCEPTED", paInvoiceId: "42", events: [] });
  });

  it("un 400 avec code donne REFUSED avec ce code, jamais le message de la PA", async () => {
    const { fetchImpl } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(httpKo(400, 1234), 400)] });

    const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    expect(result).toEqual({ kind: "REFUSED", code: "1234" });
    expect(JSON.stringify(result)).not.toContain("peppol");
  });

  it("un 400 sans code donne REFUSED avec le statut", async () => {
    const { fetchImpl } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(httpKo(400), 400)] });

    const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    expect(result).toEqual({ kind: "REFUSED", code: "400" });
  });

  it("un autre 4xx (422, 404) donne REFUSED avec le statut, même sans corps lisible", async () => {
    const unprocessable = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [INVOICES_URL]: [() => new Response("<html>422</html>", { status: 422 })],
    });
    const notFound = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(httpKo(404), 404)] });

    expect(await new SuperPdpAdapter({ fetchImpl: unprocessable.fetchImpl }).submit(CREDS, SUBMIT_INPUT)).toEqual({
      kind: "REFUSED",
      code: "422",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: notFound.fetchImpl }).submit(CREDS, SUBMIT_INPUT)).toEqual({
      kind: "REFUSED",
      code: "404",
    });
  });

  it("un 401 : un seul nouveau jeton puis un nouvel essai avec les mêmes octets", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1"), tokenOk("tok-2")],
      [INVOICES_URL]: [() => json(httpKo(401), 401), () => json(invoiceBody())],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    expect(result.kind).toBe("ACCEPTED");
    expect(tokenRequests(requests)).toHaveLength(2);
    const submits = callsTo(requests, INVOICES_URL);
    expect(submits).toHaveLength(2);
    expect(submits[1].headers.Authorization).toBe("Bearer tok-2");
    expect(submits[1].body).toBe(PDF_BYTES);
  });

  it("un second 401 donne AUTH_FAILED, sans troisième essai", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1"), tokenOk("tok-2")],
      [INVOICES_URL]: [() => json(httpKo(401), 401), () => json(httpKo(401), 401)],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    expect(result).toEqual({ kind: "AUTH_FAILED" });
    expect(requests).toHaveLength(4);
  });

  it("un 403 donne AUTH_FAILED sans nouvel essai", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [INVOICES_URL]: [() => json(httpKo(403), 403)],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    expect(result).toEqual({ kind: "AUTH_FAILED" });
    expect(requests).toHaveLength(2);
  });

  it("un jeton refusé donne AUTH_FAILED, un jeton indisponible donne RETRYABLE", async () => {
    const rejected = fakeFetch({ [TOKEN_URL]: [() => json({ error: "invalid_client" }, 401)] });
    const down = fakeFetch({ [TOKEN_URL]: [() => json({}, 503)] });

    expect(await new SuperPdpAdapter({ fetchImpl: rejected.fetchImpl }).submit(CREDS, SUBMIT_INPUT)).toEqual({
      kind: "AUTH_FAILED",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: down.fetchImpl }).submit(CREDS, SUBMIT_INPUT)).toEqual({
      kind: "RETRYABLE",
      code: "503",
    });
  });

  it.each([408, 429, 500, 503])("un %i donne RETRYABLE avec le statut", async (status) => {
    const { fetchImpl } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(httpKo(status), status)] });

    const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    expect(result).toEqual({ kind: "RETRYABLE", code: String(status) });
  });

  it("une erreur réseau donne RETRYABLE NETWORK et un délai dépassé RETRYABLE TIMEOUT", async () => {
    const network = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [throwNetwork] });
    const timeout = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [throwTimeout] });

    expect(await new SuperPdpAdapter({ fetchImpl: network.fetchImpl }).submit(CREDS, SUBMIT_INPUT)).toEqual({
      kind: "RETRYABLE",
      code: "NETWORK",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: timeout.fetchImpl }).submit(CREDS, SUBMIT_INPUT)).toEqual({
      kind: "RETRYABLE",
      code: "TIMEOUT",
    });
  });

  it("un 200 illisible donne RETRYABLE MALFORMED, jamais REFUSED (le fichier a peut-être été accepté)", async () => {
    const notJson = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => new Response("ok", { status: 200 })] });
    const badShape = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json({ id: "quarante-deux" })] });

    for (const { fetchImpl } of [notJson, badShape]) {
      expect(await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT)).toEqual({
        kind: "RETRYABLE",
        code: "MALFORMED",
      });
    }
  });

  it("ne renvoie ni le secret, ni le jeton, ni le message de la PA, quel que soit le statut", async () => {
    for (const status of [400, 401, 403, 429, 500]) {
      const { fetchImpl } = fakeFetch({
        [TOKEN_URL]: [tokenOk("tok-secret-token"), tokenOk("tok-secret-token")],
        [INVOICES_URL]: [() => json(httpKo(status, 9), status), () => json(httpKo(status, 9), status)],
      });
      const result = await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(CREDS.clientSecret);
      expect(serialized).not.toContain("tok-secret-token");
      expect(serialized).not.toContain("peppol");
    }
  });
});

describe("SuperPdpAdapter.findSubmitted", () => {
  const NOT_BEFORE = new Date("2026-11-26T10:00:00Z");
  const query = { externalId: EXTERNAL_ID, notBefore: NOT_BEFORE };

  it("remonte les pages jusqu'à trouver l'external_id et renvoie l'identifiant PA", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [INVOICES_URL]: [
        () =>
          json(invoiceList([overview(90, "2026-11-26T10:30:00Z", "autre"), overview(89, "2026-11-26T10:20:00Z")], true)),
        () => json(invoiceList([overview(88, "2026-11-26T10:10:00Z", EXTERNAL_ID)], true)),
      ],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).findSubmitted(CREDS, query);

    expect(result).toEqual({ kind: "OK", value: { paInvoiceId: "88" } });
    const [first, second] = callsTo(requests, INVOICES_URL);
    expect(first.method).toBe("GET");
    expect(searchParams(first).get("direction")).toBe("out");
    expect(searchParams(first).get("order")).toBe("desc");
    expect(searchParams(first).get("limit")).toBe("100");
    expect(searchParams(first).has("ending_before_id")).toBe(false);
    expect(searchParams(second).get("ending_before_id")).toBe("89");
  });

  it("une page dont le plus ancien élément précède notBefore moins 5 minutes arrête la recherche : null", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [INVOICES_URL]: [
        () =>
          json(invoiceList([overview(90, "2026-11-26T10:30:00Z", "autre"), overview(89, "2026-11-26T09:54:59Z")], true)),
      ],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).findSubmitted(CREDS, query);

    expect(result).toEqual({ kind: "OK", value: null });
    expect(callsTo(requests, INVOICES_URL)).toHaveLength(1);
  });

  it("trouve une correspondance même dans la page qui franchit la borne", async () => {
    const { fetchImpl } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [INVOICES_URL]: [
        () =>
          json(invoiceList([overview(90, "2026-11-26T10:30:00Z"), overview(89, "2026-11-26T09:00:00Z", EXTERNAL_ID)], true)),
      ],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).findSubmitted(CREDS, query);

    expect(result).toEqual({ kind: "OK", value: { paInvoiceId: "89" } });
  });

  it("une page à la limite exacte de la marge (notBefore moins 5 minutes) continue la recherche", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [INVOICES_URL]: [
        () => json(invoiceList([overview(90, "2026-11-26T09:55:00Z")], true)),
        () => json(invoiceList([overview(89, "2026-11-26T09:00:00Z")], false)),
      ],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).findSubmitted(CREDS, query);

    expect(result).toEqual({ kind: "OK", value: null });
    expect(callsTo(requests, INVOICES_URL)).toHaveLength(2);
  });

  it("absent avec certitude (null) quand il n'y a plus de page plus ancienne ou que la page est vide", async () => {
    const noOlder = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [INVOICES_URL]: [() => json(invoiceList([overview(90, "2026-11-26T10:30:00Z")], false))],
    });
    const empty = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(invoiceList([], false))] });

    expect(await new SuperPdpAdapter({ fetchImpl: noOlder.fetchImpl }).findSubmitted(CREDS, query)).toEqual({
      kind: "OK",
      value: null,
    });
    expect(await new SuperPdpAdapter({ fetchImpl: empty.fetchImpl }).findSubmitted(CREDS, query)).toEqual({
      kind: "OK",
      value: null,
    });
  });

  it("10 pages sans atteindre notBefore donnent RETRYABLE LOOKUP_INCOMPLETE, jamais null, sans 11e appel", async () => {
    const pages = Array.from(
      { length: 10 },
      (_, index) => () => json(invoiceList([overview(1000 - index, "2026-11-26T11:00:00Z", "autre")], true)),
    );
    const { fetchImpl, requests } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: pages });

    const result = await new SuperPdpAdapter({ fetchImpl }).findSubmitted(CREDS, query);

    expect(result).toEqual({ kind: "RETRYABLE", code: "LOOKUP_INCOMPLETE" });
    expect(callsTo(requests, INVOICES_URL)).toHaveLength(10);
  });

  it("401 donne AUTH_FAILED, 500 et réseau RETRYABLE, corps illisible RETRYABLE MALFORMED", async () => {
    const auth = fakeFetch({
      [TOKEN_URL]: [tokenOk(), tokenOk()],
      [INVOICES_URL]: [() => json(httpKo(401), 401), () => json(httpKo(401), 401)],
    });
    const server = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(httpKo(500), 500)] });
    const network = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [throwNetwork] });
    const malformed = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json({ data: "x" })] });

    expect(await new SuperPdpAdapter({ fetchImpl: auth.fetchImpl }).findSubmitted(CREDS, query)).toEqual({
      kind: "AUTH_FAILED",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: server.fetchImpl }).findSubmitted(CREDS, query)).toEqual({
      kind: "RETRYABLE",
      code: "500",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: network.fetchImpl }).findSubmitted(CREDS, query)).toEqual({
      kind: "RETRYABLE",
      code: "NETWORK",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: malformed.fetchImpl }).findSubmitted(CREDS, query)).toEqual({
      kind: "RETRYABLE",
      code: "MALFORMED",
    });
  });
});

describe("SuperPdpAdapter.listEvents", () => {
  it("demande starting_after_id et limit, et renvoie la page avec le dernier curseur", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [EVENTS_URL]: [() => json(eventList([event(7), event(8, { status_code: "fr:213" })], true))],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).listEvents(CREDS, { afterCursor: "6", limit: 50 });

    const request = requests[1];
    expect(request.method).toBe("GET");
    expect(searchParams(request).get("starting_after_id")).toBe("6");
    expect(searchParams(request).get("limit")).toBe("50");
    expect(result.kind).toBe("OK");
    if (result.kind !== "OK") return;
    expect(result.value.hasMore).toBe(true);
    expect(result.value.lastCursor).toBe("8");
    expect(result.value.events.map((e) => [e.paEventId, e.kind, e.lifecycleCode])).toEqual([
      ["7", "LIFECYCLE", "200"],
      ["8", "LIFECYCLE", "213"],
    ]);
  });

  it("n'envoie pas starting_after_id quand le curseur est nul", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [EVENTS_URL]: [() => json(eventList([event(1)], false))],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).listEvents(CREDS, { afterCursor: null, limit: 100 });

    expect(searchParams(requests[1]).has("starting_after_id")).toBe(false);
    expect(result).toMatchObject({ kind: "OK", value: { lastCursor: "1", hasMore: false } });
  });

  it("un événement illisible ne bloque pas la page : OTHER à identifiant conservé, curseur avancé, compté", async () => {
    const broken = { ...event(9), created_at: "pas une date" };
    const noId = { status_code: "fr:200" };
    const { fetchImpl } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [EVENTS_URL]: [() => json({ data: [event(7), broken, noId, event(8, { status_code: "fr:213" })], has_after: false })],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).listEvents(CREDS, { afterCursor: "6", limit: 50 });

    expect(result.kind).toBe("OK");
    if (result.kind !== "OK") return;
    expect(result.value.lastCursor).toBe("9");
    expect(result.value.unreadableEvents).toBe(2);
    expect(result.value.events.map((e) => [e.paEventId, e.kind, e.lifecycleCode, e.rawCode])).toEqual([
      ["7", "LIFECYCLE", "200", "fr:200"],
      ["9", "OTHER", null, "kessel:unreadable"],
      ["8", "LIFECYCLE", "213", "fr:213"],
    ]);
  });

  it("une page vide garde le curseur d'entrée", async () => {
    const withCursor = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(eventList([], false))] });
    const withoutCursor = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(eventList([], false))] });

    expect(
      await new SuperPdpAdapter({ fetchImpl: withCursor.fetchImpl }).listEvents(CREDS, { afterCursor: "8", limit: 100 }),
    ).toEqual({ kind: "OK", value: { events: [], lastCursor: "8", hasMore: false } });
    expect(
      await new SuperPdpAdapter({ fetchImpl: withoutCursor.fetchImpl }).listEvents(CREDS, {
        afterCursor: null,
        limit: 100,
      }),
    ).toEqual({ kind: "OK", value: { events: [], lastCursor: null, hasMore: false } });
  });

  it("borne limit entre 1 et 1000", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [EVENTS_URL]: [() => json(eventList([], false)), () => json(eventList([], false))],
    });
    const adapter = new SuperPdpAdapter({ fetchImpl });

    await adapter.listEvents(CREDS, { afterCursor: null, limit: 5000 });
    await adapter.listEvents(CREDS, { afterCursor: null, limit: 0 });

    const calls = callsTo(requests, EVENTS_URL);
    expect(searchParams(calls[0]).get("limit")).toBe("1000");
    expect(searchParams(calls[1]).get("limit")).toBe("1");
  });

  it("un curseur non décimal lève une erreur sans appel réseau", async () => {
    const { fetchImpl, requests } = fakeFetch({});

    await expect(
      new SuperPdpAdapter({ fetchImpl }).listEvents(CREDS, { afterCursor: "1&x=2", limit: 10 }),
    ).rejects.toThrow("curseur");
    expect(requests).toHaveLength(0);
  });

  it("401 donne AUTH_FAILED, 429 RETRYABLE, corps illisible RETRYABLE MALFORMED", async () => {
    const auth = fakeFetch({
      [TOKEN_URL]: [tokenOk(), tokenOk()],
      [EVENTS_URL]: [() => json(httpKo(401), 401), () => json(httpKo(401), 401)],
    });
    const limited = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(httpKo(429), 429)] });
    const malformed = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json({ data: [{ id: 1 }] })] });
    const input = { afterCursor: null, limit: 10 };

    expect(await new SuperPdpAdapter({ fetchImpl: auth.fetchImpl }).listEvents(CREDS, input)).toEqual({
      kind: "AUTH_FAILED",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: limited.fetchImpl }).listEvents(CREDS, input)).toEqual({
      kind: "RETRYABLE",
      code: "429",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: malformed.fetchImpl }).listEvents(CREDS, input)).toEqual({
      kind: "RETRYABLE",
      code: "MALFORMED",
    });
  });
});

describe("SuperPdpAdapter.listInvoiceEvents", () => {
  it("demande invoice_id et limit=1000 et renvoie les événements traduits", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [EVENTS_URL]: [() => json(eventList([event(7), event(9, { status_code: "api:rejected" })], false))],
    });

    const result = await new SuperPdpAdapter({ fetchImpl }).listInvoiceEvents(CREDS, "42");

    expect(searchParams(requests[1]).get("invoice_id")).toBe("42");
    expect(searchParams(requests[1]).get("limit")).toBe("1000");
    expect(result.kind).toBe("OK");
    if (result.kind !== "OK") return;
    expect(result.value.map((e) => [e.paEventId, e.kind])).toEqual([
      ["7", "LIFECYCLE"],
      ["9", "PLATFORM_REJECTED"],
    ]);
  });

  it("un identifiant non décimal lève une erreur sans appel réseau", async () => {
    const { fetchImpl, requests } = fakeFetch({});

    await expect(new SuperPdpAdapter({ fetchImpl }).listInvoiceEvents(CREDS, "42&x=1")).rejects.toThrow("identifiant");
    expect(requests).toHaveLength(0);
  });

  it("403 donne AUTH_FAILED et 503 RETRYABLE", async () => {
    const auth = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(httpKo(403), 403)] });
    const down = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(httpKo(503), 503)] });

    expect(await new SuperPdpAdapter({ fetchImpl: auth.fetchImpl }).listInvoiceEvents(CREDS, "42")).toEqual({
      kind: "AUTH_FAILED",
    });
    expect(await new SuperPdpAdapter({ fetchImpl: down.fetchImpl }).listInvoiceEvents(CREDS, "42")).toEqual({
      kind: "RETRYABLE",
      code: "503",
    });
  });
});

describe("toPaEvent", () => {
  const wire = (overrides: Record<string, unknown>) =>
    paEventSchema.parse({ id: 5, invoice_id: 42, status_code: "fr:200", created_at: "2026-11-26T10:00:00Z", ...overrides });

  it("fr:213 avec details[0].reason donne LIFECYCLE 213 et ce motif", () => {
    const result = toPaEvent(wire({ status_code: "fr:213", status_text: "Rejetée", details: [{ reason: "REJ_SEMAN" }] }));

    expect(result).toEqual({
      paEventId: "5",
      paInvoiceId: "42",
      occurredAt: "2026-11-26T10:00:00Z",
      kind: "LIFECYCLE",
      lifecycleCode: "213",
      rawCode: "fr:213",
      reason: "REJ_SEMAN",
    });
  });

  it.each(["fr:200", "fr:205", "fr:210", "fr:212", "fr:213"])("%s donne un code de cycle de vie neutre", (code) => {
    const result = toPaEvent(wire({ status_code: code }));

    expect(result.kind).toBe("LIFECYCLE");
    expect(result.lifecycleCode).toBe(code.slice(3));
  });

  it.each(["api:invalid", "api:rejected"])("%s donne PLATFORM_REJECTED sans code de cycle de vie", (code) => {
    const result = toPaEvent(wire({ status_code: code }));

    expect(result.kind).toBe("PLATFORM_REJECTED");
    expect(result.lifecycleCode).toBeNull();
    expect(result.rawCode).toBe(code);
  });

  it.each(["fr:220", "fr:214", "fr:2000", "ppf:xyz", "api:sent", "api:uploaded"])(
    "%s donne OTHER avec lifecycleCode nul",
    (code) => {
      const result = toPaEvent(wire({ status_code: code }));

      expect(result.kind).toBe("OTHER");
      expect(result.lifecycleCode).toBeNull();
      expect(result.rawCode).toBe(code);
    },
  );

  it("le motif est le premier non vide parmi details[].reason, data.reason, status_text", () => {
    const withAll = wire({ details: [{ reason: "  " }, { reason: "A" }], data: { reason: "B" }, status_text: "C" });

    expect(toPaEvent(withAll).reason).toBe("A");
    expect(toPaEvent(wire({ data: { reason: "B" }, status_text: "C" })).reason).toBe("B");
    expect(toPaEvent(wire({ status_text: "C" })).reason).toBe("C");
    expect(toPaEvent(wire({})).reason).toBeNull();
  });

  it("borne le motif à 500 caractères", () => {
    const result = toPaEvent(wire({ details: [{ reason: "x".repeat(900) }] }));

    expect(result.reason).toHaveLength(500);
  });
});

describe("SuperPdpAdapter : redirections", () => {
  it("refuse de suivre une redirection sur le jeton comme sur les appels authentifiés", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [INVOICES_URL]: [() => json(invoiceBody())],
    });

    await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, SUBMIT_INPUT);

    expect(requests.map((request) => request.redirect)).toEqual(["error", "error"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Avis d'encaissement 212 et régime de traitement (plan 07-03)
// ---------------------------------------------------------------------------------------------------------------

const COLLECTION_INPUT = {
  paInvoiceId: "42",
  paidOn: "2026-11-26",
  currency: "EUR" as const,
  amounts: [
    { vatRatePercent: "5.5", amount: "253.20" },
    { vatRatePercent: "20", amount: "432.00" },
  ],
};
const collect = (fetchImpl: typeof fetch) => new SuperPdpAdapter({ fetchImpl }).sendCollection(CREDS, COLLECTION_INPUT);

describe("SuperPdpAdapter.sendCollection", () => {
  it("poste le 212 avec invoice_id numérique et un reported_data par taux de TVA, et renvoie ACCEPTED avec l'id d'événement", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1")],
      [EVENTS_URL]: [() => json(event(77, { status_code: "fr:212", status_text: "Encaissée" }))],
    });

    const result = await collect(fetchImpl);

    const request = requests[1];
    expect(request.method).toBe("POST");
    expect(request.url).toBe(EVENTS_URL);
    expect(request.headers["Content-Type"]).toBe("application/json");
    expect(request.headers.Authorization).toBe("Bearer tok-1");
    expect(JSON.parse(request.body as string)).toEqual({
      invoice_id: 42,
      status_code: "fr:212",
      details: [
        {
          reported_data: [
            { amount: "253.20", currency_code: "EUR", type_code: "MEN", value_percent: "5.5", date: "2026-11-26" },
            { amount: "432.00", currency_code: "EUR", type_code: "MEN", value_percent: "20", date: "2026-11-26" },
          ],
        },
      ],
    });
    expect(result).toEqual({ kind: "ACCEPTED", paEventId: "77" });
  });

  it("n'utilise jamais le champ déprécié details[].amounts", async () => {
    const { fetchImpl, requests } = fakeFetch({
      [TOKEN_URL]: [tokenOk()],
      [EVENTS_URL]: [() => json(event(77, { status_code: "fr:212" }))],
    });

    await collect(fetchImpl);

    expect(requests[1].body as string).not.toContain('"amounts"');
  });

  it("un identifiant de facture PA non décimal lève une erreur sans appel réseau", async () => {
    const { fetchImpl, requests } = fakeFetch({});

    await expect(
      new SuperPdpAdapter({ fetchImpl }).sendCollection(CREDS, { ...COLLECTION_INPUT, paInvoiceId: "42/../x" }),
    ).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });
});

describe("SuperPdpAdapter.sendCollection : classification des erreurs", () => {
  it("un 401 : un seul nouveau jeton puis ACCEPTED ; un second 401 donne AUTH_FAILED", async () => {
    const recovered = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1"), tokenOk("tok-2")],
      [EVENTS_URL]: [() => json(httpKo(401), 401), () => json(event(78, { status_code: "fr:212" }))],
    });
    const rejected = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-1"), tokenOk("tok-2")],
      [EVENTS_URL]: [() => json(httpKo(401), 401), () => json(httpKo(401), 401)],
    });

    expect(await collect(recovered.fetchImpl)).toEqual({ kind: "ACCEPTED", paEventId: "78" });
    expect(tokenRequests(recovered.requests)).toHaveLength(2);
    expect(await collect(rejected.fetchImpl)).toEqual({ kind: "AUTH_FAILED" });
    expect(callsTo(rejected.requests, EVENTS_URL)).toHaveLength(2);
  });

  it("un 403 donne AUTH_FAILED sans nouvel essai (même règle que submit)", async () => {
    const { fetchImpl, requests } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(httpKo(403), 403)] });

    expect(await collect(fetchImpl)).toEqual({ kind: "AUTH_FAILED" });
    expect(requests).toHaveLength(2);
  });

  it("un 400 (facture inconnue) donne REFUSED avec le code ou le statut, jamais le message de la PA", async () => {
    const withCode = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(httpKo(400, 1234), 400)] });
    const withoutCode = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(httpKo(404), 404)] });

    const first = await collect(withCode.fetchImpl);
    expect(first).toEqual({ kind: "REFUSED", code: "1234" });
    expect(JSON.stringify(first)).not.toContain(PA_MESSAGE);
    expect(await collect(withoutCode.fetchImpl)).toEqual({ kind: "REFUSED", code: "404" });
  });

  it.each([408, 429, 500, 503])("un %i donne RETRYABLE avec le statut", async (status) => {
    const { fetchImpl } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json(httpKo(status), status)] });

    expect(await collect(fetchImpl)).toEqual({ kind: "RETRYABLE", code: String(status) });
  });

  it("une erreur réseau donne RETRYABLE NETWORK et un délai dépassé RETRYABLE TIMEOUT", async () => {
    const network = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [throwNetwork] });
    const timeout = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [throwTimeout] });

    expect(await collect(network.fetchImpl)).toEqual({ kind: "RETRYABLE", code: "NETWORK" });
    expect(await collect(timeout.fetchImpl)).toEqual({ kind: "RETRYABLE", code: "TIMEOUT" });
  });

  it("un 2xx illisible donne RETRYABLE MALFORMED, jamais REFUSED (l'avis a peut-être été enregistré)", async () => {
    const notJson = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => new Response("ok", { status: 200 })] });
    const badShape = fakeFetch({ [TOKEN_URL]: [tokenOk()], [EVENTS_URL]: [() => json({ id: "soixante-dix-sept" })] });

    for (const { fetchImpl } of [notJson, badShape]) {
      expect(await collect(fetchImpl)).toEqual({ kind: "RETRYABLE", code: "MALFORMED" });
    }
  });

  it("ne renvoie ni le secret, ni le jeton, ni le message de la PA", async () => {
    const { fetchImpl } = fakeFetch({
      [TOKEN_URL]: [tokenOk("tok-secret")],
      [EVENTS_URL]: [() => json(httpKo(422, 7), 422)],
    });

    const serialized = JSON.stringify(await collect(fetchImpl));

    for (const leak of [CREDS.clientSecret, "tok-secret", PA_MESSAGE]) expect(serialized).not.toContain(leak);
  });
});

describe("SuperPdpAdapter : capacité B2G et régime de traitement", () => {
  it("la PA ne traite pas le B2G : capabilities.b2g est faux", () => {
    expect(new SuperPdpAdapter().capabilities.b2g).toBe(false);
  });

  it("submit envoie processing_rule=B2G quand le régime est B2G", async () => {
    const { fetchImpl, requests } = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(invoiceBody())] });

    await new SuperPdpAdapter({ fetchImpl }).submit(CREDS, { ...SUBMIT_INPUT, processingRule: "B2G" });

    expect(searchParams(requests[1]).get("processing_rule")).toBe("B2G");
  });

  it("submit envoie processing_rule=B2B sans régime ou avec B2B", async () => {
    const absent = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(invoiceBody())] });
    const explicit = fakeFetch({ [TOKEN_URL]: [tokenOk()], [INVOICES_URL]: [() => json(invoiceBody())] });

    await new SuperPdpAdapter({ fetchImpl: absent.fetchImpl }).submit(CREDS, SUBMIT_INPUT);
    await new SuperPdpAdapter({ fetchImpl: explicit.fetchImpl }).submit(CREDS, {
      ...SUBMIT_INPUT,
      processingRule: "B2B",
    });

    expect(searchParams(absent.requests[1]).get("processing_rule")).toBe("B2B");
    expect(searchParams(explicit.requests[1]).get("processing_rule")).toBe("B2B");
  });
});
