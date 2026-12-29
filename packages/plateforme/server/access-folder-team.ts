// Les niveaux qu'aurait chaque membre si un dossier de Tout le monde devenait une équipe sur place (#445) : ce que
// l'aperçu de `team-from-folder.ts` montre avant l'accord. À part d'`access.ts`, dont il suit la règle : les faits lus en
// un lot, le propriétaire des chaînes incomplètes par `node_owner`, le calcul de `access-levels.ts`. Sans lui, l'aperçu
// ne saurait pas qui perd l'accès.
import { nodeOwners, readMemberCallers, readNodeChains, type ReadNodeChain } from "./access-facts"
import { ACCESS_LEVELS, nodeLevelOf, type Caller, type NodeChain, type NodeFact, type Owner } from "./access-levels"
import type { LevelPair } from "./access"
import type { PlatformDb } from "./db"
import type { Identity } from "./identity"

/** L'équipe qui n'existe pas encore, dans le calcul d'un dossier qui le devient : aucune équipe n'a cet identifiant. */
const TEAM_TO_BE = "00000000-0000-0000-0000-000000000000"

/**
 * Le niveau de chaque membre, avant et après, sur le dossier et chacun des contenus rangés dessous ; `opened`, ceux d'un
 * autre espace que la lecture gardée ouvrirait à un membre qui ne les lit pas ; `stillOpen`, ceux de l'équipe que toute
 * l'organisation lit après, le dossier à part.
 */
export type FolderTeamLevels = { people: { userId: string; levels: Map<string, LevelPair> }[]; opened: string[]; stillOpen: string[] }

/**
 * Ce que changerait un dossier de Tout le monde devenu une équipe sur place (#445) : pour chaque membre de
 * l'organisation, son niveau sur le dossier et sur chaque contenu rangé dessous (`below`), avant et après. Après, le
 * dossier et ses contenus qui le suivent (`heirs`) passent à l'équipe :
 * l'équipe en est propriétaire et le dossier la porte, donc les règles posées plus haut ne comptent plus (`floorOf`) ;
 * `leadId` la mène ; la lecture de toute l'organisation est gardée par une règle du dossier (`orgReads`), ou retirée avec
 * celle qu'il portait, comme l'écrit `platform.team_from_folder`. Cette règle compte aussi pour le contenu d'une autre
 * équipe rangé dessous, d'où `opened`. Un contenu à la corbeille manque. Calcul pur sur les faits lus, sans rien écrire.
 */
export async function folderTeamLevels(
  db: PlatformDb,
  identity: Identity,
  change: { folderId: string; heirs: readonly string[]; below: readonly string[]; orgReads: boolean; leadId: string | null },
): Promise<FolderTeamLevels> {
  const taken = new Set([change.folderId, ...change.heirs])
  const [chains, callers] = await Promise.all([readNodeChains(db, identity.org.id, [change.folderId, ...change.below]), readMemberCallers(db, identity.org.id)])
  const owner: Owner = { kind: "team", teamId: TEAM_TO_BE, userId: null }
  const passed = (node: NodeFact): NodeFact => (taken.has(node.id) ? { ...node, owner, ...(node.id === change.folderId ? { folderOf: TEAM_TO_BE } : {}) } : node)
  const ruled = (rules: NodeChain["rules"]): NodeChain["rules"] => {
    const own = rules.find((rule) => rule.targetId === change.folderId && rule.org === true)
    const others = rules.filter((rule) => rule !== own)
    if (!change.orgReads) return others
    const level = own && own.level > ACCESS_LEVELS.read ? own.level : ACCESS_LEVELS.read
    return [...others, { targetId: change.folderId, teamId: null, userId: null, org: true, level }]
  }
  // Une chaîne incomplète reçoit son propriétaire de `node_owner` (HN-E01S07-4) ; après, il est écrit sur chaque contenu.
  const owners = await nodeOwners(db, [...chains.values()].filter((chain) => !chain.complete).map((chain) => chain.node.id))
  const current = (id: string, chain: ReadNodeChain): NodeChain => (chain.complete ? chain : { ...chain, owner: owners.get(id) ?? null })
  const pairs = [...chains].map(([id, chain]) => ({ id, before: current(id, chain), after: { node: passed(chain.node), ancestors: chain.ancestors.map(passed), rules: ruled(chain.rules) } }))
  const people = callers.map((caller) => {
    const lead = caller.userId === change.leadId
    const member = lead ? { ...caller, teamIds: new Set([...caller.teamIds, TEAM_TO_BE]), ledTeamIds: new Set([...caller.ledTeamIds, TEAM_TO_BE]) } : caller
    return { userId: caller.userId, levels: new Map(pairs.map(({ id, before, after }) => [id, { before: nodeLevelOf(caller, before), after: nodeLevelOf(member, after) }])) }
  })
  // Un membre que rien ne nomme : ce que lirait toute personne qui rejoint l'organisation.
  const anyone: Caller = { userId: "", orgId: identity.org.id, isOrgAdmin: false, teamIds: new Set(), ledTeamIds: new Set() }
  const opens = (pair: LevelPair | undefined) => pair?.before === ACCESS_LEVELS.none && pair.after > ACCESS_LEVELS.none
  const opened = pairs.filter(({ id, before, after }) => !taken.has(id) && [...people.map((one) => one.levels.get(id)), { before: nodeLevelOf(anyone, before), after: nodeLevelOf(anyone, after) }].some(opens))
  const stillOpen = pairs.filter(({ id, after }) => id !== change.folderId && taken.has(id) && nodeLevelOf(anyone, after) > ACCESS_LEVELS.none)
  return { people, opened: opened.map(({ id }) => id), stillOpen: stillOpen.map(({ id }) => id) }
}
