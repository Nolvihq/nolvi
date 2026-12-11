import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Source unique des noms et des règles de contenu des artefacts de release sans Docker.
//
//   node scripts/release-artefacts-check.mjs name <composant> <version>
//       Affiche le nom du tarball (nolvi-api-X.Y.Z-linux-x64.tar.gz, nolvi-web-X.Y.Z.tar.gz...), rien d'autre.
//   node scripts/release-artefacts-check.mjs sums <dossier>
//       Écrit SHA256SUMS (une ligne par *.tar.gz, triée par nom, format sha256sum).
//   node scripts/release-artefacts-check.mjs check <version> <dossier> [composant...]
//       Vérifie SHA256SUMS et le contenu de chaque tarball (listing GNU tar) ; code 1 et liste des problèmes sinon.
//       Seuls des chemins et des noms sont affichés, jamais le contenu d'un fichier.
//   node scripts/release-artefacts-check.mjs lockcheck <arbre-api-préparé> <pnpm-lock.yaml>
//       Vérifie que l'arbre de pnpm deploy n'installe que des paquets du lockfile, à la même intégrité.
//
// SHA-256 par lecture en flux avec node:crypto (jamais un outil shell) : même résultat sous Linux et Git Bash.
// Les fonctions pures sont testées par tests/release-artefacts.spec.ts.

export const COMPONENTS = ["api", "web", "portal", "facturx"];

// Plancher de taille (octets) d'un tarball : un artefact plus petit est vide ou tronqué.
const MIB = 1024 * 1024;
const KIB = 1024;
export const SIZE_FLOORS = { api: 10 * MIB, web: 50 * KIB, portal: 50 * KIB, facturx: 10 * KIB };

const SUMS_FILE = "SHA256SUMS";
const VERSION_PLACEHOLDER = "${NOLVI_VERSION}";
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
// Un fichier de clé ou de certificat n'a rien à faire hors de node_modules (les paquets en embarquent de test).
const KEY_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".crt", ".jks"];
// Fichiers d'identifiants (registre npm, netrc, clés SSH) : refusés hors d'un paquet tiers, comme les clés.
const CREDENTIAL_FILES = [".npmrc", ".netrc", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"];
const PRIVATE_SEGMENTS = ["private", ".planning", "_nlnet-grant", "_funding-ecosystem", ".claude", "graphify-out"];
// Séparateurs que GNU tar écrit entre un lien et sa cible : un nom qui les contient rend le listing ambigu.
const LINK_SEPARATORS = [" -> ", " link to "];
const HASH_CHUNK_BYTES = 1024 * 1024;
const LISTING_MAX_BYTES = 512 * MIB;

function assertComponent(component) {
  if (!COMPONENTS.includes(component)) {
    throw new Error(`Composant inconnu : "${component}" (attendus : ${COMPONENTS.join(", ")})`);
  }
}

function assertVersion(version, allowPlaceholder) {
  if (allowPlaceholder && version === VERSION_PLACEHOLDER) return;
  if (!VERSION_PATTERN.test(String(version))) {
    throw new Error(`Version refusée : "${version}" (attendu X.Y.Z)`);
  }
}

/** Nom du tarball d'un composant ; accepte le marqueur ${NOLVI_VERSION} (guide opérateur). */
export function artefactFileName(component, version) {
  assertComponent(component);
  assertVersion(version, true);
  return component === "api" ? `nolvi-api-${version}-linux-x64.tar.gz` : `nolvi-${component}-${version}.tar.gz`;
}

/** Dossier racine unique du tarball (le même que le nom sans extension, sans la plateforme). */
export function topDir(component, version) {
  assertComponent(component);
  assertVersion(version, false);
  return `nolvi-${component}-${version}`;
}

const LISTING_LINE =
  /^([-dlhcbps])([-rwxsStT]{9})\s+(\S+)\s+([\d,]+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::\d{2})?\s(.*)$/;
const TYPES = { "-": "file", d: "dir", l: "symlink", h: "hardlink" };

/** Lit un listing `tar --numeric-owner -tvzf` GNU. Une ligne illisible lève une erreur (jamais ignorée). */
export function parseTarListing(text) {
  const entries = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const match = LISTING_LINE.exec(line);
    if (!match) throw new Error(`ligne de listing illisible : ${line}`);
    const [, kind, perms, owner, size, , , rest] = match;
    const entry = {
      type: TYPES[kind] ?? "special",
      mode: `${kind}${perms}`,
      owner,
      size: Number(size.split(",")[0]),
      path: rest,
    };
    const separator = kind === "l" ? " -> " : kind === "h" ? " link to " : null;
    if (separator && rest.includes(separator)) {
      const cut = rest.indexOf(separator);
      entry.path = rest.slice(0, cut);
      entry.target = rest.slice(cut + separator.length);
    }
    // Un séparateur en trop (dans le nom ou la cible) empêche de savoir où finit le chemin : refusé, jamais deviné.
    if (LINK_SEPARATORS.some((sep) => rest.split(sep).length > (sep === separator ? 2 : 1))) entry.ambiguous = true;
    if (entry.type === "dir") entry.path = entry.path.replace(/\/+$/, "");
    entries.push(entry);
  }
  return entries;
}

