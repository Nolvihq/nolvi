import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Gardes statiques du portail (D-16) : origine Caddy dédiée, service compose, ports Caddy paramétrés.
// Lecture de fichiers uniquement : ni Docker, ni réseau.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

interface CaddyNode {
  readonly head: string;
  readonly children: CaddyNode[];
}

// Arbre des blocs du Caddyfile par profondeur d'accolades ; les lignes de commentaire sont ignorées
// pour qu'une accolade dans un commentaire ne décale pas les blocs.
function parseCaddyfile(text: string): CaddyNode[] {
  const root: CaddyNode = { head: "", children: [] };
  const stack: CaddyNode[] = [root];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const current = stack[stack.length - 1];
    if (current === undefined) throw new Error("Caddyfile : accolade fermante en trop");
    if (line === "}") {
      stack.pop();
      continue;
    }
    if (line.endsWith("{")) {
      const node: CaddyNode = { head: line.slice(0, -1).trim(), children: [] };
      current.children.push(node);
      stack.push(node);
      continue;
    }
    current.children.push({ head: line, children: [] });
  }
  if (stack.length !== 1) throw new Error("Caddyfile : accolade non fermée");
  return root.children;
}

const heads = (nodes: readonly CaddyNode[]): string[] => nodes.map((node) => node.head);

function site(sites: readonly CaddyNode[], address: string): CaddyNode {
  const found = sites.find((node) => node.head === address);
  if (found === undefined) throw new Error(`site ${address} absent du Caddyfile`);
  return found;
}

function child(node: CaddyNode, head: string): CaddyNode {
  const found = node.children.find((entry) => entry.head === head);
  if (found === undefined) throw new Error(`${head} absent du bloc ${node.head}`);
  return found;
}

interface ComposeService {
  readonly build?: { readonly context?: string; readonly dockerfile?: string };
  readonly image?: string;
  readonly restart?: string;
  readonly ports?: readonly string[];
  readonly depends_on?: readonly string[] | Record<string, unknown>;
}

interface ComposeFile {
  readonly services: Record<string, ComposeService>;
}

const readCompose = (rel: string): ComposeFile => parse(read(rel)) as ComposeFile;

const dependsOn = (service: ComposeService | undefined): string[] => {
  const value = service?.depends_on;
  if (value === undefined) return [];
  return Array.isArray(value) ? [...value] : Object.keys(value);
};

const CADDY_PORTS = ["${CADDY_HTTP_PORT:-80}:80", "${CADDY_HTTPS_PORT:-443}:443", "${CADDY_PORTAL_PORT:-5174}:5174"];

describe("Caddyfile, origine du portail (D-16)", () => {
  const sites = parseCaddyfile(read("Caddyfile"));

  it("a exactement deux sites, le site principal :80 et le portail :5174", () => {
    expect(heads(sites)).toEqual([":80", ":5174"]);
  });

  it("le portail pose les trois mêmes en-têtes de sécurité que le site principal", () => {
    const main = heads(child(site(sites, ":80"), "header").children);
    const portal = heads(child(site(sites, ":5174"), "header").children);

    expect(main).toEqual(['Referrer-Policy "no-referrer"', 'X-Content-Type-Options "nosniff"', 'X-Frame-Options "DENY"']);
    expect(portal).toEqual(main);
  });

  it("n'envoie que /portal/* à l'API et tout le reste à l'image portail", () => {
    const portal = site(sites, ":5174");
    const handles = portal.children.filter((node) => node.head === "handle" || node.head.startsWith("handle "));

    expect(heads(handles)).toEqual(["handle /portal/*", "handle"]);
    expect(heads(child(portal, "handle /portal/*").children)).toEqual(["reverse_proxy api:3000"]);
    expect(portal.children.at(-1)?.head).toBe("handle");
    expect(heads(child(portal, "handle").children)).toEqual(["reverse_proxy portal:80"]);
  });

  it("n'expose ni /api, ni /mcp, ni /.well-known sur l'origine du portail", () => {
    const flat = (nodes: readonly CaddyNode[]): string[] => nodes.flatMap((node) => [node.head, ...flat(node.children)]);

    for (const head of flat(site(sites, ":5174").children)) {
      expect(head, head).not.toMatch(/\/api|\/mcp|\.well-known/);
    }
  });
});

