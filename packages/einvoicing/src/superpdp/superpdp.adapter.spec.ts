import { describe, expect, it } from "vitest";
import type { components } from "./generated/superpdp";
import { SUPER_PDP_BASE_URL, SuperPdpAdapter } from "./superpdp.adapter";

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
