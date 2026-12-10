import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstanceConfigService } from "../instance/instance-config.service";
// @nolvi/db lit DATABASE_URL à l'import (via InstanceConfigService) ; aucune connexion n'est ouverte ici.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://spec:spec@localhost:5432/spec";
});

import { LegalDocumentsService } from "./legal-documents.service";
import { hasUnfilledPlaceholder } from "./placeholders";

// Garde « pas de texte à trous en production » (audit 2026-12-10). Sans base : la config d'instance est simulée.

function serviceWith(files: { terms: string | null; privacy: string | null }): LegalDocumentsService {
  const config = {
    legalFiles: files,
    legalVersions: { terms: "v1", privacy: "v1" },
    smtpConfigured: false,
    stripeConfigured: false,
    aiConfigured: false,
    processors: Object.fromEntries(
      ["hosting", "smtp", "stripe", "ai"].map((key) => [key, { name: null, role: null, country: null }]),
    ),
  };
  return new LegalDocumentsService({ get: () => config } as unknown as InstanceConfigService);
}

describe("hasUnfilledPlaceholder", () => {
  it.each([
    "Éditeur : [nom de l'opérateur].",
    "Juridiction : [à compléter par l'opérateur].",
    "[à compléter] Contact : [adresse].",
    "Publisher: [operator name].",
    "Court: [to be completed by the operator].",
    "Contact: [contact address] or [address].",
    "Durée : [durée à compléter par l'opérateur].",
  ])("détecte un marqueur dans %s", (text) => {
    expect(hasUnfilledPlaceholder(text)).toBe(true);
  });

  it("laisse passer un crochet qui commence comme un marqueur sans en être un", () => {
    expect(hasUnfilledPlaceholder("Écrire à [adresse e-mail] ou voir [address book].")).toBe(false);
  });

  it("laisse passer un lien Markdown dont le texte ressemble à un marqueur", () => {
    expect(hasUnfilledPlaceholder("Écrire à [adresse de contact](mailto:dpo@example.com).")).toBe(false);
  });

  it("laisse passer un texte rempli et un lien Markdown", () => {
    expect(hasUnfilledPlaceholder("Éditeur : Anis Hammouche. Voir [la page](https://example.com).")).toBe(false);
  });
});

describe("LegalDocumentsService : garde production", () => {
  const initialEnv = process.env.NODE_ENV;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env.NODE_ENV = initialEnv;
    warn.mockRestore();
  });

  it("hors production, sert le modèle à trous tel quel", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const dto = await serviceWith({ terms: null, privacy: null }).get("terms", "fr");

    expect(dto.markdown).toContain("[nom de l'opérateur]");
    expect(dto.isTemplate).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["fr", "terms", "n'a pas encore publié"],
    ["en", "privacy", "has not published"],
  ] as const)("en production, remplace le modèle à trous (%s, %s) par un texte neutre et journalise", async (locale, document, phrase) => {
    vi.stubEnv("NODE_ENV", "production");

    const dto = await serviceWith({ terms: null, privacy: null }).get(document, locale);

    expect(dto.markdown).toContain(phrase);
    expect(hasUnfilledPlaceholder(dto.markdown)).toBe(false);
    expect(dto.isTemplate).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(document);
  });

  it("en production, remplace aussi un fichier d'opérateur qui garde un marqueur", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const dir = await mkdtemp(join(tmpdir(), "nolvi-legal-guard-"));
    try {
      const file = join(dir, "cgu.md");
      await writeFile(file, "# CGU\n\nJuridiction : [à compléter par l'opérateur].\n");

      const dto = await serviceWith({ terms: file, privacy: null }).get("terms", "fr");

      expect(dto.markdown).not.toContain("juridiction");
      expect(dto.markdown).toContain("n'a pas encore publié");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("en production, sert tel quel un fichier d'opérateur complet", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const dir = await mkdtemp(join(tmpdir(), "nolvi-legal-guard-"));
    try {
      const file = join(dir, "cgu.md");
      await writeFile(file, "# CGU\n\nÉditeur : Exemple SAS.\n");

      const dto = await serviceWith({ terms: file, privacy: null }).get("terms", "fr");

      expect(dto.markdown).toContain("Exemple SAS");
      expect(dto.isTemplate).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
