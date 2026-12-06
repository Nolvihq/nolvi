import { Readable } from "node:stream";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../tests/setup/migrations";
import { generateTestP12 } from "./test-cert";
import { FakeMailer } from "./test-helpers/fake-mailer";

// Helper de boot e2e (FOUND-02/03) — démarre la stack COMPLÈTE sur un Postgres réel :
//   1. conteneur Postgres jetable (Testcontainers, AUCUN mock) ;
//   2. prisma migrate deploy (migrations versionnées, D-11 : crée `organization` — MIROIR FIDÈLE des
//      colonnes canoniques Better Auth — + OrgNote + le FK) PUIS Better Auth migrate (ADDITIF : voit
//      `organization` déjà complète, ne crée QUE les tables manquantes user/session/account/member/
//      invitation/verification). migrate deploy ne supprime aucune table inconnue : l'ordre n'est
//      plus imposé par un push destructif. Un seul espace d'id org : organization.id (Prisma) ===
//      organization.id (Better Auth) === FK OrgNote.orgId.
//   3. import dynamique des modules (auth/db lisent DATABASE_URL à la construction — on la fixe avant) ;
//   4. boot de l'app NestJS sur un port éphémère, exposée par fetch.
//
// TermsGuard (RGPD-03) : tout compte créé par POST /api/auth/sign-up/email avec `acceptTerms: true` (helpers
// `signup` / `signUpVerified`, seed e2e) reçoit son acceptation à la version courante des textes, donc passe
// le guard par défaut. Aucune option ne le désactive. Cas « en attente » : changer LEGAL_TERMS_VERSION dans
// process.env pour la durée du test (relue à chaque requête, restaurée par la spec ; voir terms-guard.spec.ts).
//
// Renvoie l'URL de base + une fonction de teardown déterministe (ferme app + pools + conteneur).

type BootedApp = {
  baseUrl: string;
  // Modules importés dynamiquement (après DATABASE_URL fixée) — réutilisés par les specs.
  forOrg: typeof import("@nolvi/db").forOrg;
  basePrisma: typeof import("@nolvi/db").basePrisma;
  auth: typeof import("@nolvi/auth").auth;
  // Faux mailer injecté à la place du MAILER SMTP/console : inspecter `sent`, forcer `failNext`/`configured`.
  fakeMailer: FakeMailer;
  // Exposé pour les specs qui accèdent au DI NestJS (ex: reset throttler via getStorageToken).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _nestApp: any;
  stop: () => Promise<void>;
};

// RÈGLE : un seul bootTestApp par fichier de spec. @nolvi/auth et @nolvi/db sont mis en cache par
// fichier et stop() ferme leurs pools. Les options figées à l'import de @nolvi/auth
// (requireEmailVerification, limite de débit Better Auth, options du plugin organization) le sont au
// premier import du fichier : `smtp`, `productionAuth` et `allowOrgCreateRoute` imposent donc leur
// propre fichier. Le reste (mode, quotas, captcha, versions) varie par process.env entre deux requêtes
// d'un même boot, avec restauration en afterAll.
export interface BootTestAppOptions {
  // Mode d'inscription (SIGNUP_MODE). Défaut : "open".
  signupMode?: "open" | "closed";
  // Vrai : SMTP_HOST et MAIL_FROM posés (le MAILER reste le FakeMailer). Faux : les deux supprimés.
  smtp?: boolean;
  // Vrai : NODE_ENV = "production" avant l'import de @nolvi/auth (limite de débit Better Auth active).
  productionAuth?: boolean;
  // Clés posées avant les imports dynamiques ; `undefined` supprime la clé. Restaurées par stop().
  env?: Record<string, string | undefined>;
  // Faux : la route de harnais POST /api/auth/organization/create n'est pas installée (spec de production).
  allowOrgCreateRoute?: boolean;
  disableThrottle?: boolean;
  stripeClient?: object;
  // Générateur IA substitué au générateur de production (PROPOSAL_GENERATOR) : seule I/O IA fakée.
  proposalGenerator?: object;
  // Port PA substitué (PA_PORT). Défaut : FakePaAdapter, appliqué dans tous les cas : aucune spec ne joint la PA (D-03).
  paPort?: object;
  // Port d'écoute fixe (UAT Playwright : le proxy Vite vise localhost:3000). Défaut : port éphémère.
  port?: number;
  // Origine publique du web (UAT Playwright) : liens de paiement et baseURL Better Auth. Défaut : http://localhost.
  publicOrigin?: string;
  // Pose un état hérité entre `migrate deploy` et la migration Better Auth (spec de mise à niveau : base au schéma d'une
  // version antérieure de Better Auth, avec ses données). Reçoit l'URL de la base ; appelé une seule fois, avant tout import de @nolvi/auth.
  legacyDatabase?: (databaseUrl: string) => Promise<void>;
}

