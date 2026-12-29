// Niveaux d'accès calculés en TypeScript (E01-S07, ADR-012 § 3, H123) : une fonction pure des
// faits lus par `access-facts.ts` et de l'appelant dérivé de l'identité, sans base. Même algorithme,
// étape par étape et dans le même ordre, que `platform.node_level_for`
// (`20260927190000_platform_corbeille_partage.sql`, § 6, règle d'organisation d'ADR-014), que la
// recherche emploie encore (E01-S13), tenus égaux par le test de parité
// (`tests/integration/access-parity.test.ts`) ; le niveau d'un compte (`accountLevelOf`) a son pendant en base,
// `platform.account_level_of`, que seules les policies d'`access_rules` lisent (migration 20261218100938), tenus égaux
// par `tests/integration/base-juge-les-regles-de-compte.test.ts`. Sans ce module, un niveau ne se lirait que par RPC, et
// aucun droit ne se testerait sans base.
//
// Repris de la maquette (`mcp-test/src/proto/identity.ts` l. 93-103, `canRead`, `canWrite`) : un
// droit calculé en TypeScript, fonction pure de l'identité. Retiré : l'équipe portée par une colonne
// du nœud (→ propriétaire hérité, H52), l'admin qui lit tout (→ D5), l'absence de règles (→ H66).
import type { FunctionClass } from "./catalog/define"
import type { Identity } from "./identity"

/** Niveaux (H65) : 0 aucun, 1 lecture, 2 écriture, 3 gestion. */
export const ACCESS_LEVELS = { none: 0, read: 1, write: 2, manage: 3 } as const

export type AccessLevel = (typeof ACCESS_LEVELS)[keyof typeof ACCESS_LEVELS]

/**
 * Niveaux d'un compte de connecteur (`droits-d-acces.md` § Partage d'un compte de connecteur) : ceux d'un nœud, plus
 * un niveau sensible entre l'écriture et la gestion, qu'exige une fonction `sensitive` ; une fonction `write` n'exige
 * que l'écriture. Une échelle à part : les nœuds gardent la leur, que tient égale le test de parité avec la base.
 */
export const ACCOUNT_LEVELS = { none: 0, read: 1, write: 2, sensitive: 3, manage: 4 } as const

export type AccountLevel = (typeof ACCOUNT_LEVELS)[keyof typeof ACCOUNT_LEVELS]

/**
 * Niveau exigé sur un compte par la classe d'une fonction (H67) : lecture, écriture, et le niveau sensible, distinct de
 * l'écriture, pour une fonction `sensitive` (`droits-d-acces.md` § Partage d'un compte de connecteur).
 */
export function requiredAccountLevel(fnClass: FunctionClass): AccountLevel {
  return ACCOUNT_LEVELS[fnClass]
}

/** Propriétaire effectif d'un nœud (H52) ou propriétaire d'un compte (H67). */
export type Owner = { kind: "org" | "team" | "user"; teamId: string | null; userId: string | null }

/** Propriétaire effectif d'un nœud et le nœud qui le porte (lui-même ou un ancêtre). */
export type NodeOwner = Owner & { nodeId: string }

/** Chemin de la racine, de profondeur 0 (`lpath` vide, H50) : ancêtre de tout nœud. */
export const ROOT_PATH = "guide"

/** L'appelant tel que le calcul le lit, dérivé de l'identité par `callerOf`. */
export type Caller = {
  userId: string
  orgId: string
  isOrgAdmin: boolean
  /** Ses équipes (`team_members`, responsables compris). */
  teamIds: ReadonlySet<string>
  /** Les équipes dont il est l'un des responsables (`team_members.role`, E05-S13). */
  ledTeamIds: ReadonlySet<string>
  /** Les connecteurs dont aucun compte du client ne lui est ouvert (`Identity.closedConnectors`) ; absent : aucun. */
  closedConnectors?: ReadonlySet<string>
}

/**
 * Un nœud : `owner` est son propriétaire explicite, `null` quand il l'hérite (H52) ; `folderOf`, l'équipe dont il est le
 * dossier (`teams.root_node_id`).
 */
export type NodeFact = { id: string; orgId: string; path: string; owner: Owner | null; folderOf?: string | null }

/**
 * Une règle (H82) sur un nœud ou un compte (`targetId`), pour une équipe, une personne, ou toute l'organisation (`org`,
 * ADR-014 ; sur un compte depuis le partage des comptes). `level` est au rang de l'échelle de sa cible : celle des
 * nœuds, ou celle des comptes (`AccountRuleFact`).
 */
