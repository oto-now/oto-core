// Un calcul écrit en étapes (`function*`) : déroulé d'une traite ici, par l'écran ou pour un petit texte, ou par tranches
// sur le serveur (`server/pace.ts`), qui répond à d'autres requêtes entre deux. Sans lui, un même calcul s'écrirait deux fois.

/** Le résultat d'un calcul en étapes, déroulé d'une traite. */
export function finished<T>(work: Generator<void, T>): T {
  let done = work.next()
  while (!done.done) done = work.next()
  return done.value
}
