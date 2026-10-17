import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FacturxClientService } from "./facturx-client.service";
import type { FacturxPayload } from "./facturx-payload";

// FacturxClientService (FX-03) : ne lève JAMAIS, renvoie Buffer|null. Serveur HTTP local réel (pas de mock fetch).

const PAYLOAD = { invoiceNumber: "FA-2026-0001" } as unknown as FacturxPayload;
const PDF = Buffer.from("%PDF-1.7 fake facturx");

describe("FacturxClientService.generateFacturx", () => {
  let server: Server;
  let baseUrl: string;
  let handler: (req: IncomingMessage, res: ServerResponse, body: string) => void;
  const client = new FacturxClientService();

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => handler(req, res, body));
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    delete process.env.FACTURX_URL;
    delete process.env.FACTURX_TIMEOUT_MS;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  });

  it("200 PDF -> Buffer, et poste le JSON sur /facturx/generate", async () => {
    let seen = { method: "", url: "", type: "", body: "" };
    handler = (req, res, body) => {
      seen = { method: req.method ?? "", url: req.url ?? "", type: String(req.headers["content-type"]), body };
      res.writeHead(200, { "content-type": "application/pdf" }).end(PDF);
    };
    process.env.FACTURX_URL = `${baseUrl}/`; // slash final toléré
    const out = await client.generateFacturx(PAYLOAD);
    expect(out?.equals(PDF)).toBe(true);
    expect(seen.method).toBe("POST");
    expect(seen.url).toBe("/facturx/generate");
    expect(seen.type).toContain("application/json");
    expect(JSON.parse(seen.body)).toEqual(PAYLOAD);
  });

  it.each([422, 413, 500])("HTTP %i -> null", async (status) => {
    handler = (_req, res) => void res.writeHead(status).end('{"detail":"nope"}');
    process.env.FACTURX_URL = baseUrl;
    expect(await client.generateFacturx(PAYLOAD)).toBeNull();
  });

  it("200 qui n'est pas un PDF -> null", async () => {
    handler = (_req, res) => void res.writeHead(200).end("<html>proxy error</html>");
    process.env.FACTURX_URL = baseUrl;
    expect(await client.generateFacturx(PAYLOAD)).toBeNull();
  });

  it("timeout -> null (AbortController)", async () => {
    handler = () => {
      /* ne répond jamais */
    };
    process.env.FACTURX_URL = baseUrl;
    process.env.FACTURX_TIMEOUT_MS = "150";
    const started = Date.now();
    expect(await client.generateFacturx(PAYLOAD)).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("connexion refusée -> null, sans lever", async () => {
    process.env.FACTURX_URL = "http://127.0.0.1:1";
    expect(await client.generateFacturx(PAYLOAD)).toBeNull();
  });

  it("FACTURX_URL absent -> null, sans lever", async () => {
    expect(await client.generateFacturx(PAYLOAD)).toBeNull();
  });
});