export type RuleFact<Level extends number = AccessLevel> = { targetId: string; teamId: string | null; userId: string | null; org?: boolean; level: Level }

/** Une règle sur un compte, au rang de l'échelle des comptes (`ACCOUNT_LEVELS`). */
export type AccountRuleFact = RuleFact<AccountLevel>

/**
 * Un nœud, les ancêtres lus (racine comprise ; un nœud qui ne couvre pas son chemin est ignoré) et
 * les règles posées sur eux. `owner` : son propriétaire effectif, fourni quand un ancêtre manque à la
 * lecture (HN-E01S07-4), `null` s'il est introuvable ; sans lui, le plus proche des nœuds lus.
 */
export type NodeChain = {
  node: NodeFact
  ancestors: readonly NodeFact[]
  rules: readonly RuleFact[]
  owner?: NodeOwner | null
}

/**
 * Un compte, son organisation et son propriétaire. `neverShared` : son connecteur déclare que ses comptes ne se partagent
 * jamais (`accountsNeverShared`) ; absent, le partage est ouvert.
 */
export type AccountFact = { id: string; orgId: string; owner: Owner; connector: string; neverShared?: true }

/** Un compte et les règles posées sur lui : les comptes sont à plat, sans héritage (H67). */
export type AccountFacts = { account: AccountFact; rules: readonly AccountRuleFact[] }

const { none: NONE, read: READ, write: WRITE, manage: MANAGE } = ACCESS_LEVELS

/** Membre de l'équipe plateforme avec un accès en cours à l'organisation (H73, fiche D2). */
export function isStaffWithGrant(identity: Identity): boolean {
  return identity.isStaff && identity.hasOpenGrant
}

/**
 * Administrateur de l'organisation, ou staff avec un accès en cours : c'est `platform.is_org_admin`
 * (fiche D17, option A : un staff aussi membre simple l'est aussi).
 */
export function isOrgAdmin(identity: Identity): boolean {
  return identity.member.role === "admin" || isStaffWithGrant(identity)
}

/** L'un des responsables de l'équipe (`team_members.role`, source unique depuis E05-S13). */
export function leadsTeam(identity: Identity, teamId: string): boolean {
  return identity.teams.some((team) => team.id === teamId && team.role === "lead")
}

/**
 * L'email d'une personne, pour qui a à la joindre : l'administrateur, elle-même, ou un responsable d'une de ses équipes
 * (`teamIds`) ; vide pour tout autre membre, qui la connaît par son nom. Décidé ici pour chaque lecture de l'annuaire
 * rendue à un écran (`listMembers`, `listTeams`, panneau d'une équipe).
 */
export function emailFor(identity: Identity, person: { userId: string; email: string }, teamIds: readonly string[]): string {
  const sees = isOrgAdmin(identity) || person.userId === identity.user.id || teamIds.some((teamId) => leadsTeam(identity, teamId))
  return sees ? person.email : ""
}

export function callerOf(identity: Identity): Caller {
  return {
    userId: identity.user.id,
    orgId: identity.org.id,
    isOrgAdmin: isOrgAdmin(identity),
    teamIds: new Set(identity.teams.map((team) => team.id)),
    ledTeamIds: new Set(identity.teams.filter((team) => team.role === "lead").map((team) => team.id)),
    closedConnectors: new Set(identity.closedConnectors),
  }
}

/** Profondeur d'un nœud, comme `nlevel(lpath)` : 0 pour la racine, le nombre de segments sinon. */
export function nodeDepth(path: string): number {
  return path === ROOT_PATH ? 0 : path.split("/").length
}

/** Chemins des ancêtres d'un nœud, la racine d'abord : `ventes/devis` → `guide`, `ventes`. */
export function ancestorPaths(path: string): string[] {
  if (path === ROOT_PATH) return []
  const segments = path.split("/")
  return [ROOT_PATH, ...segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join("/"))]
}

/** `ancestor` est `path` ou l'un de ses ancêtres (`lpath @>`). */
function covers(ancestor: string, path: string): boolean {
  return ancestor === ROOT_PATH || ancestor === path || path.startsWith(`${ancestor}/`)
}

