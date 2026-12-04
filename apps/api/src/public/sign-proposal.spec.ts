import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ValidationPipe } from "@nestjs/common";
import { startPostgres } from "../../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../../tests/setup/migrations";
import { generateTestP12 } from "../test-cert";
import { createHash, randomUUID } from "node:crypto";
import { contentHashOf } from "../test-helpers/public-proposal";

// e2e SIGNATURE RÉELLE (DELIV-03/04) — Postgres RÉEL (Testcontainers) + signature PAdES RÉELLE (cert
// de TEST via generateTestP12) + $transaction RÉEL. SEUL StorageService est stubbé (override provider) :
// son putSignedPdf CAPTURE les VRAIS bytes signés + les range sous une clé par tentative `proposals/<id>/signed-<uuid>.pdf`
// et les conserve en mémoire ; getSignedPdf rend les bytes capturés. La signature + la transaction ne
// sont PAS simulées (le coût/lenteur évité = uniquement le Testcontainer MinIO, pas la crypto).
//
// Prouve :
//  1. PDF signé VÉRIFIABLE (cert réel) : POST /sign -> 200 ; bytes capturés = %PDF + ByteRange + SubFilter ;
//     Signature record avec documentHash 64 hex + signedPdfKey.
//  2. WON atomique : Proposal SIGNED + signedAt non null ET deal WON (même état, via basePrisma).
//  3. auditTrail RGPD borné : QUE { signedAt, ipTruncated, eventTypes } ; pas d'IP complète/UA/PII.
//  4. Idempotence : re-POST /sign -> "already signed" propre (pas 500) ; 1 seule Signature, deal WON une fois, signedAt inchangé.
//  5. Signed-PDF public : GET :token/signed-pdf 404 AVANT, 200 %PDF APRÈS ; token bidon -> 404. Authentifié forOrg : 200 owner, 404 cross-org.
//  6. Cert manquant : sans SIGNING_P12_PATH -> POST /sign -> 503 (pas 500/stack ENOENT), passphrase absente des messages.
//  7. Rate-limit : marteler /sign au-delà de 5/min -> au moins une 429.

const SIGNUP = "/api/auth/sign-up/email";


function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

// Stub StorageService : capture les VRAIS bytes signés, une clé par tentative comme le vrai service. getSignedPdf
// rend les bytes capturés (-> les endpoints signed-pdf streament l'artefact RÉEL).
class StorageStub {
  readonly store = new Map<string, Buffer>();
  // Appelé une fois pendant la signature, entre la génération du PDF et la transaction.
  duringSign: (() => Promise<void>) | null = null;

  async onModuleInit(): Promise<void> {
    /* no-op : pas de MinIO en test */
  }

  async putSignedPdf(proposalId: string, pdf: Buffer): Promise<string> {
    const key = `proposals/${proposalId}/signed-${randomUUID()}.pdf`;
    this.store.set(key, pdf);
    const hook = this.duringSign;
    this.duringSign = null;
    await hook?.();
    return key;
  }

  async removeObjectKeys(_bucket: string, keys: string[]): Promise<void> {
    for (const key of keys) this.store.delete(key);
  }

  async getSignedPdf(key: string): Promise<Buffer> {
    const buf = this.store.get(key);
    if (!buf) throw new Error(`objet absent: ${key}`);
    return buf;
  }
}

const DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Proposition" }] },
    { type: "paragraph", content: [{ type: "text", text: "Voici notre offre à signer." }] },
  ],
};

