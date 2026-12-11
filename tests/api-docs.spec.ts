import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Garde du guide de l'API publique (INT-04, T-02.1-32) : le vecteur de test publié dans docs/api/README.md est
// recalculé avec node:crypto. Une valeur documentée fausse, ou un vecteur qui s'écarte de celui épinglé dans
// apps/api/src/webhooks/webhook-signature.spec.ts, fait échouer ce test.
// Lecture du système de fichiers seulement : aucune base, aucun réseau, aucun Docker.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const README = "docs/api/README.md";

// Vecteur épinglé côté API (plan 02.1-03) : le guide doit publier exactement ces valeurs.
const PINNED = {
  secret: "nolvi_test_secret",
  timestamp: "1733568000000",
  event: "deal.created",
  body: '{"event":"deal.created"}',
  legacy: "sha256=d6e2d43b9067465e5d03575bff07c636685721513c12666b8749a8d66deefb69",
  v2: "sha256=786413c677038c42551d865e53c43e79674299460f5ff9aadc982e7109253495",
} as const;

export interface DocumentedVector {
  readonly secret: string;
  readonly timestamp: string;
  readonly event: string;
  readonly body: string;
  readonly legacy: string;
  readonly v2: string;
}

// Corps de la section de niveau 2 « Test vector », jusqu'au titre de niveau 2 suivant.
function vectorSection(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^## Test vector\s*$/.test(line));
  if (start < 0) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^## /.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

function valueOf(section: string, label: string): string | undefined {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^- ${escaped}: \`([^\`\\n]*)\`\\s*$`, "m").exec(section)?.[1];
}

// Lit les six valeurs de la liste fixe de la section « Test vector ». Renvoie null si l'une manque.
export function documentedVector(markdown: string): DocumentedVector | null {
  const section = vectorSection(markdown);
  const secret = valueOf(section, "Secret");
  const timestamp = valueOf(section, "Timestamp");
  const event = valueOf(section, "Event");
  const body = valueOf(section, "Body");
  const legacy = valueOf(section, "X-Nolvi-Signature");
  const v2 = valueOf(section, "X-Nolvi-Signature-V2");
  if (secret === undefined || timestamp === undefined || event === undefined || body === undefined) return null;
  if (legacy === undefined || v2 === undefined) return null;
  return { secret, timestamp, event, body, legacy, v2 };
}

function hmac(secret: string, message: string): string {
  return `sha256=${createHmac("sha256", secret).update(message).digest("hex")}`;
}

// Écarts entre le vecteur documenté et le calcul : chaîne vide si tout concorde.
export function vectorProblems(vector: DocumentedVector): string[] {
  const problems: string[] = [];
  if (vector.legacy !== hmac(vector.secret, vector.body)) problems.push("X-Nolvi-Signature");
  if (vector.v2 !== hmac(vector.secret, `${vector.timestamp}.${vector.event}.${vector.body}`)) problems.push("X-Nolvi-Signature-V2");
  return problems;
}

function readme(): string {
  return readFileSync(resolve(ROOT, README), "utf8").replace(/\r\n/g, "\n");
}

describe("vecteur de signature documenté (sur un extrait en mémoire)", () => {
  const snippet = (v2: string) =>
    [
      "## Test vector",
      "",
      `- Secret: \`${PINNED.secret}\``,
      `- Timestamp: \`${PINNED.timestamp}\``,
      `- Event: \`${PINNED.event}\``,
      `- Body: \`${PINNED.body}\``,
      `- X-Nolvi-Signature: \`${PINNED.legacy}\``,
      `- X-Nolvi-Signature-V2: \`${v2}\``,
      "",
      "## Deprecation",
    ].join("\n");

  it("lit les six valeurs de la liste fixe", () => {
    expect(documentedVector(snippet(PINNED.v2))).toEqual(PINNED);
  });

  it("accepte un vecteur dont les deux signatures sont celles du calcul", () => {
    const vector = documentedVector(snippet(PINNED.v2));

    expect(vector).not.toBeNull();
    expect(vectorProblems(vector as DocumentedVector)).toEqual([]);
  });

  it("signale la signature V2 quand un chiffre est faux", () => {
    const wrong = PINNED.v2.replace(/5$/, "6");
    const vector = documentedVector(snippet(wrong));

    expect(wrong).not.toBe(PINNED.v2);
    expect(vectorProblems(vector as DocumentedVector)).toEqual(["X-Nolvi-Signature-V2"]);
  });

  it("signale la signature V2 quand l'événement documenté est autre que celui signé", () => {
    const vector = { ...PINNED, event: "payment.received" };

    expect(vectorProblems(vector)).toEqual(["X-Nolvi-Signature-V2"]);
  });

  it("signale la signature historique quand la valeur V2 est collée à sa place", () => {
    const vector = { ...PINNED, legacy: PINNED.v2 };

    expect(vectorProblems(vector)).toEqual(["X-Nolvi-Signature"]);
  });

  it("renvoie null quand la section ou une ligne manque", () => {
    expect(documentedVector("## Overview\n\nrien ici")).toBeNull();
    expect(documentedVector(snippet(PINNED.v2).replace(/^- Body:.*$/m, ""))).toBeNull();
  });
});

describe("docs/api/README.md (INT-04)", () => {
  it("existe", () => {
    expect(existsSync(resolve(ROOT, README))).toBe(true);
  });

  it("publie le vecteur épinglé et ses deux signatures recalculées avec node:crypto", () => {
    const vector = documentedVector(readme());

    expect(vector).toEqual(PINNED);
    expect(vectorProblems(vector as DocumentedVector)).toEqual([]);
  });

  it("nomme les en-têtes, l'unité de l'horodatage, la tolérance et la comparaison à temps constant", () => {
    const text = readme();

    expect(text).toContain("X-Nolvi-Signature-V2");
    expect(text).toContain("X-Nolvi-Timestamp");
    expect(text).toMatch(/milliseconds/i);
    expect(text).toMatch(/5[- ]minutes?/i);
    expect(text).toMatch(/constant[- ]time/i);
  });

  it("dit que X-Nolvi-Event est signé et que le vérificateur le reçoit", () => {
    const text = readme();

    expect(text).toContain("X-Nolvi-Event + \".\" + raw body");
    expect(text).toMatch(/<timestamp>\.<event>\.<raw body>/);
    expect(text).toMatch(/verifyNolviSignatureV2\(\s*rawBody, timestamp, event,/);
    expect(text).toMatch(/def verify_nolvi_signature_v2\(raw_body: bytes, timestamp: str, event: str,/);
  });

  it("donne des exemples qui comparent à temps constant sur le corps brut", () => {
    const text = readme();

    expect(text).toContain("timingSafeEqual");
    expect(text).toContain("hmac.compare_digest");
    expect(text).toMatch(/raw body/i);
  });

  it("ne parle pas de clé expirée : une clé n'a pas de date d'expiration, seulement une révocation (LO-02)", () => {
    const spec = readFileSync(resolve(ROOT, "docs/api/openapi.v1.json"), "utf8");

    expect(readme()).not.toMatch(/expired/i);
    expect(spec).not.toMatch(/expired/i);
  });

  it("renvoie à la spec OpenAPI et à sa route", () => {
    const text = readme();

    expect(text).toContain("](openapi.v1.json)");
    expect(text).toContain("/api/v1/openapi.json");
  });

  it("déclare l'ancien en-tête déprécié, conservé au moins jusqu'à la v2.0", () => {
    const text = readme();

    expect(text).toMatch(/deprecated/i);
    expect(text).toContain("v2.0");
  });
});