/** Le nœud et ceux de ses ancêtres qui sont lus, de la même organisation. */
function lineageOf(chain: NodeChain): NodeFact[] {
  const { node } = chain
  const above = chain.ancestors.filter((a) => a.id !== node.id && a.orgId === node.orgId && covers(a.path, node.path))
  return [node, ...above]
}

type PlacedOwner = { owner: Owner; depth: number }

function placedOwner(chain: NodeChain, lineage: readonly NodeFact[]): PlacedOwner | null {
  if (chain.owner === null) return null
  if (chain.owner !== undefined) {
    const { kind, teamId, userId, nodeId } = chain.owner
    const holder = lineage.find((n) => n.id === nodeId)
    // Porteur caché : sa profondeur est inconnue, et le plancher d'un espace personnel n'y change
    // rien. Un nœud lisible sous un porteur caché doit son niveau à une règle posée entre les deux,
    // la plus proche, que le plancher compte de toute façon (HN-E01S07-4).
    return { owner: { kind, teamId, userId }, depth: holder ? nodeDepth(holder.path) : 0 }
  }
  // Le plus proche qui porte un propriétaire (le nœud lui-même depuis que l'espace est écrit, migration 20261210074618),
  // puis le haut de son espace : les ancêtres contigus qui portent le même propriétaire.
  const byDepth = [...lineage].sort((a, b) => nodeDepth(b.path) - nodeDepth(a.path))
  const index = byDepth.findIndex((n) => n.owner !== null)
  const carrier = byDepth[index]
  if (!carrier?.owner) return null
  let depth = nodeDepth(carrier.path)
  for (const above of byDepth.slice(index + 1)) {
    if (nodeDepth(above.path) !== depth - 1 || !above.owner || !sameOwner(above.owner, carrier.owner)) break
    depth -= 1
  }
  return { owner: carrier.owner, depth }
}

function sameOwner(a: Owner, b: Owner): boolean {
  return a.kind === b.kind && a.teamId === b.teamId && a.userId === b.userId
}

/**
 * Profondeur minimale d'une règle comptée (D5, H61, N35 ; règle de la racine, décidée par JB le 28/10) : dans un espace
 * personnel, le haut de cet espace (un contenu Privé rangé sous un dossier partagé n'en reçoit aucune règle) ; pour un
 * contenu rangé sous le dossier de son équipe, ce dossier, à toute profondeur (#445 : une règle posée sur un dossier de
 * Tout le monde n'ouvre rien dans l'équipe rangée dessous) ; pour un contenu d'équipe rangé ailleurs, ou sans propriétaire
 * connu, sous la racine, dont les règles ne valent que pour les contenus de l'organisation (Tout le monde) ; ailleurs,
 * toute la branche. Même règle que `platform.node_level_of`.
 */
function floorOf(placed: PlacedOwner | null, lineage: readonly NodeFact[]): number {
  const owner = placed?.owner
  if (owner?.kind === "user") return placed?.depth ?? 0
  if (owner?.kind === "org") return 0
  const folder = owner?.teamId ? lineage.find((node) => node.folderOf === owner.teamId) : undefined
  return folder ? nodeDepth(folder.path) : 1
}

/** Propriétaire effectif (H52) : le sien, sinon celui de l'ancêtre le plus proche qui en porte un. */
export function effectiveOwner(chain: NodeChain): Owner | null {
  return placedOwner(chain, lineageOf(chain))?.owner ?? null
}

/** La règle vise l'appelant : lui, une de ses équipes, ou toute l'organisation quand elle compte (`orgCounts`). */
function aimsAt(caller: Caller, rule: RuleFact<number>, orgCounts: boolean): boolean {
  return rule.userId === caller.userId || (rule.teamId !== null && caller.teamIds.has(rule.teamId)) || (orgCounts && rule.org === true)
}

function highest<Level extends number>(rules: readonly RuleFact<Level>[], none: Level): Level {
  return rules.reduce<Level>((level, rule) => (rule.level > level ? rule.level : level), none)
}

/** La règle de la personne l'emporte ; à défaut, le plus haut niveau de ses équipes (H66 (2)). */
function strongest<Level extends number>(caller: Caller, rules: readonly RuleFact<Level>[], none: Level): Level {
  const own = rules.filter((rule) => rule.userId === caller.userId)
  return highest(own.length > 0 ? own : rules, none)
}

