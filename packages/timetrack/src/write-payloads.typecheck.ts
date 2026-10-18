// Garde de compilation (WR-07) : ce fichier échoue à tsc si les payloads d'écriture Prisma cessent
// d'être contrôlés (régression : retour de `as never`). Aucun runtime ; non exécuté par vitest.
import type { OrgScopedCreate, Prisma } from "@kessel/db";

// Champ mal orthographié sur un create.
const badCreate: OrgScopedCreate<Prisma.TimeEntryUncheckedCreateInput> = {
  projectId: "p",
  userId: "u",
  date: new Date(),
  // @ts-expect-error durationMinute n'existe pas (durationMinutes)
  durationMinute: 5,
};

// Champ inconnu sur un patch.
const badField: Prisma.TimeEntryUncheckedUpdateManyInput = {
  // @ts-expect-error champ inconnu
  unknownField: 1,
};

// Statut invalide.
const badStatus: Prisma.TimeEntryUncheckedUpdateManyInput = {
  // @ts-expect-error "PAID" n'est pas un TimeEntryStatus
  status: "PAID",
};

void [badCreate, badField, badStatus];
