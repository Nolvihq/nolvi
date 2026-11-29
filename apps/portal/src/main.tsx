import "@/i18n";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/app";
import "@/app/styles.css";

// Point d'entrée Vite portail. L'i18n est initialisé par l'import de @/i18n ci-dessus.
const rootElement = document.getElementById("root");
// i18n-ignore: erreur de démarrage, jamais vue par un client
if (!rootElement) throw new Error("Root element #root introuvable dans index.html");

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