/** Responsable de l'équipe propriétaire, sans règle qui le vise nommément (H66 (1 bis), N7). */
function leadKeepsManage(caller: Caller, owner: Owner | null, rules: readonly RuleFact<number>[]): boolean {
  return (
    owner?.kind === "team" &&
    owner.teamId !== null &&
    caller.ledTeamIds.has(owner.teamId) &&
    !rules.some((rule) => rule.userId === caller.userId)
  )
}

/**
 * Sans règle, le propriétaire décide (H66 (3), H67) ; un propriétaire introuvable ne donne rien. Un espace personnel ne
 * s'ouvre à un autre que par une règle (sa personne le gère avant toute règle, (1 ter) de `nodeLevelOf`).
 */
function ownerDefault(caller: Caller, owner: Owner | null): AccessLevel {
  if (owner?.kind === "org") return READ
  if (owner?.kind === "team" && owner.teamId !== null) {
    if (caller.ledTeamIds.has(owner.teamId)) return MANAGE
    return caller.teamIds.has(owner.teamId) ? WRITE : NONE
  }
  return NONE
}

/**
 * Niveau de l'appelant sur un nœud (H66 avec ses cas 1 bis et 1 ter, D5, H61, N35, D20) : 0 pour un nœud
 * d'une autre organisation que celle de l'identité (ADR-004 : l'organisation est celle de l'adresse).
 */
export function nodeLevelOf(caller: Caller, chain: NodeChain): AccessLevel {
  if (chain.node.orgId !== caller.orgId) return NONE
  const lineage = lineageOf(chain)
  const placed = placedOwner(chain, lineage)
  const owner = placed?.owner ?? null
  // (1 ter) la personne d'un espace personnel gère ses nœuds avant toute règle, de personne, d'équipe ou d'organisation,
  // comme ses comptes (`ownsPersonalAccount`) : partager un dossier de son Privé avec sa propre équipe ne lui retire
  // rien (décidé par Alexis le 18/12/2026). Son propriétaire est celui du nœud, où qu'il soit rangé ; aucune règle n'est
  // lue, d'où sa place avant le plancher.
  if (owner?.kind === "user" && owner.userId === caller.userId) return MANAGE
  // D5, H61, N35 : dans un espace personnel, seules comptent les règles posées sur le nœud qui porte
  // la personne comme propriétaire, ou en dessous ; sous une équipe, une règle de la racine est ignorée.
  const floor = floorOf(placed, lineage)
  // ADR-014 : une règle d'organisation ne compte pas dans un espace personnel (HN-E05S10e-13).
  const orgCounts = owner?.kind !== "user"
  // (1) administrateur, ou staff avec un accès en cours : gestion, sauf dans un espace personnel.
  if (owner && owner.kind !== "user" && caller.isOrgAdmin) return MANAGE
  const depths = new Map(lineage.map((n) => [n.id, nodeDepth(n.path)]))
  // Une règle au-dessus du plancher est ignorée, comme si elle n'existait pas : ni comptée, ni nommant un responsable.
  const rules = chain.rules.filter((rule) => (depths.get(rule.targetId) ?? -1) >= floor)
  // (1 bis) une règle qui le nomme, n'importe où dans la chaîne sous le plancher, lui retire la gestion.
  if (leadKeepsManage(caller, owner, rules)) return MANAGE
  // (2) le nœud le plus proche, lui compris et sous le plancher, qui porte une règle visant la
  // personne, ses équipes ou l'organisation ; la règle la plus proche l'emporte, même plus basse, et à
  // ce nœud la personne, puis ses équipes, puis l'organisation (ADR-014).
  const counted = rules.filter((rule) => aimsAt(caller, rule, orgCounts))
  const nearest = counted.length > 0 ? Math.max(...counted.map((rule) => depths.get(rule.targetId) ?? 0)) : null
  const closest = counted.filter((rule) => depths.get(rule.targetId) === nearest)
  const precise = closest.filter((rule) => rule.org !== true)
  if (precise.length > 0) return strongest(caller, precise, NONE)
  // (3) sans règle de la personne ni de ses équipes : le propriétaire effectif décide, et une règle
  // d'organisation au plus proche ouvre au-delà, sans rien retirer (HN-E05S10e-12).
  const byOwner = ownerDefault(caller, owner)
  const byOrg = highest(closest, NONE)
  return byOrg > byOwner ? byOrg : byOwner
}

