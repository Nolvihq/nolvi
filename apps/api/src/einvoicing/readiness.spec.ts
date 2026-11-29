import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import type { EInvoicingReadinessDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import {
  ISSUABLE_SIREN,
  ISSUABLE_VAT_NUMBER,
  createIssuableClient,
  seedIssuableIdentity,
} from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de l'état de préparation à la facturation électronique (EINV-07, D-11, D-12, D-13) : Postgres réel, faux
// adaptateur du harnais. Les états sont posés par basePrisma, la lecture est celle de l'API.

const CREATE_ORG = "/api/auth/organization/create";
const READINESS = "/api/einvoicing/readiness";

interface TestOrg {
  orgId: string;
  cookie: string;
}

type TransmissionStatus =
  | "PENDING"
  | "SUBMITTING"
  | "SUBMITTED"
  | "DEPOSITED"
  | "REJECTED"
  | "REFUSED"
  | "FAILED"
  | "NOT_APPLICABLE";

interface SeedTransmission {
  status: TransmissionStatus;
  lifecycleCode?: string;
  reasonCode?: string;
  lastEventAt?: Date;
  number?: string;
  // Événements PA_LIFECYCLE conservés (codes de cycle de vie).
  lifecycleEvents?: string[];
}

describe("état de préparation à la facturation électronique (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let sequence = 0;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const get = (cookie: string): Promise<Response> => fetch(`${app.baseUrl}${READINESS}`, { headers: { cookie } });
  const readinessOf = async (org: TestOrg): Promise<EInvoicingReadinessDto> => {
    const res = await get(org.cookie);
    expect(res.status).toBe(200);
    return (await res.json()) as EInvoicingReadinessDto;
  };

  async function newOrg(label: string, options: { vatNumber?: boolean } = {}): Promise<TestOrg> {
    const owner = await signup(app, label);
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        name: label,
        slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    if (options.vatNumber === false) {
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { vatNumber: null } });
    }
    return { orgId, cookie: owner.cookie };
  }

  // Pose une facture émise et sa transmission directement en base : le relevé et l'envoi sont couverts ailleurs.
  async function seedTransmission(org: TestOrg, seed: SeedTransmission): Promise<string> {
    sequence += 1;
    const invoice = await app.basePrisma.invoice.create({
      data: {
        orgId: org.orgId,
        status: "ISSUED",
        invoiceNumber: seed.number ?? `FA-2026-${String(sequence).padStart(4, "0")}`,
        issuedAt: new Date(),
      },
    });
    const transmission = await app.basePrisma.invoiceTransmission.create({
      data: {
        orgId: org.orgId,
        invoiceId: invoice.id,
        status: seed.status,
        lifecycleCode: seed.lifecycleCode ?? null,
        reasonCode: seed.reasonCode ?? null,
        lastEventAt: seed.lastEventAt ?? null,
      },
    });
    for (const code of seed.lifecycleEvents ?? []) {
      await app.basePrisma.invoiceTransmissionEvent.create({
        data: {
          orgId: org.orgId,
          transmissionId: transmission.id,
          kind: "PA_LIFECYCLE",
          lifecycleCode: code,
          paEventId: `pa-${transmission.id}-${code}`,
          occurredAt: new Date(),
        },
      });
    }
    return invoice.id;
  }

  // Avoir posé en base contre une facture d'origine (la création complète est couverte par les specs d'avoir).
  async function seedCreditNote(org: TestOrg, correctedInvoiceId: string, status: "ISSUED" | "DRAFT"): Promise<void> {
    sequence += 1;
    await app.basePrisma.invoice.create({
      data: {
        orgId: org.orgId,
        docType: "CREDIT_NOTE",
        status,
        correctedInvoiceId,
        invoiceNumber: status === "DRAFT" ? null : `AV-2026-${String(sequence).padStart(4, "0")}`,
        issuedAt: status === "DRAFT" ? null : new Date(),
      },
    });
  }

  const connectWith = (
    org: TestOrg,
    data: { status: "ACTIVE" | "BLOCKED" | "DISCONNECTED"; env?: string; lastTestOk?: boolean | null },
  ) =>
    app.basePrisma.eInvoiceConnection.create({
      data: {
        orgId: org.orgId,
        status: data.status,
        env: data.env ?? null,
        companySiren: ISSUABLE_SIREN,
        lastTestAt: new Date("2026-11-20T10:00:00.000Z"),
        lastTestOk: data.lastTestOk ?? null,
      },
    });

  beforeAll(async () => {
    app = await bootTestApp({ paPort: fake, disableThrottle: true });
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("bloc identité légale", () => {
    it("tracer : un vendeur NORMAL sans numéro de TVA est à faire, puis fait une fois le numéro posé", async () => {
      // Arrange
      const org = await newOrg("ReadyLegal", { vatNumber: false });

      // Act
      const before = await readinessOf(org);
      await app.basePrisma.organization.update({ where: { id: org.orgId }, data: { vatNumber: ISSUABLE_VAT_NUMBER } });
      const after = await readinessOf(org);

      // Assert
      expect(before.legal.state).toBe("todo");
      expect(before.legal.missing).toEqual(
        expect.arrayContaining([expect.objectContaining({ scope: "seller", field: "vatNumber" })]),
      );
      expect(after.legal).toEqual({ state: "done", missing: [] });
    });
  });

  describe("bloc connexion", () => {
    it("sans connexion : état none, pas prête", async () => {
      const org = await newOrg("ReadyNoConn");

      const body = await readinessOf(org);

      expect(body.connection).toEqual({
        state: "none",
        provider: null,
        env: null,
        lastTestAt: null,
        lastTestOk: null,
        ready: false,
      });
      expect(body.overall).toBe("todo");
    });

    it("connexion bac à sable : à faire, même testée avec succès (A-07)", async () => {
      const org = await newOrg("ReadySandbox");
      await connectWith(org, { status: "ACTIVE", env: "sandbox", lastTestOk: true });

      const body = await readinessOf(org);

      expect(body.connection).toMatchObject({ state: "connected", env: "sandbox", lastTestOk: true, ready: false });
      expect(body.connection.lastTestAt).toBe("2026-11-20T10:00:00.000Z");
      expect(body.overall).toBe("todo");
    });

    it("production avec dernier test échoué : à faire", async () => {
      const org = await newOrg("ReadyFailedTest");
      await connectWith(org, { status: "ACTIVE", env: "production", lastTestOk: false });

      const body = await readinessOf(org);

      expect(body.connection).toMatchObject({ state: "connected", env: "production", lastTestOk: false, ready: false });
      expect(body.overall).toBe("todo");
    });

    it("connexion bloquée : état blocked, pas prête", async () => {
      const org = await newOrg("ReadyBlocked");
      await connectWith(org, { status: "BLOCKED", env: "production", lastTestOk: false });

      const body = await readinessOf(org);

      expect(body.connection).toMatchObject({ state: "blocked", ready: false });
    });
  });

  describe("bloc factures", () => {
    it("compte cinq groupes disjoints : un 212 conservé après un 205 est encaissé, pas suivi", async () => {
      const org = await newOrg("ReadyCounts");
      await seedTransmission(org, { status: "PENDING" });
      await seedTransmission(org, { status: "SUBMITTING" });
      await seedTransmission(org, { status: "SUBMITTED", lifecycleCode: "201" });
      await seedTransmission(org, { status: "DEPOSITED", lifecycleCode: "202" });
      // 212 stocké puis 205 tardif : lifecycleCode vaut 205, l'encaissement se lit sur l'événement.
      await seedTransmission(org, { status: "DEPOSITED", lifecycleCode: "205", lifecycleEvents: ["212", "205"] });
      await seedTransmission(org, { status: "SUBMITTED", lifecycleCode: "212", lifecycleEvents: ["212"] });
      await seedTransmission(org, { status: "REJECTED" });
      await seedTransmission(org, { status: "REFUSED", lifecycleCode: "210" });
      await seedTransmission(org, { status: "FAILED", reasonCode: "PRECHECK" });
      await seedTransmission(org, { status: "NOT_APPLICABLE", reasonCode: "PRIVATE_BUYER" });

      const { invoices } = await readinessOf(org);

      expect(invoices.counts).toEqual({ waiting: 2, tracked: 2, collected: 2, rejected: 2, failed: 1 });
      expect(invoices.total).toBe(9);
    });

    it("renvoie les trois erreurs les plus récentes, la plus récente d'abord, sans motif ni code brut", async () => {
      const org = await newOrg("ReadyErrors");
      const day = (d: number) => new Date(`2026-11-${String(d).padStart(2, "0")}T09:00:00.000Z`);
      await seedTransmission(org, { status: "FAILED", reasonCode: "PRECHECK", lastEventAt: day(1), number: "FA-OLD-1" });
      await seedTransmission(org, { status: "REJECTED", lastEventAt: day(5), number: "FA-NEW-5" });
      await seedTransmission(org, { status: "REFUSED", lifecycleCode: "210", lastEventAt: day(3), number: "FA-MID-3" });
      await seedTransmission(org, {
        status: "FAILED",
        reasonCode: "RETRIES_EXHAUSTED",
        lastEventAt: day(4),
        number: "FA-MID-4",
      });
      await seedTransmission(org, { status: "SUBMITTED", lastEventAt: day(9), number: "FA-OK-9" });
      await app.basePrisma.invoiceTransmission.updateMany({
        where: { orgId: org.orgId, status: "REJECTED" },
        data: { paReason: "motif-confidentiel-de-la-pa", paInvoiceId: "pa-id-interne" },
      });

      const body = await readinessOf(org);

      expect(body.invoices.latestErrors.map((e) => e.invoiceNumber)).toEqual(["FA-NEW-5", "FA-MID-4", "FA-MID-3"]);
      expect(body.invoices.latestErrors[0]).toMatchObject({
        badge: { status: "REJECTED", connectionBlocked: true },
        at: day(5).toISOString(),
      });
      const raw = JSON.stringify(body);
      expect(raw).not.toContain("motif-confidentiel-de-la-pa");
      expect(raw).not.toContain("pa-id-interne");
    });
  });

  describe("facture en erreur corrigée par un avoir (WR-04)", () => {
    it("un avoir émis sort la facture des compteurs d'erreur et des erreurs récentes, pas du total ; un avoir brouillon ne la sort pas", async () => {
      const org = await newOrg("ReadyCorrected");
      const corrected = await seedTransmission(org, { status: "REJECTED", number: "FA-CORRIGEE" });
      const failedCorrected = await seedTransmission(org, { status: "FAILED", reasonCode: "FILE_ALTERED" });
      const stillDraft = await seedTransmission(org, { status: "FAILED", reasonCode: "PRECHECK", number: "FA-AVOIR-BROUILLON" });
      await seedCreditNote(org, corrected, "ISSUED");
      await seedCreditNote(org, failedCorrected, "ISSUED");
      await seedCreditNote(org, stillDraft, "DRAFT");

      const { invoices } = await readinessOf(org);

      expect(invoices.counts).toMatchObject({ rejected: 0, failed: 1 });
      expect(invoices.total).toBe(3);
      expect(invoices.latestErrors.map((e) => e.invoiceNumber)).toEqual(["FA-AVOIR-BROUILLON"]);
    });

    it("le verdict revient à prêt une fois la seule facture en erreur corrigée par un avoir", async () => {
      const org = await newOrg("ReadyAfterCredit");
      await connectWith(org, { status: "ACTIVE", env: "production", lastTestOk: true });
      const rejected = await seedTransmission(org, { status: "REJECTED" });
      expect((await readinessOf(org)).overall).toBe("todo");

      await seedCreditNote(org, rejected, "ISSUED");

      expect((await readinessOf(org)).overall).toBe("ready");
    });
  });

  describe("bloc clients", () => {
    it("compte les clients français sans SIREN (FRA, France, vide) et les entités publiques, pas les étrangers", async () => {
      const org = await newOrg("ReadyClients");
      const base = { street: null, postalCode: null, city: null };
      await createIssuableClient(app, org.orgId, { ...base, name: "Fra", country: "FRA", siren: null });
      await createIssuableClient(app, org.orgId, { ...base, name: "France", country: "France", siren: "  " });
      await createIssuableClient(app, org.orgId, { ...base, name: "Vide", country: "", siren: null });
      await createIssuableClient(app, org.orgId, { ...base, name: "Allemand", country: "DE", siren: null });
      await createIssuableClient(app, org.orgId, { ...base, name: "AvecSiren", country: "FR", siren: ISSUABLE_SIREN });
      await createIssuableClient(app, org.orgId, {
        ...base,
        name: "Mairie",
        country: "FR",
        siren: null,
        isPublicEntity: true,
      });

      const { clients } = await readinessOf(org);

      expect(clients).toEqual({ frenchWithoutSiren: 3, publicEntities: 1 });
    });
  });

  describe("verdict", () => {
    it("tout est fait : identité complète, production testée, aucune erreur de facture : prêt", async () => {
      const org = await newOrg("ReadyAll");
      await connectWith(org, { status: "ACTIVE", env: "production", lastTestOk: true });
      await seedTransmission(org, { status: "SUBMITTED", lifecycleCode: "201" });
      await seedTransmission(org, { status: "DEPOSITED", lifecycleEvents: ["212"] });

      const body = await readinessOf(org);

      expect(body.legal.state).toBe("done");
      expect(body.connection.ready).toBe(true);
      expect(body.overall).toBe("ready");
    });

    it("un client français sans SIREN empêche le verdict prêt, comme le bloc clients affiché (WR-04)", async () => {
      const org = await newOrg("ReadyClientNoSiren");
      await connectWith(org, { status: "ACTIVE", env: "production", lastTestOk: true });
      await createIssuableClient(app, org.orgId, { name: "Sans SIREN", country: "FR", siren: null });

      const body = await readinessOf(org);

      expect(body.clients.frenchWithoutSiren).toBe(1);
      expect(body.overall).toBe("todo");
    });

    it("une facture rejetée, refusée ou en échec empêche le verdict prêt", async () => {
      const org = await newOrg("ReadyOneError");
      await connectWith(org, { status: "ACTIVE", env: "production", lastTestOk: true });
      await seedTransmission(org, { status: "REFUSED", lifecycleCode: "210" });

      const body = await readinessOf(org);

      expect(body.connection.ready).toBe(true);
      expect(body.overall).toBe("todo");
    });
  });

  describe("contrôle d'accès et isolation (D-12)", () => {
    async function memberOf(org: TestOrg, role: "member" | "viewer"): Promise<string> {
      const user = await signup(app, `Ready${role}`);
      await addMember(app, org.cookie, org.orgId, user.userId, role);
      await setActive(app, user.cookie, org.orgId);
      return user.cookie;
    }

    it.each(["member", "viewer"] as const)("un %s reçoit 403 sans aucune donnée", async (role) => {
      const org = await newOrg(`ReadyRbac${role}`);
      await seedTransmission(org, { status: "FAILED", reasonCode: "PRECHECK", number: "FA-SECRET-1" });
      const cookie = await memberOf(org, role);

      const res = await get(cookie);

      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("FA-SECRET-1");
    });

    it("une requête sans session reçoit 401", async () => {
      const res = await fetch(`${app.baseUrl}${READINESS}`);

      expect(res.status).toBe(401);
    });

    it("l'owner de l'org B ne voit rien de la connexion, des transmissions ni des clients de l'org A", async () => {
      const orgA = await newOrg("ReadyIsoA");
      const orgB = await newOrg("ReadyIsoB", { vatNumber: false });
      await connectWith(orgA, { status: "ACTIVE", env: "production", lastTestOk: true });
      await seedTransmission(orgA, { status: "FAILED", reasonCode: "PRECHECK", number: "FA-ORG-A" });
      await seedTransmission(orgA, { status: "DEPOSITED", lifecycleEvents: ["212"] });
      await createIssuableClient(app, orgA.orgId, { name: "ClientA", siren: null, country: "FRA" });

      const a = await readinessOf(orgA);
      const b = await readinessOf(orgB);

      expect(a.connection.state).toBe("connected");
      expect(a.invoices.total).toBe(2);
      expect(a.clients.frenchWithoutSiren).toBe(1);
      expect(b.connection.state).toBe("none");
      expect(b.invoices).toEqual({
        total: 0,
        counts: { waiting: 0, tracked: 0, collected: 0, rejected: 0, failed: 0 },
        latestErrors: [],
      });
      expect(b.clients).toEqual({ frenchWithoutSiren: 0, publicEntities: 0 });
      expect(JSON.stringify(b)).not.toContain("FA-ORG-A");
    });
  });
});
