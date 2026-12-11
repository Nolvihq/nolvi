import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { lookup as dnsLookupAsync } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

// Garde anti-SSRF des webhooks sortants (MD-04).
//
// Une clé API enregistre l'URL de ses webhooks et lit ensuite le code HTTP de chaque livraison : sans garde, elle
// pourrait viser l'instance elle-même, le réseau privé ou les métadonnées cloud (169.254.169.254) et s'en servir
// comme sonde. Par défaut : https seulement, et aucune adresse privée, locale ou réservée.
//
// Deux points de contrôle :
//  - à l'enregistrement (assertWebhookUrlAllowed) : refus immédiat et lisible. Un nom qui ne se résout pas est accepté,
//    l'envoi revérifie ;
//  - à l'envoi (postWebhook) : le `lookup` du socket refuse toute adresse bloquée, donc l'adresse vérifiée est celle
//    à laquelle on se connecte (pas de fenêtre de rebinding DNS entre la vérification et la connexion). `node:http` ne
//    suit jamais une redirection : un 3xx est rendu tel quel et la livraison est FAILED.
//
// WEBHOOK_ALLOW_PRIVATE_TARGETS=true lève toutes ces vérifications (instance auto-hébergée qui livre vers un n8n du
// réseau local). Lue à chaque appel, jamais au chargement du module.

export type WebhookTargetReason = "invalid_url" | "https_required" | "private_address";

export class WebhookTargetError extends Error {
  constructor(readonly reason: WebhookTargetReason) {
    super(`webhook target refused: ${reason}`);
    this.name = "WebhookTargetError";
  }
}

const BLOCKED = new BlockList();
// IPv4 : « ce réseau », privé (RFC 1918), CGNAT, loopback, link-local (métadonnées cloud), IETF, bancs de test,
// multicast, réservé et diffusion.
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv4");
}
// IPv6 : ::/96 (non spécifiée, loopback, IPv4 compatible), SIIT, NAT64 global et local, abandon, Teredo, ORCHIDv2,
// documentation, 6to4 (ces plages embarquent une IPv4 arbitraire derrière un relais), unique locale, link-local,
// site-local (obsolète), multicast. Les IPv4 mappées (::ffff:a.b.c.d) sont ramenées à leur IPv4 avant la vérification.
for (const [net, prefix] of [
  ["::", 96],
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:10::", 28],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv6");
}

const MAPPED_DOTTED = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;
const MAPPED_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

function mappedIpv4(ip: string): string | null {
  const dotted = MAPPED_DOTTED.exec(ip);
  if (dotted) return dotted[1];
  const hex = MAPPED_HEX.exec(ip);
  if (!hex) return null;
  const high = parseInt(hex[1], 16);
  const low = parseInt(hex[2], 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/** Vrai si l'adresse ne doit pas être jointe par un webhook. Une valeur qui n'est pas une IP est bloquée. */
export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return BLOCKED.check(ip, "ipv4");
  if (family !== 6) return true;
  const v4 = mappedIpv4(ip);
  return v4 !== null ? BLOCKED.check(v4, "ipv4") : BLOCKED.check(ip, "ipv6");
}

function isPrivateTargetsAllowed(): boolean {
  return process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS === "true";
}

// Forme de l'URL : lisible, https, et adresse littérale publique. Le nom d'hôte IPv6 de WHATWG URL est entre crochets.
function parseTarget(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new WebhookTargetError("invalid_url");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new WebhookTargetError("invalid_url");
  if (isPrivateTargetsAllowed()) return url;
  if (url.protocol !== "https:") throw new WebhookTargetError("https_required");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedAddress(host)) throw new WebhookTargetError("private_address");
  return url;
}

/** Contrôle à l'enregistrement. Rejette WebhookTargetError ; un nom non résolu passe (l'envoi revérifie). */
export async function assertWebhookUrlAllowed(rawUrl: string): Promise<void> {
  const url = parseTarget(rawUrl);
  if (isPrivateTargetsAllowed()) return;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return;
  let addresses: LookupAddress[];
  try {
    addresses = await dnsLookupAsync(host, { all: true });
  } catch {
    return;
  }
  if (addresses.some((a) => isBlockedAddress(a.address))) throw new WebhookTargetError("private_address");
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** `lookup` du socket d'envoi : résout toutes les adresses et refuse si l'une est bloquée. */
export function guardedLookup(hostname: string, options: LookupOptions, callback: LookupCallback): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    if (addresses.length === 0 || addresses.some((a) => isBlockedAddress(a.address))) {
      return callback(new WebhookTargetError("private_address") as NodeJS.ErrnoException, []);
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

/**
 * POST du corps vers l'URL, sans suivre de redirection. Renvoie le code HTTP.
 * Rejette WebhookTargetError pour une cible refusée, une Error pour un échec réseau ou le délai dépassé.
 */
export function postWebhook(
  rawUrl: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<number> {
  let url: URL;
  try {
    url = parseTarget(rawUrl);
  } catch (err) {
    return Promise.reject(err);
  }
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<number>((resolve, reject) => {
    const req = send(
      url,
      {
        method: "POST",
        headers: { ...headers, "Content-Length": Buffer.byteLength(body).toString() },
        lookup: isPrivateTargetsAllowed() ? undefined : guardedLookup,
        // Pas d'agent global : un proxy pris dans l'environnement (NODE_USE_ENV_PROXY) résoudrait le nom à notre place
        // et contournerait guardedLookup.
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
      },
      (res: IncomingMessage) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
