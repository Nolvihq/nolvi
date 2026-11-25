import { expect, request as pwRequest, test, type APIRequestContext, type Page } from "@playwright/test";
import { apiAs } from "../fixtures/composition-data";
import { storageStatePath } from "../fixtures/harness";
import {
  ASSISTANT_NAME,
  MCP_ORIGIN,
  authorizeUrl,
  exchangeCode,
  mcpCall,
  pkcePair,
  registerLoopbackClient,
  type LoopbackClient,
  type Pkce,
} from "../fixtures/mcp-data";
import { shotRef } from "../fixtures/shots";

// UAT phase 05 (MCP-01, MCP-02, MCP-04, D-01 à D-05, UI-SPEC S1 et S3) : un assistant IA (client OAuth public de la
// boucle locale) demande l'accès, l'owner consent dans le navigateur, la connexion apparaît sur /settings/assistants,
// puis il la révoque ; ensuite il coupe l'interrupteur MCP de l'organisation. Aucun serveur n'écoute sur la
// redirect_uri : la navigation y est interceptée. Les réglages MCP de l'org du seed sont restaurés à la fin.

const SLOW_UI_TIMEOUT_MS = 15_000;
const SCENARIO_TIMEOUT_MS = 90_000;
const PHONE_VIEWPORT = { width: 375, height: 812 };
const TABLET_VIEWPORT = { width: 768, height: 1024 };
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const OWNER_LABEL = "Propriétaire";
const WRITE_RIGHT = "Préparer des brouillons : propositions, saisies de temps, factures.";
const NEVER_RIGHT = /^Émettre, envoyer, signer, supprimer/;
const CONNECTION_REVOKED_TOAST = "Connexion révoquée.";
const COPY_SUCCESS_TOAST = "Adresse copiée.";
const DISABLED_NOTICE = /Les connexions d'assistants sont désactivées pour cette organisation\./;
const RIGHTS_FULL = "Lecture et brouillons";
const NEVER_USED = "Jamais utilisée";

test.describe.configure({ mode: "serial" });
test.use({ storageState: storageStatePath("owner") });

let owner: APIRequestContext;
let anonymous: APIRequestContext;
let client: LoopbackClient;
let pkce: Pkce;
let authorizationCode = "";
let accessToken = "";

async function setMcpEnabled(enabled: boolean): Promise<void> {
  const res = await owner.patch("/api/settings/mcp", { data: { enabled } });
  if (!res.ok()) throw new Error(`Réglage MCP refusé (${res.status()})`);
}

async function toast(page: Page, text: string): Promise<void> {
  const item = page.locator("[data-sonner-toast]").filter({ hasText: text }).first();
  await expect(item).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
}

function connectionRow(page: Page) {
  return page.getByRole("row").filter({ hasText: ASSISTANT_NAME });
}