describe("e2e POST /api/public/proposals/:token/sign (DELIV-03/04 : signature PAdES réelle, WON atomique, idempotence, auditTrail RGPD, signed-pdf, cert manquant, rate-limit — real PG, StorageService stubbé)", () => {
  let baseUrl: string;
  let basePrisma: typeof import("@nolvi/db").basePrisma;
  let storage: StorageStub;
  const emitted: { name: string; payload: Record<string, unknown> }[] = [];
  let stop: () => Promise<void>;
  let cookieA: string;
  let cookieB: string;
  let dealAId: string;
  // Reset du compteur throttler entre tests fonctionnels : le throttle /sign est STRICT (5/min/IP) et
  // tous les tests partagent la même IP (localhost). Sans reset, les signatures cumulées entre tests
  // déclencheraient un 429 prématuré. Le test 7 (rate-limit) reste valide : il martèle 8 fois APRÈS
  // un reset, dépassant 5 dans sa propre fenêtre. (Le reset ne désactive pas le throttle, il remet à
  // zéro le compteur in-memory — équivalent à un nouvel intervalle de 60s.)
  let resetThrottle: () => void;

  async function signup(label: string): Promise<string> {
    const res = await fetch(`${baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`,
        password: "Sup3r-Secret-Pw!",
        name: label,
      }),
    });
    expect([200, 201]).toContain(res.status);
    return cookieFrom(res);
  }

  async function createDeal(cookie: string): Promise<string> {
    const cRes = await fetch(`${baseUrl}/api/contacts`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Client", email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test` }),
    });
    expect(cRes.status).toBe(201);
    const contact = (await cRes.json()) as { id: string };
    const dRes = await fetch(`${baseUrl}/api/deals`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ title: "Deal", contactId: contact.id, status: "LEAD" }),
    });
    expect(dRes.status).toBe(201);
    const deal = (await dRes.json()) as { id: string };
    return deal.id;
  }

  async function createProposal(cookie: string, dealId: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/proposals`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ dealId, title: "Proposition à signer", bodyJson: DOC }),
    });
    expect(res.status).toBe(201);
    const p = (await res.json()) as { id: string };
    return p.id;
  }

  async function addLine(cookie: string, proposalId: string): Promise<void> {
    const res = await fetch(`${baseUrl}/api/proposals/${proposalId}/lines`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ description: "Prestation", quantity: 2, unitPrice: 50, position: 0 }),
    });
    expect(res.status).toBe(201);
  }

  async function send(cookie: string, proposalId: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/proposals/${proposalId}/send`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
    });
    expect([200, 201]).toContain(res.status);
    const body = (await res.json()) as { token: string };
    return body.token;
  }

  // Crée une proposition envoyée et renvoie { proposalId, token } prête à signer.
  async function preparedProposal(cookie: string, dealId: string): Promise<{ proposalId: string; token: string }> {
    const proposalId = await createProposal(cookie, dealId);
    await addLine(cookie, proposalId);
    const token = await send(cookie, proposalId);
    return { proposalId, token };
  }

  beforeAll(async () => {
    const pg = await startPostgres();
    process.env.DATABASE_URL = pg.uri;
    process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-not-for-prod-min32-padding";
    process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod";
    process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY ?? "test-minio-access";
    process.env.MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY ?? "test-minio-secret-not-for-prod";
    // PORTAL_JWT_SECRET requis au boot (env.validation, Joi min 32). Secret de test factice (jamais réel).
    process.env.PORTAL_JWT_SECRET = process.env.PORTAL_JWT_SECRET ?? "test-portal-secret-32chars-minimum-ok";
    // WEBHOOK_ENCRYPTION_KEY requis au boot (64 hex). Clé de test factice (jamais réelle).
    process.env.WEBHOOK_ENCRYPTION_KEY = process.env.WEBHOOK_ENCRYPTION_KEY ?? "a".repeat(64);
    process.env.BETTER_AUTH_URL = "http://localhost";
    // Boot inline sans bootTestApp : le mode d'inscription par défaut est fermé, ces specs inscrivent des comptes.
    process.env.SIGNUP_MODE = "open";

    // Cert de TEST réel (généré en tmpdir) -> SIGNING_P12_PATH/PASSPHRASE AVANT le boot. La signature
    // est testée pour de vrai (crypto réelle), pas mockée.
    const { p12Path, passphrase } = generateTestP12();
    process.env.SIGNING_P12_PATH = p12Path;
    process.env.SIGNING_P12_PASSPHRASE = passphrase;

    applyMigrations(pg.uri);

    const { runBetterAuthMigrations, closeAuthPool } = await import("@nolvi/auth");
    await runBetterAuthMigrations();
    const db = await import("@nolvi/db");
    basePrisma = db.basePrisma;

    const { StorageService } = await import("@nolvi/proposals");
    storage = new StorageStub();

    const { AppModule } = await import("../app.module");
    const { Test } = await import("@nestjs/testing");
    // overrideProvider(StorageService) : la SEULE I/O stubbée. Signature PAdES + $transaction RÉELS.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();
    const app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0);
    const { EventEmitter2 } = await import("@nestjs/event-emitter");
    const emitter = app.get(EventEmitter2, { strict: false });
    for (const name of ["proposal.signed", "project.created"]) {
      emitter.on(name, (payload: Record<string, unknown>) => emitted.push({ name, payload }));
    }
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : 3000;
    baseUrl = `http://localhost:${port}`;

    // Accès au storage in-memory du ThrottlerModule pour remettre le compteur à zéro entre tests.
    const { getStorageToken } = await import("@nestjs/throttler");
    // Deux ThrottlerModule (racine et V1Module), donc deux stockages : sous Nest 12, `get` sans `each` ne rend plus
    // forcément celui du contrôleur public. On vide toutes les instances (storage et hitExpirations, throttler >= 6.8).
    const throttlerStorages = app.get(getStorageToken(), { strict: false, each: true }) as { storage?: Map<string, unknown>; hitExpirations?: Map<string, unknown> }[];
    resetThrottle = () => {
      for (const throttlerStorage of throttlerStorages) {
        throttlerStorage.storage?.clear();
        throttlerStorage.hitExpirations?.clear();
      }
    };

    stop = async () => {
      await app.close();
      await db.closeDb();
      await closeAuthPool();
      delete process.env.SIGNUP_MODE;
      await pg.stop();
    };

    cookieA = await signup("sign-A");
    dealAId = await createDeal(cookieA);

    cookieB = await signup("sign-B");
  });

  // Reset du compteur throttler avant chaque test (le test 7 martèle ensuite dans sa propre fenêtre).
  beforeEach(() => {
    resetThrottle?.();
  });

  afterAll(async () => {
    await stop?.();
  });

  it("1. PDF signé VÉRIFIABLE (cert réel) : POST /sign -> 200 ; bytes capturés %PDF + ByteRange + SubFilter ; Signature documentHash 64 hex + signedPdfKey", async () => {
    const { proposalId, token } = await preparedProposal(cookieA, dealAId);

    const res = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Alice Cliente", signerEmail: "alice@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; alreadySigned: boolean };
    expect(body.status).toBe("SIGNED");
    expect(body.alreadySigned).toBe(false);

    // Bytes RÉELS capturés par le stub = artefact signé vérifiable.
    const signedKeys = [...storage.store.keys()].filter((key) => key.startsWith(`proposals/${proposalId}/`));
    expect(signedKeys).toHaveLength(1);
    const signed = storage.store.get(signedKeys[0]);
    expect(signed).toBeDefined();
    expect(signed!.toString("utf8", 0, 4)).toBe("%PDF");
    const text = signed!.toString("latin1");
    expect(text).toContain("/ByteRange");
    expect(text).toContain("/SubFilter");

    // Signature record : documentHash 64 hex + signedPdfKey.
    const sig = (await basePrisma.signature.findFirst({ where: { proposalId } })) as {
      documentHash: string;
      signedPdfKey: string;
      signerName: string;
    } | null;
    expect(sig).not.toBeNull();
    expect(sig!.documentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sig!.signedPdfKey).toBe(signedKeys[0]);
    expect(sig!.signerName).toBe("Alice Cliente");
  });

  it("2. WON atomique : après /sign -> Proposal SIGNED + signedAt non null ET deal WON", async () => {
    const { proposalId, token } = await preparedProposal(cookieA, dealAId);
    const res = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Bob", signerEmail: "bob@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
    });
    expect(res.status).toBe(200);

    const proposal = (await basePrisma.proposal.findUnique({ where: { id: proposalId } })) as {
      status: string;
      signedAt: Date | null;
      dealId: string;
    } | null;
    expect(proposal!.status).toBe("SIGNED");
    expect(proposal!.signedAt).not.toBeNull();
    const deal = (await basePrisma.deal.findUnique({ where: { id: proposal!.dealId } })) as { status: string } | null;
    expect(deal!.status).toBe("WON");
  });

  it("3. auditTrail RGPD borné : QUE { signedAt, ipTruncated, eventTypes } — pas d'IP complète, pas d'UA, pas de PII", async () => {
    const { proposalId, token } = await preparedProposal(cookieA, dealAId);
    await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Carol", signerEmail: "carol@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
    });

    const sig = (await basePrisma.signature.findFirst({ where: { proposalId } })) as {
      auditTrail: Record<string, unknown> | null;
    } | null;
    const audit = sig!.auditTrail!;
    // Clés EXACTEMENT whitelistées.
    expect(Object.keys(audit).sort()).toEqual(["eventTypes", "ipTruncated", "signedAt"]);
    expect(typeof audit.signedAt).toBe("string");
    expect(Array.isArray(audit.eventTypes)).toBe(true);
    // ipTruncated : null OU tronquée /24 — JAMAIS une IP complète.
    const ipt = audit.ipTruncated as string | null;
    if (ipt !== null) {
      expect(ipt).toMatch(/\.0$/);
    }
    // Pas de fuite : sérialisé, l'audit ne contient ni "userAgent", ni "ua", ni d'IP complète (4 octets non nuls).
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toMatch(/userAgent|"ua"/i);
    expect(serialized).not.toMatch(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.([1-9]\d{0,2})\b/);
  });

  it("4. idempotence : re-POST /sign -> already signed propre (pas 500) ; 1 seule Signature, deal WON une fois, signedAt inchangé", async () => {
    const { proposalId, token } = await preparedProposal(cookieA, dealAId);
    const first = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Dan", signerEmail: "dan@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
    });
    expect(first.status).toBe(200);
    const firstProposal = (await basePrisma.proposal.findUnique({ where: { id: proposalId } })) as { signedAt: Date | null };
    const firstSignedAt = firstProposal.signedAt?.getTime();

    // Re-sign -> already signed, pas 500.
    const second = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Dan", signerEmail: "dan@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
    });
    expect(second.status).toBe(200);
    const body = (await second.json()) as { alreadySigned: boolean; status: string };
    expect(body.alreadySigned).toBe(true);
    expect(body.status).toBe("SIGNED");

    // Une seule Signature, deal WON une fois, signedAt inchangé.
    const sigs = await basePrisma.signature.findMany({ where: { proposalId } });
    expect(sigs).toHaveLength(1);
    const afterProposal = (await basePrisma.proposal.findUnique({ where: { id: proposalId } })) as { signedAt: Date | null };
    expect(afterProposal.signedAt?.getTime()).toBe(firstSignedAt);
  });

  it("5. signed-pdf : public 404 AVANT / 200 %PDF APRÈS ; token bidon -> 404 ; authentifié forOrg 200 owner + 404 cross-org", async () => {
    const { proposalId, token } = await preparedProposal(cookieA, dealAId);

    // AVANT signature : public 404 (pas encore SIGNED).
    const before = await fetch(`${baseUrl}/api/public/proposals/${token}/signed-pdf`);
    expect(before.status).toBe(404);

    // Signer.
    const signRes = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Eve", signerEmail: "eve@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
    });
    expect(signRes.status).toBe(200);

    // APRÈS : public 200 %PDF.
    const after = await fetch(`${baseUrl}/api/public/proposals/${token}/signed-pdf`);
    expect(after.status).toBe(200);
    expect(after.headers.get("content-type")).toContain("application/pdf");
    const buf = Buffer.from(await after.arrayBuffer());
    expect(buf.toString("utf8", 0, 4)).toBe("%PDF");

    // Le PDF public d'une proposition signée est le PDF signé stocké, pas un nouveau rendu.
    const publicPdf = await fetch(`${baseUrl}/api/public/proposals/${token}/pdf`);
    expect(publicPdf.status).toBe(200);
    expect(Buffer.from(await publicPdf.arrayBuffer()).equals(buf)).toBe(true);

    // Token bidon -> 404.
    const bad = await fetch(`${baseUrl}/api/public/proposals/un-token-bidon/signed-pdf`);
    expect(bad.status).toBe(404);

    // Authentifié forOrg : owner 200, cross-org 404.
    const owner = await fetch(`${baseUrl}/api/proposals/${proposalId}/signed-pdf`, { headers: { cookie: cookieA } });
    expect(owner.status).toBe(200);
    expect(owner.headers.get("content-type")).toContain("application/pdf");
    const crossOrg = await fetch(`${baseUrl}/api/proposals/${proposalId}/signed-pdf`, { headers: { cookie: cookieB } });
    expect(crossOrg.status).toBe(404);
  });

  it("6. cert manquant -> 503 gracieux (pas 500/stack ENOENT) ; la passphrase n'apparaît dans aucun message", async () => {
    const { token } = await preparedProposal(cookieA, dealAId);
    const prevPath = process.env.SIGNING_P12_PATH;
    delete process.env.SIGNING_P12_PATH; // cert non configuré -> loadCert (lazy, par sign) lève l'erreur typée.
    try {
      const res = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ signerName: "Frank", signerEmail: "frank@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
      });
      expect(res.status).toBe(503);
      const txt = await res.text();
      expect(res.status).not.toBe(500);
      expect(txt).not.toContain(process.env.SIGNING_P12_PASSPHRASE ?? "nolvi-test-p12");
      expect(txt).not.toMatch(/ENOENT/);
    } finally {
      if (prevPath !== undefined) process.env.SIGNING_P12_PATH = prevPath;
    }
  });

  it("8. rouverte pendant la signature : 409, aucune Signature, proposition restée en brouillon", async () => {
    const { proposalId, token } = await preparedProposal(cookieA, dealAId);
    const contentHash = await contentHashOf(baseUrl, token);
    storage.duringSign = async () => {
      const reopened = await fetch(`${baseUrl}/api/proposals/${proposalId}/reopen`, { method: "POST", headers: { cookie: cookieA } });
      expect(reopened.status).toBe(201);
    };

    const res = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Gil", signerEmail: "gil@client.test", consent: true, contentHash }),
    });

    expect(res.status).toBe(409);
    expect(await basePrisma.signature.count({ where: { proposalId } })).toBe(0);
    const proposal = await basePrisma.proposal.findUnique({ where: { id: proposalId } });
    expect(proposal?.status).toBe("DRAFT");
    expect(await basePrisma.project.count({ where: { proposalId } })).toBe(0);
  });

  it("9. deux signatures simultanées : le PDF stocké est celui de la Signature enregistrée, l'autre est effacé", async () => {
    const { proposalId, token } = await preparedProposal(cookieA, dealAId);
    const contentHash = await contentHashOf(baseUrl, token);
    const sign = (signerName: string): Promise<Response> =>
      fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ signerName, signerEmail: "x@client.test", consent: true, contentHash }),
      });
    // La seconde signature passe entièrement pendant que la première attend après son dépôt.
    storage.duringSign = async () => {
      expect((await sign("Gagnante")).status).toBe(200);
    };

    const loser = await sign("Perdante");

    expect(loser.status).toBe(200);
    expect(((await loser.json()) as { alreadySigned: boolean }).alreadySigned).toBe(true);
    const signatures = await basePrisma.signature.findMany({ where: { proposalId } });
    expect(signatures.map((s) => s.signerName)).toEqual(["Gagnante"]);
    const keys = [...storage.store.keys()].filter((key) => key.startsWith(`proposals/${proposalId}/`));
    expect(keys).toEqual([signatures[0].signedPdfKey]);
    const stored = storage.store.get(keys[0]) as Buffer;
    expect(createHash("sha256").update(stored).digest("hex")).toBe(signatures[0].documentHash);
  });

  it("10. webhooks : proposal.signed et project.created portent l'id de la proposition, jamais le token du lien", async () => {
    const { proposalId, token } = await preparedProposal(cookieA, dealAId);
    emitted.length = 0;
    const res = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Hugo", signerEmail: "hugo@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
    });
    expect(res.status).toBe(200);
    expect(emitted.map((e) => [e.name, e.payload.proposalId])).toEqual([
      ["proposal.signed", proposalId],
      ["project.created", proposalId],
    ]);
    expect(JSON.stringify(emitted)).not.toContain(token);
  });

  it("7. rate-limit : marteler /sign au-delà de 5/min -> au moins une 429", async () => {
    const { token } = await preparedProposal(cookieA, dealAId);
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await fetch(`${baseUrl}/api/public/proposals/${token}/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ signerName: "Spam", signerEmail: "spam@client.test", consent: true, contentHash: await contentHashOf(baseUrl, token) }),
      });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});
