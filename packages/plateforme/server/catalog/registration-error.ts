// Le refus d'une inscription, à part de `erp.ts`, qui lit le registre du catalogue : un module que `rules.ts` atteint le lève
// sans entrer dans un cycle du registre. `erp.ts` le rend aux autres.

/** Refus d'une inscription (AC3), levé au chargement de la route : rien n'est inscrit (NH3). */
export class CatalogRegistrationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "CatalogRegistrationError"
  }
}