// Motif de chemin relatif : `*` remplace un morceau de nom de dossier ou de fichier (jamais une barre oblique).
function patternRegExp(pattern, anyDepthBelow = false) {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]+");
  return new RegExp(`^${source}${anyDepthBelow ? "(/|$)" : "$"}`);
}

const DB_PACKAGE = "node_modules/.pnpm/@nolvi+db@*/node_modules/@nolvi/db";

// Règles propres à chaque composant, en données : entrées requises (chemin relatif au dossier racine), premiers
// niveaux autorisés et motifs interdits. Un motif interdit porte soit un chemin relatif (pattern), soit un nom de
// dossier refusé à toute profondeur (segment).
const RULES = {
  api: {
    required: [
      { pattern: "start.sh", type: "file", exec: true },
      { pattern: "package.json", type: "file" },
      { pattern: "dist/main.js", type: "file" },
      { pattern: "dist/migrate.js", type: "file" },
      { pattern: "dist/cli.js", type: "file" },
      { pattern: "node_modules/@nolvi/db", type: "symlink" },
      { pattern: "node_modules/.pnpm/@prisma+client@*/node_modules/.prisma/client/default.js", type: "file" },
      { pattern: "node_modules/.pnpm/prisma@*/node_modules/prisma/build/index.js", type: "file" },
      {
        pattern: "node_modules/.pnpm/@prisma+engines@*/node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x",
        type: "file",
      },
      { pattern: `${DB_PACKAGE}/prisma.config.ts`, type: "file" },
      { pattern: `${DB_PACKAGE}/prisma/schema.prisma`, type: "file" },
      { pattern: `${DB_PACKAGE}/prisma/migrations/migration_lock.toml`, type: "file" },
      { pattern: `${DB_PACKAGE}/prisma/baseline/migrations.txt`, type: "file" },
      { pattern: `${DB_PACKAGE}/prisma/baseline/v1.2.schema.prisma`, type: "file" },
    ],
    // Dossiers dont au moins une entrée est requise (catalogues i18n lus à côté du bundle).
    requiredPrefixes: ["dist/fr/", "dist/en/"],
    allowedTop: ["start.sh", "package.json", "dist", "node_modules"],
    // Outils de développement seulement. typescript, vite, esbuild, react et @tiptap entrent par les dépendances de
    // production de la racine et les peers : ils ne sont pas dans cette liste.
    forbidden: [
      "nx",
      "@nx+*",
      "vitest",
      "@vitest+*",
      "eslint",
      "@eslint+*",
      "playwright",
      "@playwright+*",
      "prettier",
      "testcontainers",
      "@testcontainers+*",
    ].map((name) => ({
      pattern: `node_modules/.pnpm/${name}@*`,
      why: `arbre de développement (${name.replace("+*", "/*").replace("+", "/")}) livré`,
    })),
  },
  // Racine statique de l'image nginx (build Vite) : le 50x.html de la page nginx par défaut n'en fait pas partie.
  web: {
    required: [
      { pattern: "index.html", type: "file" },
      { pattern: "assets/*.js", type: "file" },
    ],
    requiredPrefixes: [],
    // Sortie de Vite sans dossier public/ : un nouveau fichier de premier niveau doit être ajouté ici sciemment.
    allowedTop: ["index.html", "assets"],
    forbidden: [{ pattern: "50x.html", why: "page nginx par défaut livrée" }],
  },
  portal: {
    required: [
      { pattern: "index.html", type: "file" },
      { pattern: "assets/*.js", type: "file" },
    ],
    requiredPrefixes: [],
    // Sortie de Vite sans dossier public/ : un nouveau fichier de premier niveau doit être ajouté ici sciemment.
    allowedTop: ["index.html", "assets"],
    forbidden: [{ pattern: "50x.html", why: "page nginx par défaut livrée" }],
  },
  // Source du service Factur-X de HEAD sans tests ni environnement local : les données (schematron, XSD) viennent de
  // la roue factur-x et les polices de apt.
  facturx: {
    required: [
      { pattern: "app/main.py", type: "file" },
      { pattern: "app/templates/invoice.html.j2", type: "file" },
      { pattern: "pyproject.toml", type: "file" },
      { pattern: "uv.lock", type: "file" },
      { pattern: ".python-version", type: "file" },
    ],
    requiredPrefixes: [],
    allowedTop: ["app", "pyproject.toml", "uv.lock", ".python-version"],
    forbidden: [
      { pattern: "tests", why: "dossier de tests livré" },
      { pattern: ".venv", why: "environnement virtuel livré" },
      { segment: "__pycache__", why: "cache Python livré" },
    ],
  },
};