/**
 * Les règles que `nodeLevelOf` compte sur une chaîne : sous le plancher de son espace, sans celle d'organisation dans un
 * espace personnel (ADR-014). Ce que voit l'exposition d'un nœud (`nodeExposure`) : une règle ignorée n'ouvre rien.
 */
function countedRules(chain: NodeChain): RuleFact[] {
  const lineage = lineageOf(chain)
  const placed = placedOwner(chain, lineage)
  const floor = floorOf(placed, lineage)
  const orgCounts = placed?.owner.kind !== "user"
  const depths = new Map(lineage.map((n) => [n.id, nodeDepth(n.path)]))
  return chain.rules.filter((rule) => (depths.get(rule.targetId) ?? -1) >= floor && (orgCounts || rule.org !== true))
}

/** Un membre que rien ne nomme, d'une équipe (`teamId`) ou d'aucune : ce que lit l'équipe, ou toute l'organisation. */
function plainMember(orgId: string, teamId: string | null): Caller {
  return { userId: "", orgId, isOrgAdmin: false, teamIds: new Set(teamId === null ? [] : [teamId]), ledTeamIds: new Set() }
}

/** Les équipes nommées par une règle comptée d'une des chaînes, hors de l'équipe propriétaire. */
function ruledTeams(chains: readonly NodeChain[]): string[] {
  const ids = new Set<string>()
  for (const chain of chains) {
    const owner = effectiveOwner(chain)
    for (const rule of countedRules(chain)) if (rule.teamId !== null && !(owner?.kind === "team" && owner.teamId === rule.teamId)) ids.add(rule.teamId)
  }
  return [...ids]
}

/** Ce que lit toute l'organisation hors de Tout le monde, où elle lit par l'espace même : 0 dans un espace personnel. */
function orgLevel(orgId: string, chain: NodeChain): AccessLevel {
  return effectiveOwner(chain)?.kind === "org" ? NONE : nodeLevelOf(plainMember(orgId, null), chain)
}

/**
 * Ce qu'un déplacement change pour les sujets nommés (`moveLevels`) : le niveau d'un membre que rien d'autre ne nomme,
 * avant et après, pour chaque équipe qu'une règle comptée nomme d'un côté ou de l'autre (hors de l'équipe propriétaire),
 * et pour toute l'organisation.
 */
export function subjectPairs(orgId: string, before: NodeChain, after: NodeChain) {
  const pair = (who: Caller) => ({ before: nodeLevelOf(who, before), after: nodeLevelOf(who, after) })
  return {
    teams: new Map(ruledTeams([before, after]).map((teamId) => [teamId, pair(plainMember(orgId, teamId))])),
    org: { before: orgLevel(orgId, before), after: orgLevel(orgId, after) },
  }
}

/**
 * Ce qu'un nœud ouvre au-delà de son espace (décidé par Alexis le 14/12/2026 : la réponse dit à l'assistant à qui le
 * contenu est exposé) : pour chaque équipe et chaque personne qu'une règle comptée nomme, le niveau qu'en reçoit un
 * membre que rien d'autre ne nomme, quand il dépasse celui de tout membre ; `org`, ce que lit toute l'organisation hors
 * de Tout le monde ; `through`, les chemins des nœuds qui portent ces règles. Ni l'appelant (`viewer`) ni la personne
 * d'un espace personnel n'y figurent, ni l'équipe propriétaire. Sans partage, tout est vide.
 */
export type NodeExposure = { teams: Map<string, AccessLevel>; people: Map<string, AccessLevel>; org: AccessLevel; through: string[] }

export function exposureOf(viewer: { userId: string; orgId: string }, chain: NodeChain): NodeExposure {
  const owner = effectiveOwner(chain)
  const anyone = plainMember(viewer.orgId, null)
  const baseline = nodeLevelOf(anyone, chain)
  const rules = countedRules(chain)
  const teams = new Map<string, AccessLevel>()
  for (const teamId of ruledTeams([chain])) {
    const level = nodeLevelOf(plainMember(viewer.orgId, teamId), chain)
    if (level > baseline) teams.set(teamId, level)
  }
  const people = new Map<string, AccessLevel>()
  for (const userId of new Set(rules.flatMap((rule) => (rule.userId === null ? [] : [rule.userId])))) {
    if (userId === viewer.userId || (owner?.kind === "user" && owner.userId === userId)) continue
    const level = nodeLevelOf({ ...anyone, userId }, chain)
    if (level > baseline) people.set(userId, level)
  }
  const org = orgLevel(viewer.orgId, chain)
  const paths = new Map([chain.node, ...chain.ancestors].map((node) => [node.id, node.path]))
  const opens = (rule: RuleFact) =>
    (rule.teamId !== null && teams.has(rule.teamId)) || (rule.userId !== null && people.has(rule.userId)) || (rule.org === true && org > NONE)
  const through = [...new Set(rules.filter(opens).flatMap((rule) => paths.get(rule.targetId) ?? []))].sort()
  return { teams, people, org, through }
}

