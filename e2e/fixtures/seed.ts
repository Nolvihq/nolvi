import type { bootTestApp } from "../../apps/api/src/test-app";

// Jeu de données UAT (D-14) : une agence « Agence UAT » avec trois rôles, un client émissible, un projet issu d'une
// proposition signée (budget + temps approuvé) et des factures dans les états utiles aux parcours. Tout passe par
// l'API réelle (sessions Better Auth, émission, numérotation) ; seules les données hors API (identité légale,
// contacts, temps approuvé) sont posées via Prisma, comme les fixtures vitest de l'API. Données factices uniquement.

type TestApp = Awaited<ReturnType<typeof bootTestApp>>;

export const UAT_PASSWORD = "Sup3r-Secret-Pw!";
export const UAT_SIREN = "552100554";
export const UAT_SIRET = "55210055400005";
// TVA intracommunautaire valide du SIREN UAT (clé 96) : exigée à l'émission sous régime NORMAL (P7 R5).
export const UAT_VAT_NUMBER = "FR96552100554";
export const UAT_ORG_NAME = "Agence UAT";
export const UAT_CONTACT_EMAIL = "contact@agence-uat.test";
export const UAT_CLIENT_NAME = "Client UAT";
export const UAT_CLIENT_EMAIL = "compta@client-uat.test";
export const UAT_PROJECT_TITLE = "Prop UAT";

// Origine du web (trustedOrigins Better Auth) : les requêtes du seed se présentent comme le navigateur.
const ORIGIN = "http://localhost:5173";
const PAST_DUE = "2020-06-01T00:00:00.000Z";
const FUTURE_DUE = "2035-01-01T00:00:00.000Z";
const HOURLY_RATE = "80.00";
const TIME_ENTRIES = [
  { date: "2026-03-02", durationMinutes: 120, description: "Atelier cadrage" },
  { date: "2026-03-03", durationMinutes: 90, description: "Maquettes écran facture" },
];

export type UatRole = "owner" | "member" | "viewer";

export interface UatUser {
  email: string;
  password: string;
  userId: string;
}

export interface UatInvoiceRef {
  id: string;
  number: string;
}

