import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionRole } from "./use-session-role";

interface HookHarnessState {
  states: unknown[];
  cleanups: Array<(() => void) | void>;
}

const hookState: HookHarnessState = {
  states: [],
  cleanups: [],
};

let hookCursor = 0;
let effectQueue: Array<() => (() => void) | void> = [];

// apps/web teste ses hooks en environnement node (sans DOM ni Testing Library) :
// on rejoue useState/useEffect minimalement pour vérifier les transitions d'état et le cleanup.
vi.mock("react", () => ({
  useState: <T,>(initial: T): [T, (next: T) => void] => {
    const index = hookCursor++;
    if (!(index in hookState.states)) {
      hookState.states[index] = initial;
    }
    const setState = (next: T) => {
      hookState.states[index] = next;
    };
    return [hookState.states[index] as T, setState];
  },
  useEffect: (effect: () => (() => void) | void) => {
    effectQueue.push(effect);
  },
}));

const { useSessionRole } = await import("./use-session-role");

function CallUseSessionRole(): SessionRole {
  return useSessionRole();
}

function renderUseSessionRole() {
  hookState.states = [];
  hookState.cleanups = [];
  hookCursor = 0;
  effectQueue = [];

  const initialResult = CallUseSessionRole();
  for (const effect of effectQueue) {
    hookState.cleanups.push(effect());
  }
  effectQueue = [];

  return {
    initialResult,
    current: (): SessionRole => {
      hookCursor = 0;
      return CallUseSessionRole();
    },
    unmount: () => {
      for (const cleanup of hookState.cleanups) {
        if (typeof cleanup === "function") cleanup();
      }
      hookState.cleanups = [];
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("useSessionRole", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('retourne isViewer: true et isLoading: false quand member.role vaut "viewer"', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ member: { role: "viewer" } }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const hook = renderUseSessionRole();
    expect(hook.initialResult).toEqual({ isViewer: false, isLoading: true });

    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledWith("/api/auth/get-session", {
      credentials: "include",
    });
    expect(hook.current()).toEqual({ isViewer: true, isLoading: false });
  });

  it('retourne isViewer: false et isLoading: false quand member.role vaut "admin"', async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ member: { role: "admin" } }),
      }),
    );

    const hook = renderUseSessionRole();
    await flushMicrotasks();

    expect(hook.current()).toEqual({ isViewer: false, isLoading: false });
  });

  it("retourne isViewer: false et isLoading: false sur une réponse HTTP non-OK (fail-open)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
      }),
    );

    const hook = renderUseSessionRole();
    await flushMicrotasks();

    expect(hook.current()).toEqual({ isViewer: false, isLoading: false });
  });

  it("retourne isViewer: false et isLoading: false si fetch rejette (fail-open sans rejet non géré)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    const hook = renderUseSessionRole();
    await flushMicrotasks();

    expect(hook.current()).toEqual({ isViewer: false, isLoading: false });
  });

  it("ne met pas à jour l'état après démontage avant la résolution du fetch", async () => {
    let resolveFetch!: (value: { ok: boolean; json: () => Promise<unknown> }) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );

    const hook = renderUseSessionRole();
    hook.unmount();

    resolveFetch({
      ok: true,
      json: async () => ({ member: { role: "viewer" } }),
    });
    await flushMicrotasks();

    expect(hook.current()).toEqual({ isViewer: false, isLoading: true });
  });
});
