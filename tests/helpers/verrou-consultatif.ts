// L'attente d'un verrou consultatif, lue dans `pg_locks`, pour rendre déterministe un test de concurrence : lancer un
// second appel, attendre qu'il patiente derrière le verrou que tient le premier, puis laisser finir le premier
// (`database-patterns.md`, « une fenêtre entre deux instructions … se rend déterministe »). Sans ce module, chaque test
// recopierait sa lecture de `pg_locks` et sa promesse à résoudre de l'extérieur.
import type postgres from "postgres"

/** Une promesse que le test résout de l'extérieur. */
export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/**
 * Vrai dès qu'une transaction de la base courante attend un verrou consultatif de la classe `classid` (deux clés
 * `int4`) ; faux si aucune ne l'attend dans `withinMs` : le code sans verrou ne fait jamais attendre, et le test, au lieu
 * de pendre, échoue sur ce qu'il vérifie ensuite.
 */
export async function waitsForAdvisoryLock(admin: postgres.Sql, classid: number, withinMs = 5_000): Promise<boolean> {
  const until = Date.now() + withinMs
  while (Date.now() < until) {
    const [row] = await admin<{ waiting: number }[]>`
      select count(*)::int as waiting from pg_catalog.pg_locks l
       where l.locktype = 'advisory' and l.classid = ${classid} and l.objsubid = 2 and not l.granted
         and l.database = (select oid from pg_catalog.pg_database where datname = pg_catalog.current_database())`
    if (row.waiting > 0) return true
    await new Promise((done) => setTimeout(done, 20))
  }
  return false
}