// Crons de la facturation électronique, arrêtés dans toute app de test : ils tournent chaque minute et
// rendraient les specs non déterministes. Les specs de job appellent run() directement (précédent invoice-export.spec.ts).
const EINVOICE_CRON_NAMES = [
  "einvoice-dispatch",
  "einvoice-poll",
  "einvoice-reconcile",
  "einvoice-collection",
  "refund-dispatch",
  "refund-reconcile",
];

const TEST_SMTP_HOST = "smtp.nolvi.test";
// Joi .email() refuse le TLD .test (liste IANA) : example.com est accepté.
const TEST_MAIL_FROM = "nolvi@example.com";

// Écrit chaque clé (affectation, ou suppression si la valeur est undefined) et renvoie la fonction qui
// restaure les valeurs d'avant. Écriture inconditionnelle : singleFork fait tourner toutes les specs dans
// un seul processus, un `??=` hériterait du mode de la spec précédente (T-04-06).
function overrideEnv(values: Record<string, string | undefined>): () => void {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, previous] of saved) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  };
}

export async function bootTestApp(opts: BootTestAppOptions = {}): Promise<BootedApp> {
  const pg = await startPostgres();

  const restoreEnv = overrideEnv({
    SIGNUP_MODE: opts.signupMode ?? "open",
    SMTP_HOST: opts.smtp ? TEST_SMTP_HOST : undefined,
    MAIL_FROM: opts.smtp ? TEST_MAIL_FROM : undefined,
    NODE_ENV: opts.productionAuth ? "production" : "test",
    ...opts.env,
  });

  // Fixer DATABASE_URL AVANT tout import des modules db/auth (URL lue à la construction du module).
  process.env.DATABASE_URL = pg.uri;
  // Secret de test déterministe (jamais un vrai secret ; CLAUDE.md security).
  process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-not-for-prod-min32-padding";
  // STRIPE_SECRET_KEY requis au boot par ConfigModule (env.validation, SC4). Clé factice de test
  // (jamais un vrai secret) pour que l'AppModule s'instancie en e2e — la prod l'exige toujours.
  process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod";
  // MINIO_ACCESS_KEY et MINIO_SECRET_KEY requis au boot en mode s3 (env.validation). Valeurs factices de test :
  // StorageService est remplacé par un stub, aucune connexion MinIO n'a lieu.
  process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY ?? "test-minio-access";
  process.env.MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY ?? "test-minio-secret-not-for-prod";
  // PORTAL_JWT_SECRET requis au boot par env.validation (Joi min 32 required). Secret de test
  // déterministe (jamais un vrai secret ; CLAUDE.md security) — distinct de BETTER_AUTH_SECRET.
  process.env.PORTAL_JWT_SECRET = process.env.PORTAL_JWT_SECRET ?? "test-portal-secret-32chars-minimum-ok";
  process.env.PORTAL_APP_URL = process.env.PORTAL_APP_URL ?? "http://localhost:5174";
  // WEBHOOK_ENCRYPTION_KEY requis au boot (env.validation, T-5-02). Clé de test déterministe
  // (64 hex chars = 32 bytes 'aa...') — jamais une vraie clé ; uniquement pour les e2e.
  process.env.WEBHOOK_ENCRYPTION_KEY = process.env.WEBHOOK_ENCRYPTION_KEY ?? "a".repeat(64);
  // Secret des liens de paiement (PROD-02) : valeur factice de test, jamais un vrai secret.
  process.env.PAYMENT_LINK_SECRET = process.env.PAYMENT_LINK_SECRET ?? "test-payment-link-secret-min-32-chars-ok";
  process.env.PAYMENT_LINK_KID = process.env.PAYMENT_LINK_KID ?? "v1";
  // baseURL trusted par Better Auth pour les cookies/CSRF en test.
  process.env.BETTER_AUTH_URL = opts.publicOrigin ?? "http://localhost";
  if (opts.publicOrigin) process.env.APP_ORIGIN = opts.publicOrigin;
  // Cert de signature PAdES (DELIV-03) : généré une fois en tmpdir, réutilisé (idempotent).
  // Requis par SigningService — sans lui, POST /sign -> 503. bootTestApp intègre la signature
  // réelle (pas mockée) exactement comme sign-proposal.spec.ts.
  if (!process.env.SIGNING_P12_PATH) {
    const { p12Path, passphrase } = generateTestP12();
    process.env.SIGNING_P12_PATH = p12Path;
    process.env.SIGNING_P12_PASSPHRASE = passphrase;
  }

  // 1. migrate deploy D'ABORD (migrations versionnées, D-11) : crée `organization` (miroir des
  //    colonnes canoniques Better Auth) + OrgNote + FK.
  applyMigrations(pg.uri);
  await opts.legacyDatabase?.(pg.uri);

  // 2. PUIS Better Auth migrate (ADDITIF) : crée user/session/account/member/invitation/verification
  //    ; voit `organization` déjà complète et ne la touche pas (toBeCreated/toBeAdded uniquement).
  //    Import dynamique : ces modules lisent DATABASE_URL à la construction — chargés APRÈS l'env.
  const { auth, runBetterAuthMigrations, closeAuthPool } = await import("@nolvi/auth");
  await runBetterAuthMigrations();

  // 2bis. Reprise D-06, dans l'ordre de migrate-entrypoint.ts (Better Auth puis reprise).
  const { Client } = await import("pg");
  const { grandfatherExistingUsers } = await import("@nolvi/auth");
  const grandfatherClient = new Client({ connectionString: pg.uri });
  await grandfatherClient.connect();
  try {
    await grandfatherExistingUsers(grandfatherClient);
  } finally {
    await grandfatherClient.end();
  }

  const { forOrg, basePrisma, closeDb } = await import("@nolvi/db");

  // 3. Boot NestJS via Test.createTestingModule (comme sign-proposal.spec.ts) pour pouvoir
  //    stubbé StorageService (MinIO indisponible en e2e léger). La signature PAdES reste RÉELLE ;
  //    seul le stockage objet est intercepté en mémoire.
  const { ValidationPipe } = await import("@nestjs/common");
  const { AppModule } = await import("./app.module");
  const { StorageService } = await import("@nolvi/proposals");
  const { STRIPE_CLIENT } = await import("@nolvi/payments");
  const { PA_PORT, FakePaAdapter } = await import("@nolvi/einvoicing");
  const { SchedulerRegistry } = await import("@nestjs/schedule");
  const { MAILER } = await import("./mail/mailer.port");
  const { Test } = await import("@nestjs/testing");
  const { default: Stripe } = await import("stripe");

  // Default e2e Stripe stub — couvre PAY-01/02/03/04 sans appel réseau réel.
  //
  // paymentIntents.create : retourne un PI fake (id + client_secret).
  //   deposit-resilience.spec.ts utilise vi.spyOn pour remplacer create par test (stripeClient option).
  //   D-16 : plus de solde automatique, seuls l'acompte et les liens de facture l'utilisent.
  //
  // paymentIntents.retrieve : retourne un client_secret fake déterministe (PAY-02 getPublicPaymentByToken).
  //
  // webhooks : instance réelle du SDK Stripe (AUCUN appel réseau — constructEvent est purement local :
  //   HMAC-SHA256 sur le payload + tolérance timestamp 5 min). Cela permet aux specs webhook d'utiliser
  //   generateTestHeaderString + constructEvent avec le même secret de test (WEBHOOK_SECRET).
  const stripeForWebhooks = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
  let stubRefundSeq = 0;
  const defaultStripeStub = opts.stripeClient ?? {
    paymentIntents: {
      create: async (_params: unknown) => ({
        id: `pi_test_stub_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        client_secret: `pi_test_stub_secret_${Date.now()}`,
      }),
      retrieve: async (id: string) => ({
        id,
        client_secret: `pi_retrieved_secret_${id}`,
      }),
      // D-17 : annulation des PaymentIntents en attente à la création d'un avoir.
      cancel: async (id: string) => ({ id, status: "canceled" }),
    },
    // Phase 2 remboursement : doublure déterministe, sans réseau (aucun `status` sur paymentIntents.retrieve ci-dessus :
    // les specs de lien de paiement comptent sur isPayablePaymentIntent pour un statut absent).
    refunds: {
      create: async (params: { amount: number; payment_intent: string; metadata?: Record<string, string> }) => ({
        id: `re_test_stub_${++stubRefundSeq}`,
        status: "succeeded",
        amount: params.amount,
        payment_intent: params.payment_intent,
        metadata: params.metadata ?? {},
      }),
      list: async (_params: unknown) => ({ data: [] }),
      retrieve: async (id: string) => ({ id, status: "succeeded", amount: 0, payment_intent: null, metadata: {} }),
      cancel: async (id: string) => ({ id, status: "canceled", amount: 0, payment_intent: null }),
    },
    disputes: { list: async (_params: unknown) => ({ data: [] }) },
    webhooks: stripeForWebhooks.webhooks,
  };

  // Stub MinIO en mémoire (putSignedPdf capture les bytes ; getSignedPdf les restitue).
  // Identical au StorageStub de sign-proposal.spec.ts — seul MinIO est substituée, la crypto reste réelle.
  // PORT-05/06 : putPortalFile + presignedGetObject stubs ajoutés (Phase 8 — MinIO indisponible en test).
  class StorageStub {
    readonly store = new Map<string, Buffer>();
    async onModuleInit(): Promise<void> { /* pas de MinIO en test */ }
    async putSignedPdf(proposalId: string, pdf: Buffer): Promise<string> {
      const key = `proposals/${proposalId}/signed-test.pdf`;
      this.store.set(key, pdf);
      return key;
    }
    async getSignedPdf(key: string): Promise<Buffer> {
      const buf = this.store.get(key);
      if (!buf) throw new Error(`objet absent: ${key}`);
      return buf;
    }
    // INV-07 : stub des PDF de facture (clé invoices/{orgId}/{invoiceId}/invoice.pdf). getInvoicePdf
    // throw si absent -> déclenche le fallback render-on-demand du InvoicePdfService (comme en prod).
    async putInvoicePdf(orgId: string, invoiceId: string, pdf: Buffer): Promise<string> {
      const key = `invoices/${orgId}/${invoiceId}/invoice.pdf`;
      this.store.set(key, pdf);
      return key;
    }
    async getInvoicePdf(key: string): Promise<Buffer> {
      const buf = this.store.get(key);
      if (!buf) throw new Error(`objet absent: ${key}`);
      return buf;
    }
    // FX-03 : stub du PDF Factur-X (clé invoices/{orgId}/{invoiceId}/facturx.pdf), même schéma que invoice.pdf.
    async putFacturxPdf(orgId: string, invoiceId: string, pdf: Buffer): Promise<string> {
      const key = `invoices/${orgId}/${invoiceId}/facturx.pdf`;
      this.store.set(key, pdf);
      return key;
    }
    async getFacturxPdf(key: string): Promise<Buffer> {
      const buf = this.store.get(key);
      if (!buf) throw new Error(`objet absent: ${key}`);
      return buf;
    }
    // Copie figée transmise à la PA (D-10) : même schéma de clé que transmittedPdfKey, lève si absente.
    async putTransmittedPdf(orgId: string, invoiceId: string, transmissionId: string, pdf: Buffer): Promise<string> {
      const key = `invoices/${orgId}/${invoiceId}/transmitted-${transmissionId}.pdf`;
      this.store.set(key, pdf);
      return key;
    }
    async getTransmittedPdf(key: string): Promise<Buffer> {
      const buf = this.store.get(key);
      if (!buf) throw new Error(`objet absent: ${key}`);
      return buf;
    }
    async putPortalFile(
      orgId: string,
      contactId: string,
      fileId: string,
      filename: string,
      data: Buffer,
      _contentType: string,
    ): Promise<string> {
      const key = `portal/${orgId}/${contactId}/${fileId}-${filename}`;
      this.store.set(key, data);
      return key;
    }
    async presignedGetObject(objectKey: string, _ttlSeconds = 300): Promise<string> {
      // Retourne une URL factice déterministe (MinIO indisponible en test). Non loggée.
      return `http://minio.test/nolvi-portal-files/${objectKey}?X-Amz-Expires=300`;
    }
    // Export RGPD (phase 4, plan 16) : lecture d'un fichier du portail par sa clé.
    async getPortalFileStream(objectKey: string): Promise<Readable> {
      const buf = this.store.get(objectKey);
      if (!buf) throw new Error(`objet absent: ${objectKey}`);
      return Readable.from([buf]);
    }
    // Export RGPD (phase 4, plan 13) : le flux est lu en entier dans la Map (accepté en test).
    exportObjectKey(orgId: string, exportId: string): string {
      return `exports/${orgId}/${exportId}.zip`;
    }
    async putExportObject(key: string, stream: Readable): Promise<void> {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }
      this.store.set(key, Buffer.concat(chunks));
    }
    async getExportStream(key: string): Promise<Readable> {
      const buf = this.store.get(key);
      if (!buf) throw new Error(`objet absent: ${key}`);
      return Readable.from([buf]);
    }
    async statObjectSize(key: string): Promise<number> {
      const buf = this.store.get(key);
      if (!buf) throw new Error(`objet absent: ${key}`);
      return buf.length;
    }
    async listObjectKeys(_bucket: "signed" | "portal", prefix: string): Promise<string[]> {
      return [...this.store.keys()].filter((key) => key.startsWith(prefix));
    }
    async removeObjectKeys(_bucket: "signed" | "portal", keys: string[]): Promise<void> {
      for (const key of keys) this.store.delete(key);
    }
  }

  // ThrottlerGuard désactivé UNIQUEMENT si opts.disableThrottle === true (opt-in).
  // Par défaut le throttle reste actif — les specs qui testent le rate-limit (public-proposals
  // test 7) l'exigent. Seules les specs qui seedent > 5 requêtes sign (project-status.spec.ts)
  // doivent passer { disableThrottle: true }.
  const fakeMailer = new FakeMailer();
  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(StorageService)
    .useValue(new StorageStub())
    // Override STRIPE_CLIENT : en e2e on ne fait jamais d'appel réseau Stripe réel.
    // opts.stripeClient permet aux specs de fournir leur propre stub (passing ou failing).
    // Défaut : stub no-op qui lève une erreur (sécurité — force les specs à fournir un stub explicite
    // si elles testent PAY-01, sinon createDeposit retourne depositPending:true sans ligne Payment).
    .overrideProvider(STRIPE_CLIENT)
    .useValue(defaultStripeStub)
    // PROD-06 : aucun SMTP en e2e ; les envois sont capturés par FakeMailer.
    .overrideProvider(MAILER)
    .useValue(fakeMailer)
    // D-03 : le port PA est TOUJOURS remplacé, aucune spec automatisée ne peut joindre SUPER PDP.
    .overrideProvider(PA_PORT)
    .useValue(opts.paPort ?? new FakePaAdapter());

  if (opts.proposalGenerator) {
    const { PROPOSAL_GENERATOR } = await import("@nolvi/ai");
    builder.overrideProvider(PROPOSAL_GENERATOR).useValue(opts.proposalGenerator);
  }

  if (opts.disableThrottle) {
    const { ThrottlerGuard } = await import("@nestjs/throttler");
    builder.overrideGuard(ThrottlerGuard).useValue({ canActivate: () => true });
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
  // Même ValidationPipe global qu'en prod (main.ts).
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  // Même middleware raw-body que main.ts (Pattern 3 RESEARCH.md) : capture req.rawBody = Buffer
  // pour stripe.webhooks.constructEvent dans StripeWebhookController.
  const { default: bodyParser } = await import("body-parser");
  const rawBodyBuffer = (
    req: { headers: Record<string, string | string[] | undefined>; rawBody?: Buffer },
    _res: unknown,
    buffer: Buffer,
  ) => {
    if (req.headers["stripe-signature"]) {
      req.rawBody = buffer;
    }
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use(bodyParser.json({ verify: rawBodyBuffer as any }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use(bodyParser.urlencoded({ verify: rawBodyBuffer as any, extended: true }));

  // ROUTE DE HARNAIS UNIQUEMENT : la création publique d'org est fermée en production (D-10). Ici, les
  // specs gardent leur seconde org par l'appel système de Better Auth (userId de la session, sans
  // en-têtes), qui contourne allowUserToCreateOrganization mais n'active pas l'org créée : on l'active
  // explicitement sur la session, sauf keepCurrentActiveOrganization. Définie dans ce fichier seul,
  // jamais importé par main.ts : aucune surface en production (T-04-05).
  if (opts.allowOrgCreateRoute !== false) {
    const { APIError } = await import("better-auth/api");
    type OrgCreateBody = {
      name?: string;
      slug?: string;
      logo?: string;
      metadata?: Record<string, unknown>;
      keepCurrentActiveOrganization?: boolean;
    };
    app.use(
      "/api/auth/organization/create",
      async (
        req: { method: string; headers: Record<string, string | string[] | undefined>; body?: OrgCreateBody },
        res: { status: (code: number) => { json: (payload: unknown) => void } },
        next: () => void,
      ) => {
        if (req.method !== "POST") return next();
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(name, value);
          else if (value) headers.set(name, value.join(", "));
        }
        try {
          const session = await auth.api.getSession({ headers });
          if (!session) return res.status(401).json({ message: "Unauthorized" });
          const body = req.body ?? {};
          const organization = await auth.api.createOrganization({
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            body: { name: body.name, slug: body.slug, logo: body.logo, metadata: body.metadata, userId: session.user.id } as any,
          });
          if (body.keepCurrentActiveOrganization !== true) {
            await auth.api.setActiveOrganization({ body: { organizationId: organization.id }, headers });
          }
          return res.status(200).json(organization);
        } catch (error) {
          if (error instanceof APIError) {
            return res.status(Number(error.statusCode)).json(error.body ?? { message: error.message });
          }
          throw error;
        }
      },
    );
  }

  await app.listen(opts.port ?? 0); // port éphémère par défaut
  // Arrêt des crons d'e-invoicing (garde doesExist : sans effet tant que les jobs n'existent pas).
  const schedulerRegistry = app.get(SchedulerRegistry);
  for (const name of EINVOICE_CRON_NAMES) {
    if (schedulerRegistry.doesExist("cron", name)) schedulerRegistry.getCronJob(name).stop();
  }
  const server = app.getHttpServer();
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 3000;
  const baseUrl = `http://localhost:${port}`;

  return {
    baseUrl,
    forOrg,
    basePrisma,
    auth,
    fakeMailer,
    _nestApp: app,
    stop: async () => {
      try {
        await app.close();
        await closeDb();
        await closeAuthPool();
        await pg.stop();
      } finally {
        restoreEnv();
      }
    },
  };
}