const isAbsolutePath = (p) => p.startsWith("/") || /^[A-Za-z]:/.test(p);

// Position des bits spéciaux dans la chaîne de droits ("-rwsr-xr-x") : setuid, setgid, sticky, écriture pour tous.
const MODE_SETUID = 3;
const MODE_SETGID = 6;
const MODE_OTHER_WRITE = 8;
const MODE_STICKY = 9;

// Les règles de clés et de dossiers privés valent aussi dans node_modules pour les paquets du dépôt (@nolvi/*,
// copiés par pnpm deploy) : seuls les paquets tiers, qui embarquent des certificats de test, en sont exemptés.
function isThirdPartyPath(segments) {
  return segments.includes("node_modules") && !segments.some((segment) => segment.startsWith("@nolvi+") || segment === "@nolvi");
}

// Règles communes à toutes les entrées d'un tarball : retourne les problèmes d'UNE entrée.
function commonProblems(entry, top) {
  const problems = [];
  const path = entry.path;
  if (isAbsolutePath(path)) return [`chemin absolu : ${path}`];
  if (path.split("/").includes("..")) return [`segment ".." dans le chemin : ${path}`];
  if (path !== top && !path.startsWith(`${top}/`)) return [`entrée hors de ${top}/ : ${path}`];
  // "top/./p" ou "top//p" s'extraient en "top/p" : sous cette forme, le contrôle des liens ne reconnaîtrait pas p.
  if (path.split("/").some((segment) => segment === "." || segment === "")) {
    return [`segment "." ou vide dans le chemin : ${path}`];
  }

  if (entry.ambiguous) return [`nom contenant " -> " ou " link to " (listing ambigu) : ${path}`];
  if (entry.owner !== "0/0") problems.push(`propriétaire ${entry.owner} (attendu 0/0) : ${path}`);
  if (entry.type === "special") problems.push(`type d'entrée refusé (périphérique, fifo) : ${path}`);
  const mode = entry.mode ?? "";
  if (/[sS]/.test(mode[MODE_SETUID] ?? "") || /[sS]/.test(mode[MODE_SETGID] ?? "") || /[tT]/.test(mode[MODE_STICKY] ?? "")) {
    problems.push(`bit setuid, setgid ou sticky : ${path}`);
  }
  // Un lien symbolique affiche toujours lrwxrwxrwx : ses droits ne comptent pas.
  if (entry.type !== "symlink" && mode[MODE_OTHER_WRITE] === "w") problems.push(`écriture pour tous : ${path}`);
  if (entry.type === "symlink" || entry.type === "hardlink") {
    const target = entry.target ?? "";
    // Un lien dur désigne un chemin de l'archive ; un lien symbolique, un chemin relatif à son dossier.
    const resolved = entry.type === "symlink" ? posix.normalize(posix.join(posix.dirname(path), target)) : posix.normalize(target);
    const inside = resolved === top || resolved.startsWith(`${top}/`);
    if (target === "" || isAbsolutePath(target) || !inside) {
      problems.push(`lien ${entry.type === "symlink" ? "symbolique" : "dur"} absolu ou hors de ${top}/ : ${path} -> ${target}`);
    }
  }

  const rel = path === top ? "" : path.slice(top.length + 1);
  const segments = rel === "" ? [] : rel.split("/");
  const base = segments.at(-1) ?? "";
  if (segments.includes(".git")) problems.push(`segment .git : ${path}`);
  if (base.startsWith(".env") && !base.endsWith(".example")) problems.push(`fichier .env* refusé : ${path}`);

  if (!isThirdPartyPath(segments)) {
    if (entry.type !== "dir" && KEY_EXTENSIONS.some((ext) => base.toLowerCase().endsWith(ext))) {
      problems.push(`fichier de clé ou certificat hors d'un paquet tiers : ${path}`);
    }
    if (entry.type !== "dir" && CREDENTIAL_FILES.includes(base)) {
      problems.push(`fichier d'identifiants hors d'un paquet tiers : ${path}`);
    }
    const privateSegment = segments.find((segment) => PRIVATE_SEGMENTS.includes(segment));
    if (privateSegment) problems.push(`dossier privé ${privateSegment} : ${path}`);
  }
  return problems;
}