/**
 * Sans règle, le propriétaire d'un compte décide (H67) : un compte d'organisation se lit, un compte d'équipe sert ses
 * membres jusqu'aux fonctions sensibles, comme avant le niveau sensible (son responsable le gère) ; un compte personnel
 * ne s'ouvre à un autre que par une règle (sa personne le gère avant toute règle, `ownsPersonalAccount`).
 */
function accountOwnerDefault(caller: Caller, owner: Owner): AccountLevel {
  if (owner.kind === "org") return ACCOUNT_LEVELS.read
  if (owner.kind === "team" && owner.teamId !== null) {
    if (caller.ledTeamIds.has(owner.teamId)) return ACCOUNT_LEVELS.manage
    return caller.teamIds.has(owner.teamId) ? ACCOUNT_LEVELS.sensitive : ACCOUNT_LEVELS.none
  }
  return ACCOUNT_LEVELS.none
}

/**
 * La personne nommée par une règle (`userId`) est celle de l'espace personnel qui porte le nœud (`owner`) : une telle règle
 * ne changerait rien, elle le gère avant toute règle ((1 ter) de `nodeLevelOf`), et le service la refuse (`owner_subject`).
 */
export function namesPrivateOwner(owner: { kind: Owner["kind"]; userId?: string | null } | null, userId: string | null): boolean {
  return owner?.kind === "user" && userId !== null && owner.userId === userId.toLowerCase()
}

/** La personne d'un compte personnel : elle le gère, quelle que soit la règle (décidé le 19/10, #68). */
function ownsPersonalAccount(caller: Caller, owner: Owner): boolean {
  return owner.kind === "user" && owner.userId === caller.userId
}

/**
 * Niveau de l'appelant sur un compte (H67), sur l'échelle des comptes (`ACCOUNT_LEVELS`) : même calcul qu'un nœud,
 * sans héritage. Les règles comptées sont celles de l'organisation du compte (M02) : un compte d'une autre organisation
 * vaut 0, et `readAccountFacts` ne lit que les règles de l'organisation de l'identité (précondition des `facts`). La
 * règle qui nomme la personne, puis celles de ses équipes, décident ; sans elles, le défaut du propriétaire, qu'une
 * règle d'organisation ouvre au-delà sans rien retirer, comme sur un nœud (ADR-014 ; `droits-d-acces.md` § Partage
 * d'un compte de connecteur). Le propriétaire d'un compte personnel y échappe : il le gère avant toute règle, de
 * personne, d'équipe ou d'organisation, sur toutes les surfaces (décidé le 19/10) ; partager son compte à sa propre
 * équipe ne lui en retire donc pas la gestion. Même calcul, étape par étape et dans le même ordre, que
 * `platform.account_level_of` (migration 20261229101500), qui juge en base l'auteur d'une règle de compte. Un membre de
 * l'équipe plateforme n'a aucun niveau sur les comptes d'un connecteur qui lui est fermé chez ce client
 * (`closedConnectors`, `acces-de-l-equipe-plateforme.md`), quels que soient son rôle et les partages ; le sien lui reste.
 * Seul écart avec la base, vers le plus fermé : un compte d'un connecteur dont les comptes ne se partagent jamais
 * (`neverShared`, `accountsNeverShared` de sa déclaration, que la base ne connaît pas) vaut 0 pour tout autre que sa
 * personne, administrateur compris, quelle que soit la règle déjà en base.
 */
