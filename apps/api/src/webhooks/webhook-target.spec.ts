import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  assertWebhookUrlAllowed,
  guardedLookup,
  isBlockedAddress,
  postWebhook,
  WebhookTargetError,
} from "./webhook-target";

// MD-04 : une URL de webhook ne doit joindre ni la machine elle-même, ni le réseau privé, ni les métadonnées cloud.
// WEBHOOK_ALLOW_PRIVATE_TARGETS=true lève toutes les vérifications (instance auto-hébergée qui livre vers n8n en LAN).

const ALLOW = "WEBHOOK_ALLOW_PRIVATE_TARGETS";

function withAllowPrivate(value: string | undefined): void {
  if (value === undefined) delete process.env[ALLOW];
  else process.env[ALLOW] = value;
}

afterEach(() => withAllowPrivate(undefined));

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "127.1.2.3",
    "0.0.0.0",
    "10.0.0.5",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.10",
    "169.254.169.254",
    "100.64.0.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b:1::a9fe:a9fe",
    "::7f00:1",
    "::a9fe:a9fe",
    "2002:7f00:1::",
    "2002:a9fe:a9fe::",
    "2001:0:4136:e378::1",
    "fec0::1",
    "::ffff:0:a9fe:a9fe",
    "2001:db8::1",
    "100::1",
  ])("refuse %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(["8.8.8.8", "93.184.215.14", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "::ffff:808:808"])(
    "accepte %s",
    (ip) => {
      expect(isBlockedAddress(ip)).toBe(false);
    },
  );

  it("refuse une valeur qui n'est pas une adresse IP", () => {
    expect(isBlockedAddress("not-an-ip")).toBe(true);
  });
});

describe("assertWebhookUrlAllowed (enregistrement)", () => {
  it("refuse http:// : https exigé", async () => {
    await expect(assertWebhookUrlAllowed("http://example.com/hook")).rejects.toMatchObject({
      reason: "https_required",
    });
  });

  it.each([
    "http://n8n:5678/webhook/abc",
    "http://n8n-e2e:5678/webhook/abc",
  ])("refuse %s sans cibles privées autorisées", async (url) => {
    await expect(assertWebhookUrlAllowed(url)).rejects.toMatchObject({
      reason: "https_required",
    });
  });

  it.each([
    "https://127.0.0.1/hook",
    "https://[::1]/hook",
    "https://169.254.169.254/latest/meta-data",
    "https://2130706433/hook",
    "https://[::ffff:127.0.0.1]/hook",
    "https://localhost/hook",
  ])("refuse %s : adresse privée", async (url) => {
    await expect(assertWebhookUrlAllowed(url)).rejects.toMatchObject({ reason: "private_address" });
  });

  it("refuse une URL illisible", async () => {
    await expect(assertWebhookUrlAllowed("not-a-url")).rejects.toBeInstanceOf(WebhookTargetError);
  });

  it("accepte une adresse IP publique en https", async () => {
    await expect(assertWebhookUrlAllowed("https://8.8.8.8/hook")).resolves.toBeUndefined();
  });

  it("accepte un nom qui ne se résout pas : l'envoi revérifie à la connexion", async () => {
    await expect(assertWebhookUrlAllowed("https://hooks.nolvi.invalid/in")).resolves.toBeUndefined();
  });

  it("accepte http et une adresse privée quand WEBHOOK_ALLOW_PRIVATE_TARGETS=true", async () => {
    withAllowPrivate("true");
    await expect(assertWebhookUrlAllowed("http://127.0.0.1:5678/webhook")).resolves.toBeUndefined();
  });

  it.each([
    "http://n8n:5678/webhook/abc",
    "http://n8n-e2e:5678/webhook/abc",
    "http://localhost:5678/webhook/abc",
    "https://localhost/webhook/abc",
  ])("accepte l'enregistrement de %s avec WEBHOOK_ALLOW_PRIVATE_TARGETS=true", async (url) => {
    withAllowPrivate("true");
    await expect(assertWebhookUrlAllowed(url)).resolves.toBeUndefined();
  });
});

describe("guardedLookup (épinglage à la connexion)", () => {
  function lookupAll(host: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      guardedLookup(host, { all: true }, (err, addresses) => (err ? reject(err) : resolve(addresses)));
    });
  }

  it("refuse un nom qui se résout vers le loopback", async () => {
    await expect(lookupAll("localhost")).rejects.toMatchObject({ reason: "private_address" });
  });
});

describe("postWebhook", () => {
  let server: Server;
  let port: number;
  let lastPath = "";

  beforeAll(async () => {
    server = createServer((req, res) => {
      lastPath = req.url ?? "";
      req.resume();
      req.on("end", () => {
        if (req.url === "/redirect") {
          res.writeHead(302, { location: "http://169.254.169.254/" });
          res.end();
          return;
        }
        res.writeHead(204);
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as { port: number }).port;
  });

  afterAll(() => {
    server.close();
  });

  it("refuse une cible privée sans rien envoyer", async () => {
    lastPath = "";
    await expect(postWebhook(`http://127.0.0.1:${port}/in`, {}, "{}", 2000)).rejects.toBeInstanceOf(WebhookTargetError);
    expect(lastPath).toBe("");
  });

  it("livre et renvoie le code HTTP quand les cibles privées sont autorisées", async () => {
    withAllowPrivate("true");
    await expect(postWebhook(`http://127.0.0.1:${port}/in`, { "X-Test": "1" }, "{}", 2000)).resolves.toBe(204);
    expect(lastPath).toBe("/in");
  });

  it("ne suit pas une redirection : renvoie le 302", async () => {
    withAllowPrivate("true");
    await expect(postWebhook(`http://127.0.0.1:${port}/redirect`, {}, "{}", 2000)).resolves.toBe(302);
  });
});