// Le contrôle des liens est lexical : il ne voit pas qu'un dossier du chemin est lui-même un lien. "top/p -> ." puis
// "top/p/q -> .." semblent rester dans top/ mais q pointe au-dessus du dossier d'extraction. On refuse donc toute
// entrée, et toute cible de lien, qui passe par un lien symbolique de l'archive avant son dernier segment.
// Comparaison sans casse : extraite sous macOS ou Windows, "top/A" et "top/a" sont le même chemin.
// Un lien dur vers un lien symbolique crée un second lien symbolique (tar ne déréférence pas) : refusé.
function linkTraversalProblems(entries) {
  const key = (path) => path.toLowerCase();
  const symlinks = new Set(entries.filter((entry) => entry.type === "symlink").map((entry) => key(entry.path)));
  if (symlinks.size === 0) return [];
  const throughSymlink = (segments) => {
    for (let i = 1; i < segments.length; i += 1) {
      if (symlinks.has(key(segments.slice(0, i).join("/")))) return true;
    }
    return false;
  };
  const problems = [];
  for (const entry of entries) {
    if (entry.ambiguous) continue;
    if (entry.type === "hardlink" && symlinks.has(key(posix.normalize(entry.target ?? "")))) {
      problems.push(`lien dur vers un lien symbolique de l'archive : ${entry.path} -> ${entry.target}`);
      continue;
    }
    if (throughSymlink(entry.path.split("/"))) {
      problems.push(`chemin passant par un lien symbolique de l'archive : ${entry.path}`);
      continue;
    }
    if (entry.type !== "symlink" && entry.type !== "hardlink") continue;
    // Parcours de la cible segment par segment depuis le dossier du lien (lien dur : depuis la racine de l'archive).
    const walked = entry.type === "symlink" ? posix.dirname(entry.path).split("/") : [];
    const segments = (entry.target ?? "").split("/").filter((segment) => segment !== "" && segment !== ".");
    for (const [index, segment] of segments.entries()) {
      if (segment === "..") walked.pop();
      else walked.push(segment);
      const isLast = index === segments.length - 1;
      if (!isLast && symlinks.has(key(walked.join("/")))) {
        problems.push(`cible de lien passant par un lien symbolique de l'archive : ${entry.path} -> ${entry.target}`);
        break;
      }
    }
  }
  return problems;
}

