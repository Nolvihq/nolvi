import { afterEach } from "vitest";
import { i18n } from "@/shared/i18n";

// Setup vitest du web : chaque fichier de spec démarre en fr et un test qui a basculé la langue la
// restaure, pour que les specs qui assertent du français restent verts sans édition.
await i18n.changeLanguage("fr");

afterEach(async () => {
  if (i18n.language !== "fr") await i18n.changeLanguage("fr");
});
