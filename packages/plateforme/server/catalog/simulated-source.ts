// La source des connecteurs simulés du catalogue : vide sur toute instance, remplie par les seuls essais du paquet, qui
// y inscrivent leur `mail` simulé (`tests/helpers/mail-simule.ts`). Aucune face du paquet ne l'exporte : un hôte ne sert
// que des connecteurs réels. Module à part, sans import à l'exécution, pour la raison que dit `erp-source.ts`.
import type { CatalogFunction } from "./define"

let simulatedSource: readonly CatalogFunction[] = []

/** Les fonctions des connecteurs simulés inscrits ; aucune hors des essais. */
export function simulatedFunctions(): readonly CatalogFunction[] {
  return simulatedSource
}

/** Remplace toute la source ; seuls appelants : les essais. */
export function replaceSimulatedFunctions(functions: readonly CatalogFunction[]): void {
  simulatedSource = [...functions]
}
