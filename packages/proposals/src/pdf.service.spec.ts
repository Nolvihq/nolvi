import { afterEach, describe, expect, it, vi } from "vitest";

// Puppeteer simulé : on mesure combien de pages sont ouvertes en même temps, sans lancer de Chromium.
const state = vi.hoisted(() => ({
  open: 0,
  peak: 0,
  launches: 0,
  failNextLaunch: false,
  disconnect: undefined as (() => void) | undefined,
}));

vi.mock("puppeteer", () => ({
  default: {
    launch: async () => {
      state.launches += 1;
      if (state.failNextLaunch) {
        state.failNextLaunch = false;
        throw new Error("chromium absent");
      }
      return {
        on: (event: string, listener: () => void) => {
          if (event === "disconnected") state.disconnect = listener;
        },
        newPage: async () => {
          state.open += 1;
          state.peak = Math.max(state.peak, state.open);
          return {
            setContent: async () => undefined,
            pdf: async () => {
              await new Promise((resolve) => setTimeout(resolve, 5));
              return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
            },
            close: async () => {
              state.open -= 1;
            },
          };
        },
        close: async () => undefined,
      };
    },
  },
}));

import { PdfService } from "./pdf.service";

function resetState(): void {
  state.open = 0;
  state.peak = 0;
  state.launches = 0;
  state.failNextLaunch = false;
  state.disconnect = undefined;
}

async function peakFor(env: string | undefined, renders: number): Promise<number> {
  if (env === undefined) delete process.env.PDF_MAX_CONCURRENCY;
  else process.env.PDF_MAX_CONCURRENCY = env;
  resetState();
  const service = new PdfService();
  const pdfs = await Promise.all(Array.from({ length: renders }, () => service.renderHtmlPdf("<p>x</p>")));
  expect(pdfs.every((pdf) => pdf.subarray(0, 4).toString() === "%PDF")).toBe(true);
  return state.peak;
}

describe("PdfService : rendus simultanés bornés", () => {
  afterEach(() => {
    delete process.env.PDF_MAX_CONCURRENCY;
  });

  it("deux pages au plus par défaut", async () => {
    expect(await peakFor(undefined, 6)).toBe(2);
  });

  it("respecte PDF_MAX_CONCURRENCY", async () => {
    expect(await peakFor("1", 4)).toBe(1);
    expect(await peakFor("3", 6)).toBe(3);
  });
});

describe("PdfService : Chromium lancé au premier rendu", () => {
  it("ne lance pas Chromium tant qu'aucun PDF n'est demandé", async () => {
    resetState();
    const service = new PdfService();
    await service.onModuleDestroy();
    expect(state.launches).toBe(0);
  });

  it("un seul lancement pour une rafale de rendus, réutilisé ensuite", async () => {
    resetState();
    const service = new PdfService();
    await Promise.all(Array.from({ length: 5 }, () => service.renderHtmlPdf("<p>x</p>")));
    await service.renderHtmlPdf("<p>y</p>");
    expect(state.launches).toBe(1);
  });

  it("relance Chromium au rendu suivant si le premier lancement a échoué", async () => {
    resetState();
    state.failNextLaunch = true;
    const service = new PdfService();
    await expect(service.renderHtmlPdf("<p>x</p>")).rejects.toThrow("chromium absent");
    const pdf = await service.renderHtmlPdf("<p>x</p>");
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(state.launches).toBe(2);
  });

  it("relance Chromium au rendu suivant s'il s'est arrêté (plantage, arrêt du processus)", async () => {
    resetState();
    const service = new PdfService();
    await service.renderHtmlPdf("<p>x</p>");
    state.disconnect?.();
    await service.renderHtmlPdf("<p>y</p>");
    expect(state.launches).toBe(2);
  });
});
