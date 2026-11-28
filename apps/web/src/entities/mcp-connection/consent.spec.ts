import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import {
  consentLoadState,
  consentRights,
  consentSubmitFailure,
  displayClientName,
  isSafeRedirectUrl,
  NEVER_RIGHTS,
  redirectHost,
  roleLabel,
} from "./consent";

const OWNER_READ = "Lire les propositions, projets, factures, temps et la rentabilité de l'organisation.";
const OTHER_READ = "Lire les propositions, projets et factures, ainsi que vos propres saisies de temps.";
const WRITE_RIGHTS = [
  "Préparer des brouillons : propositions, saisies de temps, factures.",
  "Modifier ces brouillons tant qu'ils ne sont ni envoyés, ni signés, ni émis.",
  "Générer une proposition avec l'IA de Kessel, si elle est activée pour l'organisation (décompté de votre quota IA).",
];

describe("displayClientName", () => {
  it("tronque un nom de 200 caractères à 60 avec une ellipse", () => {
    const name = displayClientName("a".repeat(200));

    expect(Array.from(name)).toHaveLength(60);
    expect(name.endsWith("…")).toBe(true);
  });

  it("retire les caractères bidirectionnels et invisibles", () => {
    expect(displayClientName("Claude\u202E\u200B")).toBe("Claude");
  });

  it("remplace un nom vide ou blanc par « Une application inconnue »", () => {
    expect(displayClientName("")).toBe("Une application inconnue");
    expect(displayClientName(" \u200B ")).toBe("Une application inconnue");
  });

  it("conserve du HTML comme texte brut", () => {
    expect(displayClientName("<img src=x onerror=1>")).toBe("<img src=x onerror=1>");
  });
});

