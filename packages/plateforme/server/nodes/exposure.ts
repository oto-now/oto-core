// À qui un contenu est exposé, dit à l'assistant (décidé par Alexis le 14/12/2026) : une page créée ou déplacée sous un
// dossier partagé de son propre Privé hérite du partage, sans refus ; la réponse le dit pour que l'assistant décide
// (valider, revenir vers la personne, écrire ailleurs). Les équipes par leur nom avec leur niveau, les personnes
// comptées, jamais nommées, toute l'organisation dite une fois, comme le récapitulatif de la corbeille
// (`trash-impact.ts`). Lu par la ligne d'espace de `write` et son premier temps (`write-space.ts`), par la réponse de
// `node.move` (`move.ts`) et par l'en-tête de `read` (« shared with: », 18/12/2026), sur les niveaux d'`access.ts`
// (`nodeExposure`, `moveLevels`). Sans lui, « only you see it » se disait d'une page que d'autres lisent.
import { ACCESS_LEVEL_NAMES } from "../../schemas"
import { ACCESS_LEVELS, nodeExposure, type AccessLevel, type MoveLevels, type NodeExposure, type Owner } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import { formatCount } from "./document"

/** Un niveau qui ouvre le contenu, par son nom. */
export type OpenLevel = "read" | "write" | "manage"

/**
 * Un sujet exposé, en champ (`data.exposed` de `write`, `data.access` de `node.move`) : une équipe par son nom, des
 * personnes comptées, toute l'organisation ; `level`, le niveau qu'il reçoit (perdu : celui qu'il avait) ; `from`, le
 * niveau d'avant quand il change.
 */
export type Exposed = ({ kind: "team"; name: string } | { kind: "people"; count: number } | { kind: "organisation" }) & { level: OpenLevel; from?: OpenLevel }

/** Ce qu'un déplacement change, en champs : qui gagne l'accès, qui le perd, qui change de niveau. */
export type AccessShift = { gained: Exposed[]; lost: Exposed[]; changed: Exposed[] }

function nameOf(level: AccessLevel): OpenLevel {
  return ACCESS_LEVEL_NAMES[level] as OpenLevel
}

/** Les noms des équipes, en une lecture, aucune sans équipe ; lus aussi par la ligne d'espace de `node.move`. */
export async function teamNames(db: PlatformDb, identity: Identity, teamIds: readonly string[]): Promise<Map<string, string>> {
  if (teamIds.length === 0) return new Map()
  const rows = await inTransaction(db, "exposure: team names", (sql) => sql<{ id: string; name: string }[]>`
    select id, name from platform.teams where org_id = ${identity.org.id} and id = any(${[...teamIds]}::uuid[])`)
  return new Map(rows.map((row) => [row.id, row.name]))
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "fr")

/** Les personnes comptées par niveau, le plus haut d'abord (et par niveau d'avant, s'il change). */
function peopleBy(levels: readonly { level: AccessLevel; from?: AccessLevel }[]): Exposed[] {
  const counts = new Map<string, { level: AccessLevel; from?: AccessLevel; count: number }>()
  for (const one of levels) {
    const key = `${one.level}:${one.from ?? ""}`
    const known = counts.get(key)
    if (known) known.count += 1
    else counts.set(key, { ...one, count: 1 })
  }
  return [...counts.values()]
    .sort((a, b) => b.level - a.level || (b.from ?? 0) - (a.from ?? 0))
    .map((group) => ({ kind: "people", count: group.count, level: nameOf(group.level), ...(group.from === undefined ? {} : { from: nameOf(group.from) }) }))
}

/** L'exposition d'un nœud en champs ; vide sans partage. */
export async function exposedOf(db: PlatformDb, identity: Identity, exposure: NodeExposure): Promise<Exposed[]> {
  const names = await teamNames(db, identity, [...exposure.teams.keys()])
  const teams = [...exposure.teams].map(([teamId, level]) => ({ kind: "team" as const, name: names.get(teamId) ?? teamId, level: nameOf(level) })).sort(byName)
  const people = peopleBy([...exposure.people.values()].map((level) => ({ level })))
  const org: Exposed[] = exposure.org > ACCESS_LEVELS.none ? [{ kind: "organisation", level: nameOf(exposure.org) }] : []
  return [...teams, ...people, ...org]
}

/** « team Ventes (read), 2 people (write), the whole organisation (read) » ; `from` dit « read → write ». */
export function exposedText(exposed: readonly Exposed[]): string {
  return exposed
    .map((one) => {
      const level = one.from ? `${one.from} → ${one.level}` : one.level
      if (one.kind === "team") return `team ${one.name} (${level})`
      if (one.kind === "people") return `${formatCount(one.count)} ${one.count === 1 ? "person" : "people"} (${level})`
      return `the whole organisation (${level})`
    })
    .join(", ")
}