describe("service portal et ports Caddy des deux compose (D-16)", () => {
  const source = readCompose("docker-compose.yml");
  const release = readCompose("docker-compose.release.yml");

  it("docker-compose.yml construit le portail depuis apps/portal/Dockerfile, sans port publié", () => {
    const portal = source.services.portal;

    expect(portal?.build).toEqual({ context: ".", dockerfile: "apps/portal/Dockerfile" });
    expect(portal?.restart).toBe("unless-stopped");
    expect(portal?.ports).toBeUndefined();
  });

  it("docker-compose.release.yml tire l'image publiée du portail, sans port publié", () => {
    const portal = release.services.portal;

    expect(portal?.image).toBe("ghcr.io/assinscreedfc/kessel-portal:${KESSEL_IMAGE_TAG:-latest}");
    expect(portal?.build).toBeUndefined();
    expect(portal?.restart).toBe("unless-stopped");
    expect(portal?.ports).toBeUndefined();
  });

  it.each([
    ["docker-compose.yml", source],
    ["docker-compose.release.yml", release],
  ])("%s publie les ports Caddy paramétrés et fait dépendre Caddy de api, web et portal", (_name, compose) => {
    const caddy = compose.services.caddy;

    expect(caddy?.ports).toEqual(CADDY_PORTS);
    expect(dependsOn(caddy)).toEqual(expect.arrayContaining(["api", "web", "portal"]));
  });
});

describe("images web et portail (D-15)", () => {
  const instructions = (rel: string): string[] =>
    read(rel)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
  const fromLines = (rel: string): string[] => instructions(rel).filter((line) => line.startsWith("FROM "));
  const NGINX_PINNED = /^FROM nginx:(\d+\.\d+)-alpine AS runtime$/;

  it.each(["apps/web/Dockerfile", "apps/portal/Dockerfile"])("%s construit sur node:22-alpine et tourne sur un nginx x.y-alpine épinglé", (rel) => {
    const froms = fromLines(rel);

    expect(froms).toHaveLength(2);
    expect(froms[0]).toBe("FROM node:22-alpine AS build");
    expect(froms[1]).toMatch(NGINX_PINNED);
    expect(instructions(rel).filter((line) => /nginx:(alpine|latest|stable|mainline)/.test(line))).toEqual([]);
  });

  it("les deux images front tournent sur le même tag nginx", () => {
    const tag = (rel: string): string | undefined => fromLines(rel)[1]?.match(NGINX_PINNED)?.[1];

    expect(tag("apps/web/Dockerfile")).toBeDefined();
    expect(tag("apps/web/Dockerfile")).toBe(tag("apps/portal/Dockerfile"));
  });

  it("l'image web accepte la clé publiable Stripe en argument de build, vide par défaut, avant le build Vite", () => {
    const lines = instructions("apps/web/Dockerfile");
    const arg = lines.indexOf("ARG VITE_STRIPE_PUBLISHABLE_KEY=");
    const env = lines.indexOf("ENV VITE_STRIPE_PUBLISHABLE_KEY=$VITE_STRIPE_PUBLISHABLE_KEY");
    const build = lines.findIndex((line) => line.includes("vite.js build"));
    const runtime = lines.findIndex((line) => line.startsWith("FROM nginx:"));

    expect(arg).toBeGreaterThan(-1);
    expect(env).toBeGreaterThan(arg);
    expect(build).toBeGreaterThan(env);
    expect(runtime).toBeGreaterThan(build);
  });
});