/** Problèmes d'un listing de tarball (liste vide = conforme). Ne lit aucun fichier. */
export function checkEntries(component, version, entries) {
  const top = topDir(component, version);
  const rules = RULES[component];
  const problems = [];
  const relatives = [];

  problems.push(...linkTraversalProblems(entries));
  for (const entry of entries) {
    problems.push(...commonProblems(entry, top));
    if (entry.path.startsWith(`${top}/`) && !isAbsolutePath(entry.path) && !entry.path.split("/").includes("..")) {
      relatives.push({ entry, rel: entry.path.slice(top.length + 1) });
    }
  }

  for (const required of rules.required) {
    const matcher = patternRegExp(required.pattern);
    const found = relatives.filter(({ rel }) => matcher.test(rel));
    const good = found.filter(({ entry }) => entry.type === required.type);
    if (good.length === 0) {
      problems.push(`entrée requise absente (${required.type === "symlink" ? "lien symbolique" : "fichier"}) : ${required.pattern}`);
    } else if (required.exec && !good.some(({ entry }) => entry.mode[3] === "x")) {
      problems.push(`${required.pattern} sans bit d'exécution`);
    }
  }
  for (const prefix of rules.requiredPrefixes) {
    if (!relatives.some(({ rel }) => rel.startsWith(prefix))) problems.push(`entrée requise absente : ${prefix}`);
  }

  if (rules.allowedTop) {
    const unexpected = new Set(
      relatives.map(({ rel }) => rel.split("/")[0]).filter((name) => name !== "" && !rules.allowedTop.includes(name)),
    );
    for (const name of unexpected) {
      problems.push(`entrée de premier niveau inattendue : ${name} (autorisés : ${rules.allowedTop.join(", ")})`);
    }
  }
  for (const { pattern, segment, why } of rules.forbidden) {
    const matcher = pattern === undefined ? null : patternRegExp(pattern, true);
    const hit = relatives.find(({ rel }) => (matcher ? matcher.test(rel) : rel.split("/").includes(segment)));
    if (hit) problems.push(`${why} : ${hit.entry.path}`);
  }
  return problems;
}

/** SHA-256 hexadécimal d'un fichier, lu par blocs. */
export function sha256File(path) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

const tarballsIn = (dir) => readdirSync(dir).filter((name) => name.endsWith(".tar.gz")).sort();

/** Écrit SHA256SUMS dans `dir` (une ligne par *.tar.gz, triée par nom) et retourne son texte. */
export function writeChecksums(dir) {
  const text = tarballsIn(dir)
    .map((name) => `${sha256File(join(dir, name))}  ${name}\n`)
    .join("");
  writeFileSync(join(dir, SUMS_FILE), text);
  return text;
}

/**
 * Problèmes d'un dossier d'artefacts : SHA256SUMS présent et exact, un tarball attendu par composant, rien d'autre.
 * Les planchers de taille et le contenu des tarballs se vérifient à part (CLI check).
 */
