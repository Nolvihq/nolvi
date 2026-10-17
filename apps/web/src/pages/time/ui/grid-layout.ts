// Mise en page partagée par la grille et la ligne brouillon.

const WEEKEND_FIRST_INDEX = 5;

// Les colonnes vont de lundi (0) à dimanche (6) : samedi et dimanche sont teintés.
export function isWeekendColumn(index: number): boolean {
  return index >= WEEKEND_FIRST_INDEX;
}