/** La ligne `shared with:` de `read` et ses champs (`data.shared_with`). */
export type SharedWith = { line: string; exposed: Exposed[] }

/**
 * Avec qui un contenu du Privé de l'appelant est partagé (décidé par Alexis le 18/12/2026 : l'assistant le voit avant
 * d'écrire, ou de compléter une page déjà partagée), la ligne de l'en-tête de `read` et ses champs : « shared with: team
 * Ventes (read), 2 people (write), through private/marc/projets », ou « shared with: no one » sans partage. `null` hors
 * du Privé de l'appelant, seul visé par la décision : le Privé d'un autre n'est pas à l'appelant de le décrire.
 */
export async function sharedWith(db: PlatformDb, identity: Identity, node: { id: string; owner: Owner | null }): Promise<SharedWith | null> {
  if (node.owner?.kind !== "user" || node.owner.userId !== identity.user.id) return null
  const exposure = await nodeExposure(db, identity, node.id)
  const exposed = exposure ? await exposedOf(db, identity, exposure) : []
  if (!exposure || exposed.length === 0) return { line: "shared with: no one", exposed }
  return { line: `shared with: ${exposedText(exposed)}, through ${exposure.through.join(", ")}`, exposed }
}

/**
 * Ce qu'un déplacement change, sur les niveaux de l'aperçu de l'écran (`moveLevels`) : les équipes et toute
 * l'organisation nommées ; les personnes comptées, sans celles dont le changement est celui d'une équipe nommée ou de
 * toute l'organisation. Vide quand personne ne gagne, ne perd ni ne change d'accès.
 */
export async function accessShift(db: PlatformDb, identity: Identity, levels: MoveLevels): Promise<AccessShift> {
  const moved = (pair: { before: AccessLevel; after: AccessLevel }) => pair.before !== pair.after
  const teams = [...levels.teams].filter(([, pair]) => moved(pair))
  const names = await teamNames(db, identity, teams.map(([teamId]) => teamId))
  const same = (a: { before: AccessLevel; after: AccessLevel }, b: { before: AccessLevel; after: AccessLevel }) => a.before === b.before && a.after === b.after
  const people = levels.callers.flatMap((caller) => {
    const pair = { before: levels.before.get(caller.userId) ?? ACCESS_LEVELS.none, after: levels.after.get(caller.userId) ?? ACCESS_LEVELS.none }
    if (!moved(pair)) return []
    const byTeam = teams.some(([teamId, team]) => caller.teamIds.has(teamId) && same(team, pair))
    return byTeam || (moved(levels.org) && same(levels.org, pair)) ? [] : [pair]
  })
  const subjects = [
    ...teams.map(([teamId, pair]) => ({ kind: "team" as const, name: names.get(teamId) ?? teamId, ...pair })).sort(byName),
    ...(moved(levels.org) ? [{ kind: "organisation" as const, ...levels.org }] : []),
  ]
  const shown = (subject: (typeof subjects)[number], level: AccessLevel, from?: AccessLevel): Exposed => {
    const named = subject.kind === "team" ? { kind: subject.kind, name: subject.name } : { kind: subject.kind }
    return { ...named, level: nameOf(level), ...(from === undefined ? {} : { from: nameOf(from) }) }
  }
  const none = ACCESS_LEVELS.none
  return {
    gained: [...subjects.filter((s) => s.before === none).map((s) => shown(s, s.after)), ...peopleBy(people.filter((p) => p.before === none).map((p) => ({ level: p.after })))],
    lost: [...subjects.filter((s) => s.after === none).map((s) => shown(s, s.before)), ...peopleBy(people.filter((p) => p.after === none).map((p) => ({ level: p.before })))],
    changed: [
      ...subjects.filter((s) => s.before !== none && s.after !== none).map((s) => shown(s, s.after, s.before)),
      ...peopleBy(people.filter((p) => p.before !== none && p.after !== none).map((p) => ({ level: p.after, from: p.before }))),
    ],
  }
}

/** Les lignes d'un déplacement qui change l'accès ; aucune sinon. */
export function accessShiftLines(shift: AccessShift): string[] {
  return [
    ...(shift.gained.length > 0 ? [`Gain access: ${exposedText(shift.gained)}. If that is not intended, ask the user, or move it elsewhere.`] : []),
    ...(shift.lost.length > 0 ? [`Lose access: ${exposedText(shift.lost)}.`] : []),
    ...(shift.changed.length > 0 ? [`Access changes: ${exposedText(shift.changed)}.`] : []),
  ]
}