export function verifyArtefactDir(version, dir, components) {
  const problems = [];
  const expected = components.map((component) => artefactFileName(component, version));
  const sumsPath = join(dir, SUMS_FILE);
  const present = existsSync(dir) ? readdirSync(dir) : [];

  for (const name of expected) {
    if (!present.includes(name)) problems.push(`tarball attendu absent : ${name}`);
  }
  for (const name of present) {
    if (name !== SUMS_FILE && !expected.includes(name)) problems.push(`fichier inattendu dans le dossier : ${name}`);
  }

  if (!present.includes(SUMS_FILE)) {
    problems.push(`${SUMS_FILE} absent`);
    return problems;
  }
  const listed = new Map();
  for (const line of readFileSync(sumsPath, "utf8").split("\n")) {
    if (line === "") continue;
    const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
    if (!match) {
      problems.push(`${SUMS_FILE} : ligne mal formée`);
      continue;
    }
    listed.set(match[2], match[1]);
  }
  for (const [name, hash] of listed) {
    if (!present.includes(name)) {
      problems.push(`${SUMS_FILE} : ligne pour un fichier absent : ${name}`);
    } else if (sha256File(join(dir, name)) !== hash) {
      problems.push(`${SUMS_FILE} : condensat différent de celui de ${name}`);
    }
  }
  for (const name of expected) {
    if (present.includes(name) && !listed.has(name)) problems.push(`${name} absent de ${SUMS_FILE}`);
  }
  return problems;
}

// Section packages d'un lockfile pnpm v9 : clé "nom@version" -> résolution (integrity ou directory).
const LOCK_KEY_LINE = /^ {2}'?([^\s']+)'?:\s*$/;
const LOCK_RESOLUTION_LINE = /^ {4}resolution: \{(.*)\}\s*$/;
// Copies des paquets du dépôt : pnpm deploy les résout comme dossiers, la racine les liste en importers.
const WORKSPACE_PACKAGE_KEY = /^@nolvi\/[a-z0-9-]+@file:packages\/[a-z0-9/-]+$/;

/** Résolutions de la section packages d'un lockfile pnpm (Map clé -> texte de la résolution). */
export function parseLockPackages(text) {
  const packages = new Map();
  let inPackages = false;
  let current = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inPackages = line.startsWith("packages:");
      current = null;
      continue;
    }
    if (!inPackages) continue;
    const key = LOCK_KEY_LINE.exec(line);
    if (key) {
      current = key[1];
      packages.set(current, null);
      continue;
    }
    const resolution = LOCK_RESOLUTION_LINE.exec(line);
    if (resolution && current) packages.set(current, resolution[1]);
  }
  return packages;
}

/** "nom@version" d'un dossier du store .pnpm, ou null si pnpm a tronqué le nom (version illisible). */
export function storeDirPackage(dirName) {
  const base = dirName.split("_")[0];
  const at = base.lastIndexOf("@");
  if (at <= 0) return null;
  const version = base.slice(at + 1);
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) return null;
  return `${base.slice(0, at).replace("+", "/")}@${version}`;
}

/**
 * Le deploy hérité de pnpm ignore --frozen-lockfile : on vérifie que l'arbre déployé n'installe que des paquets de
 * pnpm-lock.yaml, à la même intégrité. deployLock = node_modules/.pnpm/lock.yaml du deploy, storeDirs = dossiers de
 * node_modules/.pnpm. Retourne la liste des écarts (vide = conforme).
 */
