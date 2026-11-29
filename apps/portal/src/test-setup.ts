import "@testing-library/jest-dom";
import { afterEach } from "vitest";
import { i18n } from "@/shared/i18n";

// Setup vitest du portail : chaque fichier de spec démarre en fr (jsdom annonce navigator.language en-US)
// et un test qui a basculé la langue la restaure, pour que les specs qui assertent du français restent verts.
await i18n.changeLanguage("fr");

afterEach(async () => {
  if (i18n.language !== "fr") await i18n.changeLanguage("fr");
});