export function accountLevelOf(caller: Caller, facts: AccountFacts): AccountLevel {
  const { account } = facts
  if (account.orgId !== caller.orgId) return ACCOUNT_LEVELS.none
  if (ownsPersonalAccount(caller, account.owner)) return ACCOUNT_LEVELS.manage
  if (closedTo(caller, account)) return ACCOUNT_LEVELS.none
  // Un compte jamais partagé : hors de sa personne, ni règle, ni équipe, ni administration n'ouvre rien.
  if (account.neverShared) return ACCOUNT_LEVELS.none
  if (account.owner.kind !== "user" && caller.isOrgAdmin) return ACCOUNT_LEVELS.manage
  const rules = facts.rules.filter((rule) => rule.targetId === account.id)
  if (leadKeepsManage(caller, account.owner, rules)) return ACCOUNT_LEVELS.manage
  const counted = rules.filter((rule) => aimsAt(caller, rule, true))
  const precise = counted.filter((rule) => rule.org !== true)
  if (precise.length > 0) return strongest(caller, precise, ACCOUNT_LEVELS.none)
  const byOwner = accountOwnerDefault(caller, account.owner)
  const byOrg = highest(counted, ACCOUNT_LEVELS.none)
  return byOrg > byOwner ? byOrg : byOwner
}

/** Un compte du client d'un connecteur fermé à l'appelant (`closedConnectors`) ; le sien ne l'est jamais. */
function closedTo(caller: Caller, account: Pick<AccountFact, "owner" | "connector">): boolean {
  return !ownsPersonalAccount(caller, account.owner) && caller.closedConnectors?.has(account.connector) === true
}

/**
 * Le compte personnel d'une personne qui n'est plus membre de l'organisation (`ownerLeft`, lu par `accountRows`) : son
 * administrateur le supprime ou retire ses partages, sans jamais s'en servir (décidé par Alexis le 15/12/2026).
 * L'administrateur, c'est celui de l'organisation ou l'équipe plateforme sous un accès en cours (`isOrgAdmin`, décidé
 * par Alexis le 18/12/2026) ; jamais un accès révoqué, un membre simple, ni un membre de l'équipe plateforme sur un
 * connecteur qui lui est fermé (`closedTo`, comme le niveau). Un droit à part du niveau, qui n'en donne
 * aucun : `accountLevelOf` ne change pas, et l'administrateur garde sur ce compte le niveau que lui donnent les règles
 * posées avant le départ (0 sans elles, la lecture par une règle d'organisation). Ce niveau, le sien comme celui de
 * quiconque, ne permet plus de s'en servir : l'appel refuse le compte (`named_owner_left`), et le test, le secret, le
 * libellé ou l'état aussi (`managedAccount`), même à une règle de gestion. Le compte d'un membre présent reste hors de
 * sa portée.
 */
export function departedAccountCleanup(caller: Caller, account: AccountFact & { ownerLeft: boolean }): boolean {
  return caller.isOrgAdmin && account.orgId === caller.orgId && account.owner.kind === "user" && account.ownerLeft && !closedTo(caller, account)
}

/**
 * L'appelant peut-il supprimer ce compte ou en retirer les partages sans s'en servir (`departedAccountCleanup`) : son
 * administrateur, sur le compte personnel d'une personne qui n'est plus membre (`ownerLeft`, lu par `accountRows`).
 * Précondition : le compte lu dans l'organisation de l'identité. Servi par `access.ts`.
 */
export function mayCleanDepartedAccount(identity: Identity, account: Omit<AccountFact, "orgId"> & { ownerLeft: boolean }): boolean {
  return departedAccountCleanup(callerOf(identity), { ...account, orgId: identity.org.id })
}

/** Rendre personnel ce qui ne l'était pas : propriétaire effectif `user` après, pas avant. */
function becomesPersonal(before: Owner | null, after: Owner | null): boolean {
  return after?.kind === "user" && before?.kind !== "user"
}

/**
 * Poser `owner` sur un compte (N30, N37 ; HN-E01S07-10) : la gestion sur la ligne d'avant et sur la
 * ligne écrite ; rendre personnel un compte qui ne l'était pas, l'administrateur seulement.
 * Précondition : `facts` lus par `readAccountFacts` dans l'organisation de l'appelant (un compte n'a
 * pas d'ancêtre : ses faits sont complets).
 */
export function accountOwnerChangeAllowed(caller: Caller, facts: AccountFacts, owner: Owner): boolean {
  if (becomesPersonal(facts.account.owner, owner) && !caller.isOrgAdmin) return false
  const written: AccountFacts = { ...facts, account: { ...facts.account, owner } }
  return accountLevelOf(caller, facts) === ACCOUNT_LEVELS.manage && accountLevelOf(caller, written) === ACCOUNT_LEVELS.manage
}