export function lockDrift(deployLock, rootLock, storeDirs) {
  const root = parseLockPackages(rootLock);
  const deployed = parseLockPackages(deployLock);
  const problems = [];
  if (deployed.size === 0) problems.push("lock.yaml du deploy vide ou illisible");
  for (const [key, resolution] of deployed) {
    if (WORKSPACE_PACKAGE_KEY.test(key)) continue;
    if (!root.has(key)) problems.push(`paquet déployé absent de pnpm-lock.yaml : ${key}`);
    else if (root.get(key) !== resolution) problems.push(`intégrité différente de pnpm-lock.yaml : ${key}`);
  }
  const rootNames = new Set([...root.keys()].map((key) => key.replace(/\(.*$/, "")));
  // Forme « dossier du store » des clés de lock.yaml (vérifié ci-dessus) : un nom tronqué ou illisible doit en être
  // le début, sinon le dossier n'est couvert par aucune entrée.
  const deployedDirNames = [...deployed.keys()].map((key) => key.replace(/[/:]/g, "+"));
  for (const dir of storeDirs) {
    const pkg = storeDirPackage(dir);
    if (pkg === null) {
      const prefix = dir.split("_")[0];
      if (!deployedDirNames.some((name) => name.startsWith(prefix))) {
        problems.push(`dossier du store sans entrée dans lock.yaml du deploy : ${dir}`);
      }
    } else if (!pkg.startsWith("@nolvi/") && !rootNames.has(pkg)) {
      problems.push(`dossier du store absent de pnpm-lock.yaml : ${dir}`);
    }
  }
  return problems;
}

/** Problème de taille d'un tarball sous son plancher (null si la taille convient). */
export function checkSize(component, bytes) {
  const floor = SIZE_FLOORS[component];
  return bytes < floor ? `${component} : ${bytes} octets, sous le plancher de ${floor} octets` : null;
}

function fail(message) {
  console.error(`[release-artefacts-check] ${message}`);
  process.exit(1);
}

function listTarball(dir, name) {
  // Nom nu et cwd = dossier : GNU tar sous Windows lit « C:/... » comme un hôte distant.
  const result = spawnSync("tar", ["--numeric-owner", "-tvzf", name], {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: LISTING_MAX_BYTES,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`tar a échoué sur ${name} : ${result.error?.message ?? result.stderr.trim().split("\n").at(-1)}`);
  }
  return parseTarListing(result.stdout);
}

function runLockCheck(stage, lockfile) {
  const store = join(stage, "node_modules", ".pnpm");
  const problems = lockDrift(
    readFileSync(join(store, "lock.yaml"), "utf8"),
    readFileSync(lockfile, "utf8"),
    readdirSync(store).filter((name) => name !== "node_modules" && name !== "lock.yaml"),
  );
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[release-artefacts-check] ${problem}`);
    fail(`${problems.length} écart(s) entre l'arbre déployé et pnpm-lock.yaml`);
  }
  console.log("[release-artefacts-check] arbre déployé conforme à pnpm-lock.yaml");
}

function runCheck(version, dir, requested) {
  const components = requested.length > 0 ? requested : COMPONENTS;
  const problems = verifyArtefactDir(version, dir, components);
  for (const component of components) {
    const name = artefactFileName(component, version);
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const size = statSync(path).size;
    const sizeProblem = checkSize(component, size);
    if (sizeProblem) problems.push(sizeProblem);
    try {
      for (const problem of checkEntries(component, version, listTarball(dir, name))) problems.push(`${name} : ${problem}`);
    } catch (err) {
      problems.push(`${name} : ${err.message}`);
    }
    console.log(`${name} ${(size / MIB).toFixed(1)} Mo`);
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[release-artefacts-check] ${problem}`);
    fail(`${problems.length} problème(s)`);
  }
}

function main(argv) {
  const [command, ...args] = argv;
  try {
    if (command === "name" && args.length === 2) {
      console.log(artefactFileName(args[0], args[1]));
    } else if (command === "sums" && args.length === 1) {
      writeChecksums(resolve(args[0]));
    } else if (command === "check" && args.length >= 2) {
      assertVersion(args[0], false);
      for (const component of args.slice(2)) assertComponent(component);
      runCheck(args[0], resolve(args[1]), args.slice(2));
    } else if (command === "lockcheck" && args.length === 2) {
      runLockCheck(resolve(args[0]), resolve(args[1]));
    } else {
      fail(
        "usage : name <composant> <version> | sums <dossier> | check <version> <dossier> [composant...] | lockcheck <arbre> <lockfile>",
      );
    }
  } catch (err) {
    fail(err.message);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}

