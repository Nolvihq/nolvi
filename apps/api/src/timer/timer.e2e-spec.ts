import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  TIMER_ERRORS,
  TimerState,
  type CurrentTimerResponse,
  type StartTimerResultDto,
  type StopTimerResultDto,
  type TimeEntryViewDto,
  type TimerDto,
} from "@kessel/shared";
import { bootTestApp } from "../test-app";
import {
  addMember,
  seedProject,
  setActive,
  signIn,
  signup,
  type SignedUp,
  type TestApp,
} from "../test-helpers/time-fixtures";

// e2e API du chrono persisté (TIME-02, D-01..D-03, D-05) — Postgres RÉEL, sessions RÉELLES
// owner / member / viewer, AUCUN mock. Le serveur est la source de vérité (synchro à la reconnexion).

const CREATE_ORG = "/api/auth/organization/create";
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000000";
const SECONDS_BEFORE_NOW = 120;
const MS_PER_SECOND = 1000;
const PAUSE_OBSERVATION_MS = 1100;
const OVER_24H_SECONDS = 90_000;
const MAX_ENTRY_MINUTES = 1440;

describe("e2e timer (TIME-02 — real Postgres, real sessions)", () => {
  let app: TestApp;
  let orgId: string;
  let project1: string;
  let project2: string;
  let owner: SignedUp;
  let member: SignedUp;
  let viewer: SignedUp;

  const url = (path: string) => `${app.baseUrl}${path}`;

  function call(cookie: string, method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(url(path), {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function current(cookie: string): Promise<CurrentTimerResponse> {
    const res = await call(cookie, "GET", "/api/timer/current");
    expect(res.status).toBe(200);
    return (await res.json()) as CurrentTimerResponse;
  }

  async function start(cookie: string, projectId: string): Promise<StartTimerResultDto> {
    const res = await call(cookie, "POST", "/api/timer/start", { projectId });
    expect(res.status).toBe(201);
    return (await res.json()) as StartTimerResultDto;
  }

  const timerCount = (userId: string) => app.basePrisma.timerSession.count({ where: { userId } });
  const entryCount = (userId: string) => app.basePrisma.timeEntry.count({ where: { userId } });

  beforeAll(async () => {
    app = await bootTestApp();

    owner = await signup(app, "timer-owner");
    const createRes = await call(owner.cookie, "POST", CREATE_ORG, {
      name: "TimerOrg",
      slug: `timer-org-${Date.now()}`,
    });
    expect([200, 201]).toContain(createRes.status);
    orgId = ((await createRes.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    project1 = await seedProject(app, owner.cookie);
    project2 = await seedProject(app, owner.cookie);

    member = await signup(app, "timer-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);

    viewer = await signup(app, "timer-viewer");
    await addMember(app, owner.cookie, orgId, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, orgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  beforeEach(async () => {
    await app.basePrisma.timerSession.deleteMany({});
  });

  describe("enveloppe et démarrage", () => {
    it("GET /current sans chrono -> 200 exactement {timer:null}", async () => {
      const res = await call(owner.cookie, "GET", "/api/timer/current");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('{"timer":null}');
    });

    it("POST /start -> 201 RUNNING avec titre de projet et billable par défaut", async () => {
      const body = await start(owner.cookie, project1);
      expect(body.timer.state).toBe(TimerState.RUNNING);
      expect(body.timer.projectId).toBe(project1);
      expect(body.timer.projectTitle).toBeTruthy();
      expect(body.timer.billable).toBe(true);
      expect(body.stopped).toBeNull();
    });

    it("POST /start : projectId invalide -> 400, uuid inconnu -> 404, aucun chrono créé", async () => {
      const bad = await call(owner.cookie, "POST", "/api/timer/start", { projectId: "x" });
      expect(bad.status).toBe(400);

      const unknown = await call(owner.cookie, "POST", "/api/timer/start", { projectId: UNKNOWN_UUID });
      expect(unknown.status).toBe(404);
      expect(((await unknown.json()) as { message: string }).message).toBe(TIMER_ERRORS.PROJECT_NOT_FOUND);

      expect(await timerCount(owner.userId)).toBe(0);
    });

    it("userId du corps ignoré : le chrono appartient à la session (T-05-32)", async () => {
      const res = await call(member.cookie, "POST", "/api/timer/start", {
        projectId: project1,
        userId: owner.userId,
      });
      expect(res.status).toBe(201);
      expect(await timerCount(owner.userId)).toBe(0);
      expect(await timerCount(member.userId)).toBe(1);
    });
  });

  describe("reconnexion (le serveur fait foi)", () => {
    it("nouvelle session du même utilisateur : même chrono, écoulé calculé par le serveur", async () => {
      const started = await start(owner.cookie, project1);

      const freshCookie = await signIn(app, owner.email, owner.password);
      await setActive(app, freshCookie, orgId);
      const sameTimer = (await current(freshCookie)).timer;
      expect(sameTimer?.id).toBe(started.timer.id);

      await app.basePrisma.timerSession.updateMany({
        where: { userId: owner.userId },
        data: { segmentStartedAt: new Date(Date.now() - SECONDS_BEFORE_NOW * MS_PER_SECOND) },
      });
      const later = (await current(freshCookie)).timer;
      expect(later?.elapsedSeconds).toBeGreaterThanOrEqual(SECONDS_BEFORE_NOW);
    });
  });

  describe("cycle pause / reprise / arrêt", () => {
    it("pause fige l'écoulé, resume repasse RUNNING", async () => {
      await start(owner.cookie, project1);

      const paused = await call(owner.cookie, "POST", "/api/timer/pause");
      expect(paused.status).toBe(200);
      expect(((await paused.json()) as TimerDto).state).toBe(TimerState.PAUSED);

      const first = (await current(owner.cookie)).timer;
      await new Promise((resolve) => setTimeout(resolve, PAUSE_OBSERVATION_MS));
      const second = (await current(owner.cookie)).timer;
      expect(second?.state).toBe(TimerState.PAUSED);
      expect(second?.elapsedSeconds).toBe(first?.elapsedSeconds);

      const resumed = await call(owner.cookie, "POST", "/api/timer/resume");
      expect(resumed.status).toBe(200);
      expect(((await resumed.json()) as TimerDto).state).toBe(TimerState.RUNNING);
    });

    it("stop -> 200 {entry DRAFT, truncated:false}, chrono supprimé, saisie listée", async () => {
      await start(owner.cookie, project1);
      const entriesBefore = await entryCount(owner.userId);

      const res = await call(owner.cookie, "POST", "/api/timer/stop");
      expect(res.status).toBe(200);
      const body = (await res.json()) as StopTimerResultDto;
      expect(body.truncated).toBe(false);
      expect(body.entry.status).toBe("DRAFT");
      expect(body.entry.durationMinutes).toBeGreaterThanOrEqual(1);
      expect(body.entry.description).toBeNull();

      expect((await current(owner.cookie)).timer).toBeNull();
      expect(await entryCount(owner.userId)).toBe(entriesBefore + 1);

      const listRes = await call(owner.cookie, "GET", "/api/time-entries");
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as TimeEntryViewDto[];
      expect(list.map((e) => e.id)).toContain(body.entry.id);
    });

    it("start pendant un chrono : arrête le précédent (saisie créée), une seule ligne TimerSession", async () => {
      await start(owner.cookie, project1);

      const second = await start(owner.cookie, project2);
      expect(second.stopped?.entry.projectId).toBe(project1);
      expect(second.timer.projectId).toBe(project2);
      expect(await timerCount(owner.userId)).toBe(1);
    });

    it("chrono > 24 h : stop -> truncated:true et durationMinutes 1440", async () => {
      await start(owner.cookie, project1);
      await call(owner.cookie, "POST", "/api/timer/pause");
      await app.basePrisma.timerSession.updateMany({
        where: { userId: owner.userId },
        data: { accumulatedSeconds: OVER_24H_SECONDS },
      });

      const res = await call(owner.cookie, "POST", "/api/timer/stop");
      expect(res.status).toBe(200);
      const body = (await res.json()) as StopTimerResultDto;
      expect(body.truncated).toBe(true);
      expect(body.entry.durationMinutes).toBe(MAX_ENTRY_MINUTES);
    });

    it("stop sans chrono -> 404 NO_ACTIVE", async () => {
      const res = await call(owner.cookie, "POST", "/api/timer/stop");
      expect(res.status).toBe(404);
      expect(((await res.json()) as { message: string }).message).toBe(TIMER_ERRORS.NO_ACTIVE);
    });
  });

  describe("concurrence", () => {
    it("deux stop simultanés : un seul 200, l'autre 409|404, exactement une nouvelle saisie", async () => {
      await start(owner.cookie, project1);
      const entriesBefore = await entryCount(owner.userId);

      const [a, b] = await Promise.all([
        call(owner.cookie, "POST", "/api/timer/stop"),
        call(owner.cookie, "POST", "/api/timer/stop"),
      ]);
      const statuses = [a.status, b.status].sort((x, y) => x - y);
      expect(statuses[0]).toBe(200);
      expect([404, 409]).toContain(statuses[1]);

      expect(await entryCount(owner.userId)).toBe(entriesBefore + 1);
      expect(await timerCount(owner.userId)).toBe(0);
    });
  });

  describe("rôles et isolation", () => {
    it("viewer : POST /start -> 403 (aucun chrono), GET /current -> 200 {timer:null}", async () => {
      const res = await call(viewer.cookie, "POST", "/api/timer/start", { projectId: project1 });
      expect(res.status).toBe(403);
      expect(await timerCount(viewer.userId)).toBe(0);

      const cur = await call(viewer.cookie, "GET", "/api/timer/current");
      expect(cur.status).toBe(200);
      expect(await cur.text()).toBe('{"timer":null}');
    });

    it("member B ne voit pas le chrono de A, ne peut pas l'arrêter, le chrono de A reste intact", async () => {
      const started = await start(owner.cookie, project1);

      expect((await current(member.cookie)).timer).toBeNull();

      const stopRes = await call(member.cookie, "POST", "/api/timer/stop");
      expect(stopRes.status).toBe(404);

      const ownerTimer = (await current(owner.cookie)).timer;
      expect(ownerTimer?.id).toBe(started.timer.id);
      expect(ownerTimer?.state).toBe(TimerState.RUNNING);
    });

    it("sans session -> 401", async () => {
      const res = await fetch(url("/api/timer/current"));
      expect(res.status).toBe(401);
    });
  });

  it("réponses sans champ de taux (T-05-36)", async () => {
    const started = await start(owner.cookie, project1);
    expect(JSON.stringify(started)).not.toContain("costRate");
    const stop = await call(owner.cookie, "POST", "/api/timer/stop");
    expect(JSON.stringify(await stop.json())).not.toContain("costRate");
  });
});
