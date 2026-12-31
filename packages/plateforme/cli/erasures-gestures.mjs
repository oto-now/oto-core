/**
 * Ce que partagent les natures d'effacement (`erasures-kinds.mjs`, `erasures-kinds-access.mjs`) : le geste ordinaire sur une
 * ligne, et le refus. À part, pour que les deux registres s'en servent sans se lire l'un l'autre.
 */
import { instant } from './erasures-fields.mjs'

/**
 * @typedef {import('postgres').TransactionSql} Tx
 * @typedef {{ state: 'done' | 'absent' | 'newer' | 'review', note?: string, confirm?: string, unsettled?: boolean }} Outcome
 *   `confirm` : ce que la personne doit nommer ; `unsettled` : rien à faire aujourd'hui, à relire au passage suivant
 * @typedef {{ fields: Record<string, (value: unknown) => boolean>, topic?: (subject: any) => string,
 *   redo?: (tx: Tx, subject: any, at: string) => Promise<Outcome>, review?: (tx: Tx, subject: any, at: string) => Promise<string | null | Outcome> }} Kind
 *   `redo` et `review` ensemble : le geste ne se refait seul que si rien n'est à revoir
 */

/** Un effacement que la commande ne peut pas refaire : la raison, et quoi faire à la place. */
export class ReplayRefusal extends Error {}

/**
 * Le geste ordinaire : la ligne à effacer, relue et verrouillée avec sa date de naissance (`born`), puis `act`.
 * @param {(tx: Tx, subject: any) => import('postgres').PendingQuery<any>} find  rend `born`
 * @param {(tx: Tx, subject: any) => Promise<unknown>} act  rend une note, ou rien
 */
export const onRow = (find, act) => async (tx, subject, at) => {
  const [row] = await tx`select f.born > ${instant(tx, at)} as newer from (${find(tx, subject)}) f`
  if (!row) return { state: 'absent' }
  if (row.newer) return { state: 'newer' }
  const note = await act(tx, subject)
  return typeof note === 'string' ? { state: 'done', note } : { state: 'done' }
}