describe("redirectHost", () => {
  it("rend l'hôte d'un callback https", () => {
    expect(redirectHost("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
  });

  it("garde le port d'une boucle locale", () => {
    expect(redirectHost("http://127.0.0.1:33418/cb")).toBe("127.0.0.1:33418");
  });

  it("rend null pour une adresse illisible ou sans hôte", () => {
    expect(redirectHost("pas une url")).toBeNull();
    expect(redirectHost("app:/retour")).toBeNull();
  });
});

describe("roleLabel", () => {
  it("traduit les trois rôles", () => {
    expect(roleLabel("owner")).toBe("Propriétaire");
    expect(roleLabel("member")).toBe("Membre");
    expect(roleLabel("viewer")).toBe("Lecteur");
  });
});

describe("isSafeRedirectUrl", () => {
  it("accepte https (tout hôte) et http vers la boucle locale", () => {
    expect(isSafeRedirectUrl("https://claude.ai/api/mcp/auth_callback?code=x")).toBe(true);
    expect(isSafeRedirectUrl("http://127.0.0.1:6274/callback")).toBe(true);
    expect(isSafeRedirectUrl("http://localhost:6274/callback")).toBe(true);
    expect(isSafeRedirectUrl("http://[::1]:6274/callback")).toBe(true);
  });

  // WR-06 : http hors boucle locale ferait voyager le code d'autorisation en clair.
  it("refuse http vers un hôte hors boucle locale, y compris un hôte qui ressemble à la boucle locale", () => {
    expect(isSafeRedirectUrl("http://evil.test/cb")).toBe(false);
    expect(isSafeRedirectUrl("http://attacker.example/callback")).toBe(false);
    expect(isSafeRedirectUrl("http://localhost.evil.test/cb")).toBe(false);
    expect(isSafeRedirectUrl("http://127.0.0.1.evil.test/cb")).toBe(false);
  });

  // Liste d'autorisation (05 IN-08) : tout schéma hors https et http est refusé, y compris un schéma d'application.
  it("refuse about, ftp, un schéma d'application, javascript, data, vbscript, file, blob, une adresse relative et une valeur illisible", () => {
    expect(isSafeRedirectUrl("about:blank")).toBe(false);
    expect(isSafeRedirectUrl("ftp://x.test/a")).toBe(false);
    expect(isSafeRedirectUrl("cursor://callback")).toBe(false);
    expect(isSafeRedirectUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeRedirectUrl("data:text/html,x")).toBe(false);
    expect(isSafeRedirectUrl("vbscript:x")).toBe(false);
    expect(isSafeRedirectUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeRedirectUrl("blob:https://x.test/uuid")).toBe(false);
    expect(isSafeRedirectUrl("/path")).toBe(false);
    expect(isSafeRedirectUrl("pas une url")).toBe(false);
  });
});

describe("consentRights", () => {
  it("propriétaire : lecture avec rentabilité, écriture proposée, case libre", () => {
    expect(consentRights("owner", true)).toEqual({
      readRight: OWNER_READ,
      writeRights: WRITE_RIGHTS,
      readOnlyForced: false,
      forcedReason: null,
    });
  });

  it("membre : lecture sans rentabilité, écriture proposée, case libre", () => {
    expect(consentRights("member", true)).toEqual({
      readRight: OTHER_READ,
      writeRights: WRITE_RIGHTS,
      readOnlyForced: false,
      forcedReason: null,
    });
  });

  it("lecteur : lecture seule imposée avec la raison du rôle, même si l'application demande l'écriture", () => {
    expect(consentRights("viewer", true)).toEqual({
      readRight: OTHER_READ,
      writeRights: [],
      readOnlyForced: true,
      forcedReason: "Votre rôle de lecteur ne permet que la lecture.",
    });
  });

  it("application qui ne demande que la lecture : lecture seule imposée avec la raison de la demande", () => {
    expect(consentRights("owner", false)).toEqual({
      readRight: OWNER_READ,
      writeRights: [],
      readOnlyForced: true,
      forcedReason: "L'application demande uniquement la lecture.",
    });
    expect(consentRights("member", false).forcedReason).toBe("L'application demande uniquement la lecture.");
  });

  it("lecteur dont l'application ne demande que la lecture : la raison du rôle prime", () => {
    expect(consentRights("viewer", false).forcedReason).toBe("Votre rôle de lecteur ne permet que la lecture.");
  });
});

describe("NEVER_RIGHTS", () => {
  it("liste les trois limites exactes", () => {
    expect(NEVER_RIGHTS).toEqual([
      "Émettre, envoyer, signer, supprimer ni transmettre un document à une plateforme agréée : ces actions restent dans Kessel.",
      "Accéder à une autre organisation que celle-ci.",
      "Aller au-delà de vos propres droits.",
    ]);
  });
});

describe("consentLoadState", () => {
  const base = { hasQuery: true, isPending: false, hasData: false, error: null };

  it("renvoie invalid sans requête signée, sans appeler le serveur", () => {
    expect(consentLoadState({ ...base, hasQuery: false, isPending: true })).toBe("invalid");
  });

  it("renvoie loading pendant le chargement et ready avec les données", () => {
    expect(consentLoadState({ ...base, isPending: true })).toBe("loading");
    expect(consentLoadState({ ...base, hasData: true })).toBe("ready");
  });

  it("traduit les codes serveur CONSENT_INVALID et NO_ORGANIZATION", () => {
    expect(consentLoadState({ ...base, error: new ApiError(400, { code: "CONSENT_INVALID" }) })).toBe("invalid");
    expect(consentLoadState({ ...base, error: new ApiError(403, { code: "NO_ORGANIZATION" }) })).toBe("no-org");
  });

  it("distingue l'échec réseau (fetch rejeté ou 5xx) du code inconnu", () => {
    expect(consentLoadState({ ...base, error: new TypeError("Failed to fetch") })).toBe("network-error");
    expect(consentLoadState({ ...base, error: new ApiError(502) })).toBe("network-error");
    expect(consentLoadState({ ...base, error: new ApiError(400, { code: "AUTRE" }) })).toBe("unknown-error");
    expect(consentLoadState({ ...base, error: new ApiError(403) })).toBe("unknown-error");
  });
});

describe("consentSubmitFailure", () => {
  it("traduit MCP_DISABLED, CONSENT_INVALID et NO_ORGANIZATION", () => {
    expect(consentSubmitFailure(new ApiError(403, { code: "MCP_DISABLED" }))).toBe("disabled");
    expect(consentSubmitFailure(new ApiError(400, { code: "CONSENT_INVALID" }))).toBe("invalid");
    expect(consentSubmitFailure(new ApiError(403, { code: "NO_ORGANIZATION" }))).toBe("no-org");
  });

  it("garde le bloc d'erreur de soumission pour tout autre échec", () => {
    expect(consentSubmitFailure(new ApiError(500))).toBe("submit-error");
    expect(consentSubmitFailure(new ApiError(400, { code: "AUTRE" }))).toBe("submit-error");
    expect(consentSubmitFailure(new TypeError("Failed to fetch"))).toBe("submit-error");
  });
});
