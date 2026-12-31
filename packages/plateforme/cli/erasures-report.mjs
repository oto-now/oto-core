/**
 * Le compte rendu d'un rejeu, pour l'écran : chaque effacement avec ce qu'il désigne dans la base restaurée (l'adresse de la
 * personne, l'organisation, l'équipe), ce qui est à revoir, les retraits par organisation, les totaux.
 */

/** Chaque état, une fois fait et à blanc. */
const SAID = {
  done: ['refait', 'à refaire'],
  absent: ['rien à refaire', 'rien à refaire'],
  newer: ['laissé, né après', 'laissé, né après'],
  refused: ['refusé', 'refusé'],
  review: ['à revoir à la main', 'à revoir à la main'],
}

/**
 * @typedef {import('./erasures-seal.mjs').SealedErasure} SealedErasure
 * @typedef {import('./erasures-gestures.mjs').Outcome} Outcome
 * @typedef {{ org: string | null, team: string | null, person: string | null }} Label
 * @typedef {Omit<Outcome, 'state'> & { erasure: SealedErasure, label: Label, state: Outcome['state'] | 'refused' }} Replayed
 */

/** @param {Replayed[]} replayed */
export const countsOf = (replayed) => Object.fromEntries(Object.keys(SAID).map((state) => [state, replayed.filter((one) => one.state === state).length]))

/** Les identifiants d'un effacement, remplacés par ce que la base restaurée en dit. @param {SealedErasure} erasure @param {Label} label */
function subjectLine({ kind, subject, at }, { org, team, person }) {
  const named = { org_id: org && `organisation ${org}`, team_id: team && `équipe ${team}`, user_id: person && `personne ${person}` }
  const fields = Object.entries(subject).map(([name, value]) => named[name] ?? `${name}=${value}`)
  const place = org && !('org_id' in subject) && kind !== 'org' ? [`organisation ${org}`] : []
  return `${kind}, ${[...fields, ...place].join(', ')}, du ${at}`
}

/** Un effacement signé, daté ou déposé après la perte : écarté, et nommé pour être jugé à la main. */
export const lateLine = ({ erasure, reason }, label) => `  à juger à la main : ${subjectLine(erasure, label)} (${reason})`

/** Les retraits refaits, par organisation, la plus touchée d'abord. */
function byOrg(replayed) {
  const counts = new Map()
  for (const { state, label } of replayed) if (state === 'done') counts.set(label.org, (counts.get(label.org) ?? 0) + 1)
  if (counts.size === 0) return []
  const sorted = [...counts].sort(([one, n], [other, m]) => m - n || String(one).localeCompare(String(other)))
  return [`  retraits par organisation : ${sorted.map(([org, count]) => `${org ?? 'hors organisation'} ${count}`).join(', ')}`]
}

/** Une ligne par effacement que la base ne connaissait pas, ce qui est à revoir en dernier avec son numéro, puis les totaux. @param {{ known: number, replayed: Replayed[] }} report */
export function replayLines({ known, replayed }, apply) {
  const said = (state) => SAID[state][apply ? 0 : 1]
  const line = ({ erasure, label, state, note }) => `  ${said(state)} : ${subjectLine(erasure, label)}${note ? ` (${note})` : ''}${state === 'review' ? ` [n° ${erasure.id}]` : ''}`
  const totals = Object.entries(countsOf(replayed)).map(([state, count]) => `${count} ${said(state)}`)
  const reviewed = replayed.filter(({ state }) => state === 'review')
  return [...replayed.filter(({ state }) => state !== 'review').map(line), ...reviewed.map(line), ...byOrg(replayed), `erasures replay : ${known} déjà dans la base, ${totals.join(', ')}.`]
}

/** Ce que la personne nomme pour le confirmer : chaque organisation, chaque personne à supprimer. @param {Replayed[]} replayed */
export const namesOf = (replayed) => new Set(replayed.flatMap(({ confirm }) => (confirm ? [confirm] : [])))

/** Comment refaire ce qui vient d'être relu ; les noms à confirmer se lisent au-dessus, ils ne se copient pas d'ici. */
export function nextLine({ replayed, print }) {
  const count = namesOf(replayed).size
  const names = count > 0 ? `, et un --confirm pour chacune des ${count} organisation(s) (nom court) et personne(s) (adresse) à supprimer, lues ci-dessus` : ''
  return `Rien n'est écrit. Empreinte ${print}. Pour le refaire, la même commande avec --yes --by <email> --expect ${print}${names}.`
}
