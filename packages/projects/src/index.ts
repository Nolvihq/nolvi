// @nolvi/projects — SEUL point d'export public du domaine projects (FOUND-05).
// La logique domaine (ProjectsService, buildBudgetSnapshot) consomme @nolvi/db (forOrg) +
// le contrat @nolvi/shared ; les controllers de l'app api l'injectent via le DI NestJS.

// Squelette ProjectsService (implémentation complète Plan 03).
export { ProjectsService } from "./projects.service";

export const PROJECTS_MODULE = { name: "projects" } as const;