test.describe("UAT connecteur d'assistant : consentement, connexions, révocation, interrupteur", () => {
  test.setTimeout(SCENARIO_TIMEOUT_MS);

  test.beforeAll(async () => {
    owner = await apiAs("owner");
    // storageState vide explicite : sans lui, le contexte hérite de la session owner du fichier (use.storageState).
    anonymous = await pwRequest.newContext({ baseURL: MCP_ORIGIN, storageState: { cookies: [], origins: [] } });
    await setMcpEnabled(true);
    client = await registerLoopbackClient(anonymous);
    pkce = pkcePair();
  });

  test.afterAll(async () => {
    await setMcpEnabled(true);
    await owner.dispose();
    await anonymous.dispose();
  });

  test("consentement à 375 px : nom non vérifié, hôte, org, rôle, limites, lecture seule, puis Autoriser", async ({ page }) => {
    await page.setViewportSize(PHONE_VIEWPORT);
    await page.goto(authorizeUrl(client, pkce));

    await expect(page).toHaveURL(/\/consent\?/, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("heading", { level: 1, name: `Autoriser ${ASSISTANT_NAME} à accéder à Kessel ?` })).toBeVisible({
      timeout: SLOW_UI_TIMEOUT_MS,
    });
    await expect(page.getByText("Nom déclaré par l'application, non vérifié par Kessel.")).toBeVisible();

    const { host } = new URL(client.redirectUri);
    await expect(page.getByText(host, { exact: true })).toBeVisible();
    await expect(page.getByText("Agence UAT", { exact: true })).toBeVisible();
    await expect(page.getByText(OWNER_LABEL, { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Cet assistant ne pourra jamais" })).toBeVisible();
    await expect(page.getByText(NEVER_RIGHT)).toBeVisible();

    // Aucun débordement horizontal de la page à 375 px (backstop UI-SPEC).
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await shotRef(page, "05-19", "consentement-375");

    // Le titre reçoit le focus au chargement, puis la tabulation suit l'ordre visuel jusqu'à « Autoriser ».
    const readOnly = page.getByRole("checkbox", { name: "Lecture seule" });
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    for (const target of [
      readOnly,
      page.getByRole("link", { name: "Assistants connectés" }),
      page.getByRole("button", { name: "Refuser" }),
      page.getByRole("button", { name: "Autoriser" }),
    ]) {
      await page.keyboard.press("Tab");
      await expect(target).toBeFocused();
    }

    // La liste des droits est une région aria-live : le lecteur d'écran annonce l'ajout ou le retrait des droits d'écriture.
    await expect(page.getByRole("list").filter({ hasText: WRITE_RIGHT })).toHaveAttribute("aria-live", "polite");

    // « Lecture seule » masque les droits d'écriture ; décochée, ils reviennent.
    await expect(page.getByText(WRITE_RIGHT)).toBeVisible();
    await readOnly.check();
    await expect(page.getByText(WRITE_RIGHT)).toHaveCount(0);
    await readOnly.uncheck();
    await expect(page.getByText(WRITE_RIGHT)).toBeVisible();

    // La redirect_uri n'a pas d'écouteur : la requête est interceptée et sa cible lue.
    const redirected = page.waitForRequest((req) => req.url().startsWith(client.redirectUri), { timeout: SLOW_UI_TIMEOUT_MS });
    await page.route(`${new URL(client.redirectUri).origin}/**`, (route) => route.fulfill({ status: HTTP_OK, body: "ok" }));
    await page.getByRole("button", { name: "Autoriser" }).click();
    const target = new URL((await redirected).url());

    expect(target.searchParams.get("code")).toBeTruthy();
    expect(target.searchParams.get("iss")).toBeTruthy();
    expect(target.searchParams.get("state")).toBe("etat-uat");
    authorizationCode = target.searchParams.get("code") as string;
  });

  test("le code s'échange et /mcp répond tools/list ; la connexion est listée « Jamais utilisée » à 768 px", async ({ page }) => {
    // Page des connexions avant tout appel /mcp : la connexion existe déjà, jamais utilisée.
    await page.setViewportSize(TABLET_VIEWPORT);
    await page.goto("/settings/assistants");
    await expect(page.getByRole("heading", { level: 1, name: "Assistants connectés" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(connectionRow(page)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(connectionRow(page).getByText(RIGHTS_FULL)).toBeVisible();
    await expect(connectionRow(page).getByText(NEVER_USED)).toBeVisible();

    accessToken = await exchangeCode(anonymous, client, authorizationCode, pkce.verifier);
    const listed = await mcpCall(anonymous, accessToken, "tools/list");
    expect(listed.status).toBe(HTTP_OK);
    expect(listed.body).toContain("list_proposals");

    // Après l'appel, la date de dernière utilisation remplace « Jamais utilisée ».
    await page.reload();
    await expect(connectionRow(page)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(connectionRow(page).getByText(NEVER_USED)).toHaveCount(0);

    // Adresse du serveur : l'URL /mcp renvoyée par l'API, en lecture seule.
    await expect(page.getByLabel("Adresse du serveur")).toHaveValue(`${MCP_ORIGIN}/mcp`);
    // « Copier » place l'adresse dans le presse-papiers, confirme par un toast et passe à « Copiée ».
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copier" }).click();
    await toast(page, COPY_SUCCESS_TOAST);
    await expect(page.getByRole("button", { name: "Copiée" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${MCP_ORIGIN}/mcp`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // La colonne Actions est épinglée : « Révoquer » reste dans la fenêtre sans défilement horizontal.
    const revokeBox = await page.getByRole("button", { name: /^Révoquer la connexion/ }).first().boundingBox();
    expect(revokeBox, "bouton Révoquer visible").not.toBeNull();
    expect((revokeBox?.x ?? 0) + (revokeBox?.width ?? 0)).toBeLessThanOrEqual(TABLET_VIEWPORT.width);
    await shotRef(page, "05-19", "assistants-768");
  });

  test("révocation : dialogue, toast, ligne retirée, puis l'appel /mcp de cette connexion répond 401", async ({ page }) => {
    await page.setViewportSize(TABLET_VIEWPORT);
    await page.goto("/settings/assistants");
    await expect(connectionRow(page)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });

    await connectionRow(page).getByRole("button", { name: `Révoquer la connexion ${ASSISTANT_NAME}` }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading", { name: "Révoquer cette connexion ?" })).toBeVisible();
    await dialog.getByRole("button", { name: "Révoquer", exact: true }).click();

    await toast(page, CONNECTION_REVOKED_TOAST);
    await expect(connectionRow(page)).toHaveCount(0);

    const after = await mcpCall(anonymous, accessToken, "tools/list");
    expect(after.status).toBe(HTTP_UNAUTHORIZED);
  });

  test("l'owner coupe l'interrupteur : la notice ambre apparaît, puis disparaît à la réactivation", async ({ page }) => {
    await page.setViewportSize(TABLET_VIEWPORT);
    await page.goto("/settings/assistants");
    const switchControl = page.getByRole("switch", { name: "Autoriser les assistants IA à se connecter" });
    await expect(switchControl).toBeChecked({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText(DISABLED_NOTICE)).toHaveCount(0);

    await switchControl.click();
    await expect(page.getByText(DISABLED_NOTICE)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(switchControl).not.toBeChecked();
    await shotRef(page, "05-19", "assistants-interrupteur-coupe");

    await switchControl.click();
    await expect(page.getByText(DISABLED_NOTICE)).toHaveCount(0, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(switchControl).toBeChecked();
  });
});
