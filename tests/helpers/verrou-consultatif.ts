// L'attente d'un verrou consultatif, lue dans `pg_locks`, pour rendre déterministe un test de concurrence : lancer un
// second appel, attendre qu'il patiente derrière le verrou que tient le premier, puis laisser finir le premier
// (`database-patterns.md`, « une fenêtre entre deux instructions … se rend déterministe »). Sans ce module, chaque test
// recopierait sa lecture de `pg_locks` et sa promesse à résoudre de l'extérieur.
import type postgres from "postgres"
import { exchangePlaces } from "../../packages/plateforme/server/connectors/exchange-slots"

/** Une promesse que le test résout de l'extérieur. */
export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** La condition `pg_locks` d'un verrou consultatif à deux clés `int4` : la classe, et la clé `hashtext(key)` si elle est dite. */
const advisoryOf = (admin: postgres.Sql, classid: number, key?: string) => admin`
  l.locktype = 'advisory' and l.classid = ${classid} and l.objsubid = 2
  and l.database = (select oid from pg_catalog.pg_database where datname = pg_catalog.current_database())
  ${key === undefined ? admin`` : admin`and l.objid::bigint = (pg_catalog.hashtext(${key})::bigint & 4294967295)`}`

/** Les transactions de la base courante qui tiennent (`held`) et qui attendent (`waiting`) le verrou de la classe et de la clé. */
export async function advisoryLocks(admin: postgres.Sql, classid: number, key?: string): Promise<{ held: number; waiting: number }> {
  const [row] = await admin<{ held: number; waiting: number }[]>`
    select count(*) filter (where l.granted)::int as held, count(*) filter (where not l.granted)::int as waiting
      from pg_catalog.pg_locks l where ${advisoryOf(admin, classid, key)}`
  return row
}

/**
 * Vrai dès qu'une transaction de la base courante attend un verrou consultatif de la classe `classid` (deux clés
 * `int4`), de la clé `hashtext(key)` si elle est dite ; faux si aucune ne l'attend dans `withinMs` : le code sans
 * verrou ne fait jamais attendre, et le test, au lieu de pendre, échoue sur ce qu'il vérifie ensuite.
 */
export async function waitsForAdvisoryLock(admin: postgres.Sql, classid: number, key?: string, withinMs = 5_000): Promise<boolean> {
  const until = Date.now() + withinMs
  while (Date.now() < until) {
    if ((await advisoryLocks(admin, classid, key)).waiting > 0) return true
    await new Promise((done) => setTimeout(done, 20))
  }
  return false
}

/**
 * Vrai dès qu'un échange de jeton de ce processus attend (`exchange-slots.ts`) : une place, ou de réessayer parce qu'une
 * autre transaction tient le verrou de son compte ; il n'attend jamais dans la base, `pg_locks` ne le montre pas. Faux si
 * aucun n'attend dans `withinMs`.
 */
export async function waitsForExchange(withinMs = 5_000): Promise<boolean> {
  const until = Date.now() + withinMs
  while (Date.now() < until) {
    if (exchangePlaces().waiting > 0) return true
    await new Promise((done) => setTimeout(done, 5))
  }
  return false
}
