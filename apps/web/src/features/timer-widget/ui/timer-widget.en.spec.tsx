import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TimerState, type CurrentTimerResponse, type TimerDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { TIMER_KEY } from "@/entities/timer/api";
import { TimerWidget } from "./timer-widget";

// Widget chrono du header : l'état inactif et l'état en pause suivent la langue active (I18N-01).

const PAUSED_TIMER: TimerDto = {
  id: "t1",
  state: TimerState.PAUSED,
  projectId: "p1",
  projectTitle: "Site Acme",
  taskId: null,
  taskTitle: null,
  billable: true,
  description: null,
  startedAtDate: "2026-11-20",
  elapsedSeconds: 3600,
  serverNow: "2026-11-20T10:00:00.000Z",
};

function render(timer: TimerDto | null): string {
  const client = new QueryClient();
  client.setQueryData<CurrentTimerResponse>(TIMER_KEY, { timer });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TimerWidget />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("TimerWidget en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("propose de démarrer un chrono à l'état inactif, sans français", () => {
    const html = render(null);
    expect(html).toContain("Start a timer");
    expect(html).not.toContain("Démarrer");
    expect(html).not.toMatch(/[éèàê]/);
  });

  it("affiche l'état en pause et les commandes en anglais", () => {
    const html = render(PAUSED_TIMER);
    expect(html).toContain("Paused");
    expect(html).toContain('aria-label="Resume"');
    expect(html).toContain('aria-label="Stop the timer"');
    expect(html).not.toContain("En pause");
  });

  it("garde les textes français après retour à fr", async () => {
    await i18n.changeLanguage("fr");
    expect(render(null)).toContain("Démarrer un chrono");
    expect(render(PAUSED_TIMER)).toContain("En pause");
  });
});
