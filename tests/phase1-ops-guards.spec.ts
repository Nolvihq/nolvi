import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Gardes statiques de la phase 1 : CI Factur-X bloquante (PROD-04) et contenu opérateur d'UPGRADE.md (PROD-02, PROD-03).
// Aucune base, aucun réseau : on lit les fichiers tels qu'ils seront exécutés ou publiés.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

/** Extrait le bloc d'un job (de `  <nom>:` au job suivant de même indentation). */
function jobBlock(workflow: string, job: string): string {
  const start = workflow.search(new RegExp(`^  ${job}:\\s*$`, "m"));
  expect(start, `job ${job} absent de ci.yml`).toBeGreaterThanOrEqual(0);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:\s*$/m);
  return next < 0 ? rest : rest.slice(0, next);
}

describe("CI Factur-X (PROD-04)", () => {
  const ci = read(".github/workflows/ci.yml");

  it("se déclenche à chaque push sur main et sur chaque pull request", () => {
    const on = ci.slice(ci.search(/^on:/m), ci.search(/^permissions:/m));
    expect(on).toMatch(/push:\s*\n\s*branches:\s*\[main\]/);
    expect(on).toMatch(/pull_request:/);
  });

  it("le job facturx-conformance construit l'image et lance pytest dedans, sans pouvoir être masqué", () => {
    // Les commentaires YAML citent « || true » pour l'interdire : on ne contrôle que les lignes de configuration.
    const job = jobBlock(ci, "facturx-conformance")
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    expect(job).toContain("docker build -t kessel-facturx:ci services/facturx");
    expect(job).toMatch(/kessel-facturx:ci uv run pytest/);
    expect(job).not.toMatch(/continue-on-error:\s*true/);
    expect(job).not.toMatch(/\|\|\s*true/);
  });

  it("l'image Factur-X embarque veraPDF vérifié par empreinte et le schematron EN16931", () => {
    const dockerfile = read("services/facturx/Dockerfile");
    expect(dockerfile).toMatch(/verapdf/i);
    expect(dockerfile).toMatch(/sha256/i);
    expect(read("services/facturx/pyproject.toml")).toMatch(/saxonche/i);
  });

  it("le job api-tests joue la chaîne de migrations et la garde anti push de schéma", () => {
    const job = jobBlock(ci, "api-tests");
    expect(job).toContain("migrate deploy");
    expect(job).toMatch(/vitest run --root apps\/api\s*$/m);
  });
});

describe("UPGRADE.md (PROD-02, PROD-03)", () => {
  const upgrade = read("UPGRADE.md");

  it("impose une sauvegarde pg_dump avant la mise à jour, avec la commande de restauration", () => {
    expect(upgrade).toMatch(/pg_dump .*-Fc/);
    expect(upgrade).toContain("pg_restore");
  });

  it("décrit la baseline automatique et le refus sans écriture (code 2) d'une base divergente", () => {
    expect(upgrade).toContain("_prisma_migrations");
    expect(upgrade).toMatch(/exits with code 2, without writing anything/);
  });

  it("documente les variables de secret versionné et de SMTP, et la rotation sans casser les liens", () => {
    for (const variable of ["PAYMENT_LINK_SECRET", "PAYMENT_LINK_KID", "PAYMENT_LINK_SECRET_PREVIOUS", "SMTP_HOST", "MAIL_FROM"]) {
      expect(upgrade, variable).toContain(variable);
    }
    expect(upgrade).toMatch(/Links that were already sent stay valid/);
  });

  it("ne recommande jamais la synchronisation directe du schéma", () => {
    expect(upgrade).not.toMatch(/prisma\s+d[b]\s+pu[s]h/);
  });
});