export interface UatSeed {
  orgId: string;
  orgName: string;
  contactEmail: string;
  users: Record<UatRole, UatUser>;
  clientOrgId: string;
  clientName: string;
  clientEmail: string;
  projectId: string;
  projectTitle: string;
  invoices: {
    /** Émise, échue : relance. */
    overdue: UatInvoiceRef;
    /** Émise, échéance future : lien de paiement, rôles, SMTP absent. */
    payable: UatInvoiceRef;
    /** Émise : lien expiré par le harness. */
    expirable: UatInvoiceRef;
  };
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

class SeedError extends Error {}

const MAX_ERROR_BODY = 300;

async function ensureStatus(res: Response, expected: readonly number[], what: string): Promise<void> {
  if (expected.includes(res.status)) return;
  const detail = (await res.text().catch(() => "")).slice(0, MAX_ERROR_BODY);
  throw new SeedError(`Seed UAT : ${what} a répondu ${res.status} ${detail}`);
}

async function signup(app: TestApp, label: string): Promise<UatUser & { cookie: string }> {
  const email = `${label}@agence-uat.test`;
  const res = await fetch(`${app.baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ acceptTerms: true, email, password: UAT_PASSWORD, name: label }),
  });
  await ensureStatus(res, [200, 201], `inscription ${label}`);
  const body = (await res.json()) as { user: { id: string } };
  return { email, password: UAT_PASSWORD, userId: body.user.id, cookie: cookieFrom(res) };
}

async function post(app: TestApp, cookie: string, path: string, body?: unknown, what = path): Promise<unknown> {
  const res = await fetch(`${app.baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin: ORIGIN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await ensureStatus(res, [200, 201], what);
  return res.json().catch(() => ({}));
}

async function seedProject(app: TestApp, cookie: string, orgId: string, clientOrgId: string, ownerId: string) {
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };
  const contact = (await post(app, cookie, "/api/contacts", { name: "Contact projet", email: "projet@client-uat.test" }, "contact projet")) as {
    id: string;
  };
  const deal = (await post(app, cookie, "/api/deals", { title: "Deal UAT", contactId: contact.id, status: "LEAD" }, "deal")) as {
    id: string;
  };
  const proposal = (await post(app, cookie, "/api/proposals", { dealId: deal.id, title: UAT_PROJECT_TITLE, bodyJson: doc }, "proposition")) as {
    id: string;
  };
  await post(app, cookie, `/api/proposals/${proposal.id}/lines`, { description: "Conception", quantity: 1, unitPrice: 100, position: 0 }, "ligne devis");
  const sent = (await post(app, cookie, `/api/proposals/${proposal.id}/send`, undefined, "envoi proposition")) as { token: string };
  const view = await fetch(`${app.baseUrl}/api/public/proposals/${sent.token}`);
  await ensureStatus(view, [200], "lecture du lien public");
  const { contentHash } = (await view.json()) as { contentHash: string };
  const sign = await fetch(`${app.baseUrl}/api/public/proposals/${sent.token}/sign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ signerName: "Bob", signerEmail: "bob@client-uat.test", consent: true, contentHash }),
  });
  await ensureStatus(sign, [200, 201], "signature proposition");

  await app.basePrisma.deal.update({ where: { id: deal.id }, data: { clientOrgId } });
  const project = await app.basePrisma.project.findFirst({ where: { proposalId: proposal.id } });
  if (!project) throw new SeedError("Seed UAT : projet absent après signature");
  await app.basePrisma.project.update({ where: { id: project.id }, data: { hourlyRate: HOURLY_RATE } });
  for (const entry of TIME_ENTRIES) {
    await app.basePrisma.timeEntry.create({
      data: {
        orgId,
        projectId: project.id,
        userId: ownerId,
        date: new Date(`${entry.date}T00:00:00.000Z`),
        durationMinutes: entry.durationMinutes,
        description: entry.description,
        billable: true,
        hourlyRate: HOURLY_RATE,
        status: "APPROVED",
        approvedById: ownerId,
        approvedAt: new Date(),
      },
    });
  }
  return project.id;
}

async function issueInvoice(
  app: TestApp,
  cookie: string,
  clientOrgId: string,
  dueDate: string,
  description: string,
): Promise<UatInvoiceRef> {
  const draft = (await post(
    app,
    cookie,
    "/api/invoices",
    {
      clientOrgId,
      dueDate,
      freeLines: [{ sourceType: "FREE", description, quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 }],
    },
    "brouillon",
  )) as { id: string };
  const issued = (await post(app, cookie, `/api/invoices/${draft.id}/issue`, undefined, "émission")) as {
    id: string;
    invoiceNumber: string | null;
  };
  if (!issued.invoiceNumber) throw new SeedError("Seed UAT : facture émise sans numéro");
  return { id: issued.id, number: issued.invoiceNumber };
}

export async function seedUat(app: TestApp): Promise<UatSeed> {
  const owner = await signup(app, "uat-owner");
  const member = await signup(app, "uat-member");
  const viewer = await signup(app, "uat-viewer");

  const org = (await post(
    app,
    owner.cookie,
    "/api/auth/organization/create",
    { name: UAT_ORG_NAME, slug: `agence-uat-${Date.now()}` },
    "création de l'organisation",
  )) as { id: string };
  await post(app, owner.cookie, "/api/auth/organization/set-active", { organizationId: org.id }, "organisation active");
  await app.auth.api.addMember({
    body: { userId: member.userId, organizationId: org.id, role: "member" },
    headers: new Headers({ cookie: owner.cookie }),
  });
  await app.auth.api.addMember({
    body: { userId: viewer.userId, organizationId: org.id, role: "viewer" as "member" },
    headers: new Headers({ cookie: owner.cookie }),
  });

  await app.basePrisma.organization.update({
    where: { id: org.id },
    data: {
      siret: UAT_SIRET,
      legalStreet: "12 rue de la Paix",
      legalPostalCode: "75002",
      legalCity: "Paris",
      legalCountry: "FR",
      vatNumber: UAT_VAT_NUMBER,
      contactEmail: UAT_CONTACT_EMAIL,
    },
  });
  const client = await app.basePrisma.clientOrg.create({
    data: {
      orgId: org.id,
      name: UAT_CLIENT_NAME,
      siren: UAT_SIREN,
      country: "FR",
      street: "1 avenue des Clients",
      postalCode: "69001",
      city: "Lyon",
    },
  });
  // Un seul contact avec adresse : le destinataire du dialog d'envoi est pré-rempli ; un second sans adresse est ignoré.
  await app.basePrisma.contact.create({
    data: { orgId: org.id, name: "Comptabilité", email: UAT_CLIENT_EMAIL, clientOrgId: client.id },
  });
  await app.basePrisma.contact.create({
    data: { orgId: org.id, name: "Contact sans email", email: "", clientOrgId: client.id },
  });

  const projectId = await seedProject(app, owner.cookie, org.id, client.id, owner.userId);

  const overdue = await issueInvoice(app, owner.cookie, client.id, PAST_DUE, "Maintenance échue");
  const payable = await issueInvoice(app, owner.cookie, client.id, FUTURE_DUE, "Prestation payable");
  const expirable = await issueInvoice(app, owner.cookie, client.id, FUTURE_DUE, "Prestation à lien expirable");

  // Les parcours UAT ne passent pas par l'assistant : sans cette date, la garde d'accès redirigerait chaque
  // owner (org UAT et orgs créées à l'inscription des trois comptes) vers /onboarding. Les textes légaux
  // sont déjà acceptés : chaque signup du seed envoie acceptTerms: true.
  await app.basePrisma.organization.updateMany({
    where: { onboardingCompletedAt: null },
    data: { onboardingCompletedAt: new Date() },
  });

  const pick = ({ email, password, userId }: UatUser): UatUser => ({ email, password, userId });
  return {
    orgId: org.id,
    orgName: UAT_ORG_NAME,
    contactEmail: UAT_CONTACT_EMAIL,
    users: { owner: pick(owner), member: pick(member), viewer: pick(viewer) },
    clientOrgId: client.id,
    clientName: UAT_CLIENT_NAME,
    clientEmail: UAT_CLIENT_EMAIL,
    projectId,
    projectTitle: UAT_PROJECT_TITLE,
    invoices: { overdue, payable, expirable },
  };
}
