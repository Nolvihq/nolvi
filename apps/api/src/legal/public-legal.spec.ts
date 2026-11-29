import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_LEGAL_VERSION, type LegalDocumentDto, type ProcessorDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";

// GET /api/public/legal/:slug (plan 04-12) : textes légaux publics, sans session. Postgres réel.
// Un seul boot ; les cas changent process.env entre deux requêtes, restauré en afterAll.

const BOOT_TIMEOUT_MS = 180_000;
const TOUCHED_ENV = [
  "LEGAL_TERMS_VERSION",
  "LEGAL_PRIVACY_VERSION",
  "SMTP_HOST",
  "AI_PROVIDER",
  "KESSEL_AI_MODEL",
  "ANTHROPIC_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "PROCESSOR_SMTP_NAME",
  "PROCESSOR_SMTP_COUNTRY",
  "LEGAL_TERMS_FILE",
  "LEGAL_PRIVACY_FILE",
];
const MAX_FILE_BYTES = 200 * 1024;

describe("GET /api/public/legal/:slug", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  const saved = new Map<string, string | undefined>();
  let legalDir = "";

  const read = async (slug: string, language?: string): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await fetch(`${app.baseUrl}/api/public/legal/${slug}`, {
      headers: language ? { "accept-language": language } : {},
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(async () => {
    for (const key of TOUCHED_ENV) saved.set(key, process.env[key]);
    legalDir = await mkdtemp(join(tmpdir(), "kessel-legal-"));
    app = await bootTestApp({
      env: { SMTP_HOST: undefined, AI_PROVIDER: undefined, ANTHROPIC_API_KEY: undefined, STRIPE_SECRET_KEY: undefined, STRIPE_WEBHOOK_SECRET: undefined },
    });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    if (legalDir) await rm(legalDir, { recursive: true, force: true });
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("sert les CGU modèles sans session, avec leur version et la mention de relecture", async () => {
    const { status, body } = await read("cgu");
    const dto = body as unknown as LegalDocumentDto;

    expect(status).toBe(200);
    expect(dto.document).toBe("terms");
    expect(dto.title).toBe("Conditions d'utilisation");
    expect(dto.version).toBe(DEFAULT_LEGAL_VERSION);
    expect(dto.isTemplate).toBe(true);
    expect(dto.processors).toBeNull();
    expect(dto.markdown).toContain("juriste");
  });

  it("sert les CGU modèles en anglais pour une requête en anglais, avec la même version", async () => {
    const french = (await read("cgu")).body as unknown as LegalDocumentDto;
    const { status, body } = await read("cgu", "en-GB,en;q=0.9");
    const dto = body as unknown as LegalDocumentDto;

    expect(status).toBe(200);
    expect(dto.title).toBe("Terms of use");
    expect(dto.isTemplate).toBe(true);
    expect(dto.version).toBe(french.version);
    expect(dto.markdown).toContain("Have a lawyer review it");
    expect(dto.markdown).toContain("not been legally reviewed");
    expect(dto.markdown).not.toContain("juriste");
  });

  it("garde le modèle français pour une langue autre que l'anglais", async () => {
    const { body } = await read("cgu", "de-DE");

    expect(body.title).toBe("Conditions d'utilisation");
  });

  it("la confidentialité en anglais porte le titre, le modèle et les rôles de sous-traitants anglais", async () => {
    const { body } = await read("confidentialite", "en");
    const dto = body as unknown as LegalDocumentDto;

    expect(dto.title).toBe("Privacy policy");
    expect(dto.markdown).toContain("# Privacy policy");
    expect(dto.processors?.[0]).toMatchObject({ key: "hosting", role: "Hosting of the instance" });
  });

  it("répond 404 pour un slug inconnu", async () => {
    const { status } = await read("inconnu");

    expect(status).toBe(404);
  });

  it("suit la version de l'env à chaque requête", async () => {
    process.env.LEGAL_TERMS_VERSION = "2026-12-01";

    const { body } = await read("cgu");

    expect(body.version).toBe("2026-12-01");
  });

  it("la confidentialité porte le seul hébergeur quand aucun service optionnel n'est configuré", async () => {
    const { status, body } = await read("confidentialite");
    const dto = body as unknown as LegalDocumentDto;

    expect(status).toBe(200);
    expect(dto.document).toBe("privacy");
    expect(dto.title).toBe("Politique de confidentialité");
    expect(dto.isTemplate).toBe(true);
    expect(dto.processors?.map((p) => p.key)).toEqual(["hosting"]);
  });

  it("la confidentialité liste les sous-traitants selon la config réelle, dans l'ordre fixe", async () => {
    process.env.AI_PROVIDER = "anthropic";
    process.env.KESSEL_AI_MODEL = "claude-test";
    process.env.ANTHROPIC_API_KEY = "sk-ant-api03-real";
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.PROCESSOR_SMTP_NAME = "Brevo";
    process.env.PROCESSOR_SMTP_COUNTRY = "France";

    const { body } = await read("confidentialite");
    const processors = body.processors as ProcessorDto[];

    expect(processors.map((p) => p.key)).toEqual(["hosting", "smtp", "ai"]);
    expect(processors[1]).toMatchObject({ name: "Brevo", country: "France" });
    expect(processors[2]).toMatchObject({ key: "ai", name: null });
  });

  it("la CGU ne porte pas de bloc sous-traitants même quand des services sont configurés", async () => {
    const { body } = await read("cgu");

    expect(body.processors).toBeNull();
  });

  describe("texte de l'opérateur monté par fichier", () => {
    afterAll(() => {
      delete process.env.LEGAL_TERMS_FILE;
      delete process.env.LEGAL_PRIVACY_FILE;
    });

    const expectUnavailable = async (slug: string, forbidden: string[]): Promise<void> => {
      const res = await fetch(`${app.baseUrl}/api/public/legal/${slug}`);
      const raw = await res.text();

      expect(res.status).toBe(503);
      expect(JSON.parse(raw)).toMatchObject({ code: "LEGAL_DOCUMENT_UNAVAILABLE" });
      for (const fragment of forbidden) expect(raw).not.toContain(fragment);
      expect(raw).not.toContain("# Modèle");
      expect(raw).not.toMatch(/ENOENT|EACCES|stat|open /);
    };

    it("sert le Markdown de l'opérateur, isTemplate faux", async () => {
      const file = join(legalDir, "terms.md");
      await writeFile(file, "# Mes CGU", "utf8");
      process.env.LEGAL_TERMS_FILE = file;

      const { status, body } = await read("cgu");

      expect(status).toBe(200);
      expect(body.markdown).toBe("# Mes CGU");
      expect(body.isTemplate).toBe(false);
    });

    it("relit le fichier à chaque requête", async () => {
      const file = join(legalDir, "terms.md");
      await writeFile(file, "# CGU v2", "utf8");

      const { body } = await read("cgu");

      expect(body.markdown).toBe("# CGU v2");
    });

    it("fichier absent : 503 sans le chemin ni le modèle", async () => {
      const file = join(legalDir, "absent.md");
      process.env.LEGAL_TERMS_FILE = file;

      await expectUnavailable("cgu", [file, legalDir]);
    });

    it("journalise le code d'erreur système (ENOENT), sans le chemin ni le message", async () => {
      const file = join(legalDir, "absent-log.md");
      process.env.LEGAL_TERMS_FILE = file;
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

      await expectUnavailable("cgu", [file, legalDir]);

      const lines = warn.mock.calls.map(([line]) => String(line));
      warn.mockRestore();
      expect(lines).toEqual(["Texte légal indisponible : terms (ENOENT)"]);
    });

    it("fichier de plus de 200 Ko : 503", async () => {
      const file = join(legalDir, "big.md");
      await writeFile(file, "x".repeat(MAX_FILE_BYTES + 1), "utf8");
      process.env.LEGAL_TERMS_FILE = file;

      await expectUnavailable("cgu", [file, legalDir]);
    });

    it("fichier de 200 Ko pile : servi", async () => {
      const file = join(legalDir, "edge.md");
      await writeFile(file, "x".repeat(MAX_FILE_BYTES), "utf8");
      process.env.LEGAL_TERMS_FILE = file;

      const { status } = await read("cgu");

      expect(status).toBe(200);
    });

    it("chemin avec un segment .. : 503, même s'il pointe vers un fichier lisible", async () => {
      const file = join(legalDir, "terms.md");
      await writeFile(file, "# Mes CGU", "utf8");
      // join() normaliserait le `..` : la chaîne est assemblée à la main.
      process.env.LEGAL_TERMS_FILE = `${legalDir}/sub/../terms.md`;

      await expectUnavailable("cgu", [legalDir]);
    });

    it("segment .. avec antislash : 503", async () => {
      process.env.LEGAL_TERMS_FILE = `${legalDir}\\sub\\..\\terms.md`;

      await expectUnavailable("cgu", [legalDir]);
    });

    it("répertoire à la place d'un fichier : 503", async () => {
      process.env.LEGAL_TERMS_FILE = legalDir;

      await expectUnavailable("cgu", [legalDir]);
    });

    it("lien symbolique qui sort du répertoire monté : 503", async (ctx) => {
      const outside = join(legalDir, "..", `kessel-outside-${Date.now()}.md`);
      const mounted = join(legalDir, "mounted");
      await writeFile(outside, "# secret", "utf8");
      const link = join(legalDir, "escape.md");
      try {
        await symlink(outside, link);
      } catch {
        await rm(outside, { force: true });
        ctx.skip();
        return;
      }
      process.env.LEGAL_TERMS_FILE = link;
      try {
        await expectUnavailable("cgu", [legalDir, mounted, "# secret"]);
      } finally {
        await rm(outside, { force: true });
      }
    });

    it("sert le fichier de l'opérateur tel quel pour une requête en anglais (A-B24)", async () => {
      const file = join(legalDir, "terms-en-request.md");
      await writeFile(file, "# Mes CGU en français", "utf8");
      process.env.LEGAL_TERMS_FILE = file;

      const { body } = await read("cgu", "en");

      expect(body.markdown).toBe("# Mes CGU en français");
      expect(body.isTemplate).toBe(false);
      expect(body.title).toBe("Terms of use");
    });

    it("LEGAL_PRIVACY_FILE : le bloc sous-traitants reste généré, jamais lu du fichier", async () => {
      const file = join(legalDir, "privacy.md");
      await writeFile(file, ["# Ma confidentialité", "", "Sous-traitants : aucun."].join("\n"), "utf8");
      process.env.LEGAL_PRIVACY_FILE = file;

      const { body } = await read("confidentialite");

      expect(body.markdown).toContain("Ma confidentialité");
      expect(body.isTemplate).toBe(false);
      expect((body.processors as ProcessorDto[]).map((p) => p.key)).toEqual(["hosting", "smtp", "ai"]);
    });
  });
});
