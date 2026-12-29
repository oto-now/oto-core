// Règles d'accès sur un nœud (E05-S03 : AC15 à AC17, AC19 ; H65, H66, H68, fiche D4). Les niveaux
// viennent d'`access.ts` (`nodeLevel`, `nodeLevels`, `requireNodeLevel`, `nodeOwner`), jamais
// recalculés ici. Ce module décide et filtre avant sa requête (E01-S07c, ADR-012 § 3) : un nœud se
// lit au niveau 1, une règle se pose ou se retire au niveau 3 (`share`), `manage` est réservé à
// `isOrgAdmin` (fiche D4, N6), le sujet est de l'organisation ; la RLS d'`access_rules` reste la
// seconde barrière. Un refus dit à qui demander (H68).
//
// Face SQL (E01-S10, lot e1b1) : chaque opération tient en une transaction (`inTransaction`, M32), ses
// lectures, ses décisions et ses écritures (AC-x4), en paramètres liés. Les décisions d'`access.ts` et
// l'annuaire la reprennent par `db` (un `tx` sous la même session reprend la transaction ouverte,
// `server/sql.ts`), depuis que tous deux lisent par la face SQL : une transaction n'attend aucune
// entrée-sortie extérieure (`supabase-patterns.md § Couplage à Supabase (ADR-012)`, HN-E01S10-e1b1-1).
//
// Repris de la maquette (`mcp-test/src/proto/identity.ts` l. 105-110, `describeTeam`) : le
// propriétaire décrit comme « équipe X (responsable : Y) ». Retiré : l'admin qui lit tout, personnel
// compris (H66 (1), fiche D5), et le calcul des droits (`canRead`, `canWrite` : calculés par
// `access-levels.ts`, E01-S07).
import {
  ACCESS_LEVEL_NAMES,
  nodePathSchema,
  setAccountRuleSchema,
  setNodeRuleSchema,
  type AccessLevelName,
  type AccountLevelName,
  type AccountRuleSubject,
  type NodeRulesView,
  type RuledNodeView,
  type RuleSubject,
} from "../schemas"
import {
  ACCESS_LEVELS,
  ACCOUNT_LEVELS,
  accountLevel,
  isOrgAdmin,
  mayCleanDepartedAccount,
  nodeLevel,
  nodeLevels,
  nodeOwner,
  refusePrivateOwnerRule,
  requireAccountLevel,
  requireNodeLevel,
  unknownPath,
  type AccessLevel,
  type AccountLevel,
  type NodeAction,
  type Owner,
} from "./access"
import { namedAccountRules } from "./account-rule-names"
import { accountsNeverShared, sharingNoticeOf } from "./catalog/connector-source"
import { accountOwner, accountRows, departedAccountRefusal, neverSharedRefusal } from "./connectors/account-rows"
import { isClosedToCaller } from "./connectors/staff-closed"
import { sharingNoticeRefusal, type NoticeSubject } from "./connectors/sharing-notice"
import type { PlatformDb } from "./db"
import { leadNames, memberDirectory, memberDirectoryIn, ruleSubjects, teamsWithLeads } from "./directory"
import { refuseOwnerTeamBelowOrg, teamPeople } from "./team-people"
import { changedMeanwhile, inTransaction, invalidInput, isPlatformError, PlatformError } from "./errors"
import type { Identity } from "./identity"
import { parseId, requireAdmin, type Mutation } from "./members"
import type { Tx } from "./sql"
import { ownerOnlyShareRefusal, sharedByOwnerOnly } from "./connectors/owner-only-share"

type NodeRef = { id: string; path: string; title: string }

type RuleRow = { id: string; subject_team_id: string | null; subject_user_id: string | null; subject_org: boolean; level: string }

/** Le client de l'opération et sa transaction ouverte (`inTransaction`), que les décisions d'`access.ts` reprennent par `db`. */
export type InOperation = { db: PlatformDb; sql: Tx }

/** Le niveau d'une règle lu en base, nommé comme `ACCESS_LEVEL_NAMES` ; toute autre valeur : `none`. */
function levelName(value: string): AccessLevelName {
  return ACCESS_LEVEL_NAMES.find((name) => name === value) ?? "none"
}

/** Les règles d'un nœud changées entre la lecture et l'écriture du service (HN-E05S03-39, HN-E01S07-6). */
function rulesChanged(path: string): string {
  return `The rules of ${path} changed meanwhile: reload them and try again.`
}

/**
 * Un nœud que l'appelant lit, par son chemin, et son niveau, décidé ici (`nodeLevel`) et non par la
 * RLS. Inconnu, invisible (niveau 0, H68) ou mal formé : la même réponse, `not_found`, pour que
 * l'écran dise la même phrase dans les trois cas (AC16). Avec une action, le niveau qu'elle exige, et
 * son refus qui dit à qui demander (`requireNodeLevel`). `sql` : la transaction de l'opération, que la
 * décision d'`access.ts` reprend par `db`.
 */
async function readNode({ db, sql }: InOperation, identity: Identity, path: string, action?: NodeAction): Promise<NodeRef & { level: AccessLevel }> {
  const parsed = nodePathSchema.safeParse(path)
  if (!parsed.success) throw new PlatformError("not_found", unknownPath(path))
  const [data] = await sql<NodeRef[]>`select id, path, title from platform.nodes where org_id = ${identity.org.id} and path = ${parsed.data}`
  if (!data) throw new PlatformError("not_found", unknownPath(parsed.data))
  const level = action ? await requireNodeLevel(db, identity, data, action) : await nodeLevel(db, identity, data.id)
  if (level === ACCESS_LEVELS.none) throw new PlatformError("not_found", unknownPath(parsed.data))
  return { ...data, level }
}

/**
 * Le panneau d'un nœud (AC16) : son propriétaire effectif (H52), le niveau de l'appelant, ses
 * règles (les équipes, puis les personnes, par nom), à part celle de toute l'organisation, l'accès
 * général (ADR-014), et, sur demande (`people`), les membres de l'équipe propriétaire avec leur niveau (1.4.12) et les
 * invités de l'équipe dont le dossier porte le nœud (`teamGuests`, pour ses membres et les administrateurs) : un calcul
 * de plus, que l'affichage d'une page ne paie pas ; sur demande aussi (`subjects`), les équipes et les membres qu'on peut
 * ajouter, déjà lus pour nommer les règles.
 */
export async function listNodeRules(db: PlatformDb, identity: Identity, path: string, options: { people?: boolean; subjects?: boolean; action?: NodeAction } = {}): Promise<NodeRulesView> {
  return inTransaction(db, "listNodeRules", (sql) => nodeRulesIn({ db, sql }, identity, path, options))
}

/**
 * Le panneau d'un nœud dans la transaction `sql` d'un appelant : celle d'un service qui lit encore autre chose du même
 * nœud (`node.access` et son lien public) sans ouvrir une seconde transaction (`supabase-patterns.md § Couplage à Supabase`).
 * `action` : le geste que l'appelant s'apprête à faire, exigé avant toute autre lecture (`node.share` : le refus précède
 * la résolution d'une personne dans l'annuaire).
 */
export async function nodeRulesIn({ db, sql }: InOperation, identity: Identity, path: string, options: { people?: boolean; subjects?: boolean; action?: NodeAction } = {}): Promise<NodeRulesView> {
  const node = await readNode({ db, sql }, identity, path, options.action)
  const [owner, [rules, teams], directory] = await Promise.all([
    nodeOwner(db, node.id),
    Promise.all([
      sql<RuleRow[]>`select id, subject_team_id, subject_user_id, subject_org, level from platform.access_rules where node_id = ${node.id}`,
      // Les responsables de chaque équipe (`team_members.role`, E05-S13), dans la même lecture.
      teamsWithLeads(sql, identity.org.id),
    ]),
    memberDirectory(db, identity.org.id),
  ])
  const teamOf = new Map(teams.map((team) => [team.id, team]))
  const nameOf = (userId: string | null) => directory.find((person) => person.userId === userId)?.name

  let ownerView: NodeRulesView["owner"] = { kind: "org" }
  const team = owner?.kind === "team" && owner.teamId ? teamOf.get(owner.teamId) : undefined
  // Les membres et l'accès par défaut de l'équipe propriétaire et de toute l'organisation, sur demande (`people`), hors Privé.
  const owned = options.people && owner && owner.kind !== "user" ? await teamPeople(db, identity, { nodeId: node.id, path: node.path, team: team ?? null, rules, nameOf }) : { people: [], team: null }
  if (owner?.kind === "team") {
    const names = leadNames(team?.leads ?? [], (userId) => nameOf(userId))
    const led = names.length > 0
    ownerView = { kind: "team", teamId: team?.id, teamName: team?.name, leadName: led ? names.join(", ") : undefined, leadCount: led ? names.length : undefined }
  } else if (owner?.kind === "user") {
    ownerView = { kind: "user", userId: owner.userId ?? undefined, userName: nameOf(owner.userId) }
  }

  const view = (rule: RuleRow): NodeRulesView["rules"][number] => {
    const subject = rule.subject_team_id
      ? { kind: "team" as const, id: rule.subject_team_id, name: teamOf.get(rule.subject_team_id)?.name ?? rule.subject_team_id }
      : { kind: "user" as const, id: rule.subject_user_id ?? "", name: nameOf(rule.subject_user_id) ?? rule.subject_user_id ?? "" }
    return { id: rule.id, subject, level: levelName(rule.level) }
  }
  const general = rules.find((rule) => rule.subject_org)
  return {
    path: node.path,
    title: node.title,
    owner: ownerView,
    viewerLevel: node.level,
    rules: rules
      .filter((rule) => !rule.subject_org)
      .map(view)
      .sort((a, b) => Number(a.subject.kind === "user") - Number(b.subject.kind === "user") || a.subject.name.localeCompare(b.subject.name, "fr")),
    general: general ? { id: general.id, level: levelName(general.level) } : null,
    ...owned,
    ...(options.subjects ? { subjects: ruleSubjects(identity.org.name, teams, directory) } : {}),
  }
}

/**
 * Les nœuds que l'appelant lit (niveau 1 au moins, calculé par `nodeLevels`) et qui portent au moins
 * une règle, par chemin (AC15). Une liste compare `nodeLevels` à la lecture seulement
 * (`security-patterns.md § Droits dans le service`).
 */
export async function listRuledNodes(db: PlatformDb, identity: Identity): Promise<RuledNodeView[]> {
  return inTransaction(db, "listRuledNodes", async (sql) => {
    const rules = await sql<{ node_id: string }[]>`select node_id from platform.access_rules where org_id = ${identity.org.id} and node_id is not null`
    const counts = new Map<string, number>()
    for (const rule of rules) counts.set(rule.node_id, (counts.get(rule.node_id) ?? 0) + 1)
    if (counts.size === 0) return []
    // Les titres des seuls nœuds lus : la liste reste celle que la RLS de niveau servait.
    const levels = await nodeLevels(db, identity, [...counts.keys()])
    const readable = [...counts.keys()].filter((id) => (levels.get(id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read)
    if (readable.length === 0) return []
    const nodes = await sql<NodeRef[]>`select id, path, title from platform.nodes where org_id = ${identity.org.id} and id = any(${readable})`
    return nodes
      .map((node) => ({ path: node.path, title: node.title, rulesCount: counts.get(node.id) ?? 0 }))
      .sort((a, b) => a.path.localeCompare(b.path))
  })
}

/** Le sujet d'une règle est une équipe ou un membre de l'organisation (AC17) : un identifiant forgé est refusé. */
async function requireSubject(sql: Tx, identity: Identity, subject: RuleSubject): Promise<void> {
  const [found] =
    subject.kind === "team"
      ? await sql`select id from platform.teams where id = ${subject.id} and org_id = ${identity.org.id}`
      : await sql`select user_id from platform.members where user_id = ${subject.id} and org_id = ${identity.org.id}`
  if (!found) throw new PlatformError("invalid_arguments", `No ${subject.kind} ${subject.id} in ${identity.org.name}.`)
}

/**
 * Une règle à poser : sa cible (un nœud ou un compte, par sa colonne), son sujet (une équipe, une personne ou toute
 * l'organisation, ADR-014 ; sur un compte aussi depuis le partage des comptes), son niveau (`sensitive` sur un compte
 * seulement, contrainte `access_rules_level_check`).
 */
type RuleWrite = { target: { column: "node_id" | "account_id"; id: string }; subject: RuleSubject | { kind: "org" }; level: AccessLevelName | AccountLevelName }

/**
 * Pose la règle du sujet sur la cible, ou remplace son niveau (AC17, fiche D4), dans la transaction de
 * l'opération (E01-S10, AC-x4) : relit la règle du couple cible-sujet, puis met à jour `level` ou insère — pas
 * d'upsert, `access_rules` n'accorde que `update (level)` (N15). Posée entre la lecture et l'insertion
 * (l'insertion n'écrit rien : `on conflict do nothing`), son niveau est remplacé ; déjà retirée aussi,
 * la page ne montre plus les règles de la cible, c'est un conflit (« Rechargez la page »), ni une panne
 * ni un refus (HN-E05S03-39, HN-E01S07-6). Une mise à jour sans ligne n'est jamais un succès muet.
 */
export async function saveRule(
  sql: Tx,
  identity: Identity,
  rule: RuleWrite,
  changed: { context: string; message: string },
): Promise<{ id: string; created: boolean }> {
  const { target, subject, level } = rule
  const targetColumn = sql(target.column)
  const subjectColumn = sql(subject.kind === "team" ? "subject_team_id" : subject.kind === "user" ? "subject_user_id" : "subject_org")
  // La règle de toute l'organisation se reconnaît à `subject_org` vrai.
  const subjectValue = subject.kind === "org" ? true : subject.id
  const current = async () => {
    const [found] = await sql<{ id: string }[]>`
      select id from platform.access_rules where ${targetColumn} = ${target.id} and ${subjectColumn} = ${subjectValue}`
    return found
  }
  const replace = async (id: string) => {
    const updated = await sql`update platform.access_rules set level = ${level} where id = ${id} returning id`
    if (updated.length === 0) throw changedMeanwhile(changed.context, id, changed.message)
    return { id, created: false }
  }
  const existing = await current()
  if (existing) return replace(existing.id)
  const [inserted] = await sql<{ id: string }[]>`
    insert into platform.access_rules (org_id, ${targetColumn}, ${subjectColumn}, level, created_by)
    values (${identity.org.id}, ${target.id}, ${subjectValue}, ${level}, ${identity.user.id})
    on conflict do nothing
    returning id`
  if (inserted) return { id: inserted.id, created: true }
  const raced = await current()
  if (!raced) throw changedMeanwhile(changed.context, target.id, changed.message)
  return replace(raced.id)
}

/**
 * Pose une règle, ou remplace le niveau de la règle du même sujet (AC17, fiche D4), par `saveRule`
 * une fois le nœud géré, le sujet admis (jamais la personne d'un espace personnel sur son propre nœud,
 * `owner_subject`), le niveau permis et le sujet reconnu.
 */
export async function setNodeRule(
  db: PlatformDb,
  identity: Identity,
  input: unknown,
): Promise<Mutation<{ id: string; path: string; subject: RuleSubject; level: AccessLevelName; created: boolean }>> {
  const parsed = setNodeRuleSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { path, subject, level } = parsed.data
  return inTransaction(db, "setNodeRule", async (sql) => {
    const node = await readNode({ db, sql }, identity, path, "share")
    const owner = await nodeOwner(db, node.id)
    if (subject.kind === "user") refusePrivateOwnerRule(owner, subject.id, node.path)
    if (level === "manage") requireAdmin(identity, "grant the manage level")
    await requireSubject(sql, identity, subject)
    const teamId = owner?.kind === "team" ? owner.teamId : null
    if (subject.kind === "team" && subject.id === teamId) await refuseOwnerTeamBelowOrg(db, identity, node, level)

    const target = { column: "node_id" as const, id: node.id }
    const saved = await saveRule(sql, identity, { target, subject, level }, { context: "setNodeRule", message: rulesChanged(node.path) })
    return { data: { id: saved.id, path: node.path, subject, level, created: saved.created }, target: node.path, teamId }
  })
}

/**
 * Retire une règle d'un nœud (AC17) ; il faut la gestion du nœud, comme pour la poser. La règle d'un
 * nœud que l'appelant ne lit pas est introuvable, comme une règle inconnue : le refus ne nomme pas le
 * chemin du nœud (H68). La règle et son nœud se lisent l'une après l'autre, dans la transaction de
 * l'opération.
 */
export async function removeRule(db: PlatformDb, identity: Identity, ruleId: unknown): Promise<Mutation<{ id: string; path: string }>> {
  const id = parseId(ruleId, "rule")
  const unknownRule = () => new PlatformError("not_found", `No rule ${id} on a node of ${identity.org.name}.`)
  return inTransaction(db, "removeRule", async (sql) => {
    const [rule] = await sql<{ id: string; node_id: string | null }[]>`select id, node_id from platform.access_rules where id = ${id} and org_id = ${identity.org.id}`
    const nodeId = rule?.node_id
    if (!nodeId) throw unknownRule()
    const [node] = await sql<NodeRef[]>`select id, path, title from platform.nodes where id = ${nodeId}`
    if (!node) throw unknownRule()
    await requireNodeLevel(db, identity, node, "share").catch((refusal: unknown) => {
      throw isPlatformError(refusal) && refusal.code === "not_found" ? unknownRule() : refusal
    })
    // L'équipe propriétaire effective, pour le journal (H07), lue avant l'écriture : sa panne ne rend jamais une erreur sur
    // une base déjà changée.
    const owner = await nodeOwner(db, node.id)
    const teamId = owner?.kind === "team" ? owner.teamId : null

    const deleted = await sql`delete from platform.access_rules where id = ${id} returning id`
    if (deleted.length === 0) throw changedMeanwhile("removeRule", id, rulesChanged(node.path))
    return { data: { id, path: node.path }, target: node.path, teamId }
  })
}

// ------------------------------------------------------------------ Règles d'un compte (E08-S06, N10)
// Sur le modèle des règles d'un nœud : un compte se lit au niveau 1, une règle s'y pose ou s'en retire à
// la gestion du compte (`requireAccountLevel`, H67), `manage` réservé à `isOrgAdmin` (fiche D4), le
// sujet est de l'organisation, ou l'organisation entière (`droits-d-acces.md` § Partage d'un compte de connecteur) ;
// tout est décidé avant la requête (H123). Un compte n'hérite de rien : la règle du sujet sur le compte même décide,
// sinon les défauts de H67. Les niveaux sont ceux de l'échelle des comptes (`ACCOUNT_LEVELS`, `sensitive` compris).
// Chaque règle posée ou retirée sur un compte entre au journal des partages (`account_share_events`), par déclencheur,
// dans la transaction qui l'écrit ; qui gère le compte le lit (`listAccountShareJournal`).

/** Une règle d'un compte : son sujet nommé et son niveau, sur l'échelle des comptes. */
export type AccountRuleView = { id: string; subject: { kind: "team" | "user"; id: string; name: string }; level: AccountLevelName }

/**
 * Les règles d'un compte telles que les lit le MCP admin : le compte, son propriétaire, le niveau de l'appelant, les
 * règles des équipes et des personnes, et à part celle de toute l'organisation (`general`).
 */
export type AccountRulesView = {
  id: string
  label: string
  owner: Owner
  viewerLevel: AccountLevel
  rules: AccountRuleView[]
  general: { id: string; level: AccountLevelName } | null
}

/**
 * Une règle qui nommerait la personne d'un compte personnel ne changerait rien : elle le gère avant toute règle
 * (`accountLevelOf`, décidé le 19/10). Refusée avant toute écriture plutôt qu'écrite sans effet (décidé le 19/10).
 */
function ownerRuleRefusal(label: string): PlatformError {
  return new PlatformError(
    "invalid_arguments",
    `A rule naming the owner of the personal account « ${label} » would change nothing: its owner manages it whatever the rules. Share it with a team, another person or the whole organisation.`,
    { reason: "owner_subject" },
  )
}

function accountRulesChanged(label: string): string {
  return `The rules of account « ${label} » changed meanwhile: reload them and try again.`
}

/**
 * Le compte de l'organisation et son propriétaire (H67) ; le niveau `needed` exigé de l'appelant, sinon le
 * refus d'`access.ts`. Un compte invisible (niveau 0) répond comme un identifiant inconnu, sans son libellé (H68).
 * `cleanup` : la gestion, ou, sans elle, le droit de l'administrateur sur le compte personnel d'un membre parti
 * (`mayCleanDepartedAccount`), pour en lire et en retirer les partages, jamais pour s'en servir. `share` : la gestion,
 * pour poser une règle ; un compte jamais partagé (`accountsNeverShared`) la refuse avant tout calcul de niveau
 * (`never_shared`), à sa personne comme à l'administrateur, qui sait que le compte existe (`listUnsharedAccounts`) ; à un
 * autre membre, il reste inconnu. `share` refuse aussi le compte personnel hébergé d'une autre personne (`owner_only_share`), même
 * à qui le gère par une règle ; sans la gestion, le refus reste celui du niveau.
 */
export async function readAccount({ db, sql }: InOperation, identity: Identity, accountId: string, needed: AccountLevel | "cleanup" | "share") {
  const unknownAccount = () => new PlatformError("not_found", `Unknown account ${accountId}.`)
  const [row] = await accountRows(sql, identity.org.id, { id: accountId })
  if (!row) throw unknownAccount()
  const { kind, teamId, userId } = accountOwner(row)
  const owner: Owner = { kind, teamId, userId }
  if (needed === "share" && accountsNeverShared(row.connector) && ((isOrgAdmin(identity) && !isClosedToCaller(identity, row.connector)) || (kind === "user" && userId === identity.user.id))) throw neverSharedRefusal(row)
  if (needed === "share" && kind === "user" && userId !== identity.user.id && !row.owner_left && sharedByOwnerOnly(row.connector)) {
    // Le refus du niveau d'abord : qui ne gère pas le compte n'en apprend rien de plus.
    await readAccount({ db, sql }, identity, accountId, ACCOUNT_LEVELS.manage)
    throw ownerOnlyShareRefusal(row)
  }
  const departed = needed === "cleanup" && mayCleanDepartedAccount(identity, { id: row.id, connector: row.connector, owner, ownerLeft: row.owner_left })
  const level = departed
    ? await accountLevel(db, identity, row.id)
    : await requireAccountLevel(db, identity, { id: row.id, label: row.label }, typeof needed === "string" ? ACCOUNT_LEVELS.manage : needed).catch((refusal: unknown) => {
        throw isPlatformError(refusal) && refusal.code === "not_found" ? unknownAccount() : refusal
      })
  return { id: row.id, label: row.label, connector: row.connector, owner, ownerLeft: row.owner_left, level, teamId: kind === "team" ? teamId : null }
}

/**
 * Les règles d'un compte, pour qui le gère (`ACCOUNT_LEVELS.manage`, comme son journal des partages : la liste nomme
 * les personnes et les équipes avec qui il est partagé), et pour l'administrateur du compte personnel d'un membre parti,
 * qui en retire les partages (`cleanup`) : les équipes, puis les personnes, par nom (`namedAccountRules`). Un lecteur
 * sans la gestion reçoit le refus de `readAccount`.
 */
export async function listAccountRules(db: PlatformDb, identity: Identity, accountId: unknown): Promise<AccountRulesView> {
  const id = parseId(accountId, "account")
  return inTransaction(db, "listAccountRules", async (sql) => {
    const account = await readAccount({ db, sql }, identity, id, "cleanup")
    const named = (await namedAccountRules({ db, sql }, identity, [account.id])).get(account.id)
    return { id: account.id, label: account.label, owner: account.owner, viewerLevel: account.level, rules: named?.rules ?? [], general: named?.general ?? null }
  })
}

/** Le bénéficiaire d'une règle, nommé pour le rappel. */
async function noticeSubject(sql: Tx, identity: Identity, subject: AccountRuleSubject): Promise<NoticeSubject> {
  if (subject.kind === "org") return { kind: "org" }
  if (subject.kind === "team") {
    const [team] = await sql<{ name: string }[]>`select name from platform.teams where id = ${subject.id} and org_id = ${identity.org.id}`
    return { kind: "team", name: team?.name ?? subject.id }
  }
  const person = (await memberDirectoryIn(sql, identity.org.id)).find((member) => member.userId === subject.id)
  return { kind: "user", name: person?.name ?? subject.id }
}

/** Le rappel de l'hôte avant une règle qui ouvre un compte personnel, ou l'ouvre davantage : un refus à confirmer. Baisser un niveau n'en demande pas. */
async function askBeforeSharing(sql: Tx, identity: Identity, account: { id: string; connector: string }, { subject, level }: { subject: AccountRuleSubject; level: AccountLevelName }): Promise<void> {
  const notice = sharingNoticeOf(account.connector)
  if (!notice) return
  const [rule] = await sql<{ level: AccountLevelName }[]>`
    select level from platform.access_rules
     where account_id = ${account.id}
       and ${subject.kind === "org" ? sql`subject_org` : subject.kind === "team" ? sql`subject_team_id = ${subject.id}` : sql`subject_user_id = ${subject.id}`}`
  if (ACCOUNT_LEVELS[level] > ACCOUNT_LEVELS[rule?.level ?? "none"]) throw sharingNoticeRefusal(notice, await noticeSubject(sql, identity, subject))
}

/**
 * Pose une règle sur un compte, ou remplace le niveau de la règle du même sujet (`saveRule`, comme
 * `setNodeRule`) : pour une équipe, une personne ou toute l'organisation (`subject.kind` `org`, partage des comptes),
 * au niveau `read`, `write`, `sensitive` ou, par l'administrateur, `manage`. La gestion du compte est exigée avant
 * toute écriture ; sans elle, aucune requête d'écriture ne part. Une règle qui nommerait la personne d'un compte
 * personnel est refusée (`invalid_arguments`, `details.reason` `owner_subject`) : elle ne changerait rien. Toute règle sur
 * le compte personnel d'une personne partie de l'organisation (`owner_left`) est refusée (`forbidden`), quel que soit le
 * niveau de l'appelant, comme les autres gestes sur ce compte (`managedAccount`) : son administrateur en retire les
 * partages (`removeAccountRule`) ou le supprime. Aucune règle ne se pose ni ne change sur un compte d'un connecteur dont
 * les comptes ne se partagent jamais (`forbidden`, `never_shared`) ; une règle ancienne se retire. Un compte personnel dont
 * le connecteur a un rappel (`sharingNotices` de l'hôte) ne s'ouvre davantage qu'avec `confirm: true`. Le journal des partages en garde la trace (déclencheur).
 */
export async function setAccountRule(
  db: PlatformDb,
  identity: Identity,
  input: unknown,
): Promise<Mutation<{ id: string; accountId: string; label: string; subject: AccountRuleSubject; level: AccountLevelName; created: boolean }>> {
  const parsed = setAccountRuleSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { subject, level } = parsed.data
  return inTransaction(db, "setAccountRule", async (sql) => {
    const account = await readAccount({ db, sql }, identity, parsed.data.accountId, "share")
    if (account.ownerLeft) throw departedAccountRefusal("Sharing", account.label)
    if (account.owner.kind === "user" && subject.kind === "user" && subject.id === account.owner.userId) throw ownerRuleRefusal(account.label)
    if (level === "manage") requireAdmin(identity, "grant the manage level")
    if (subject.kind !== "org") await requireSubject(sql, identity, subject)
    if (account.owner.kind === "user" && parsed.data.confirm !== true) await askBeforeSharing(sql, identity, account, { subject, level })

    const target = { column: "account_id" as const, id: account.id }
    const saved = await saveRule(sql, identity, { target, subject, level }, { context: "setAccountRule", message: accountRulesChanged(account.label) })
    return {
      data: { id: saved.id, accountId: account.id, label: account.label, subject, level, created: saved.created },
      target: `account:${account.label}`,
      teamId: account.teamId,
    }
  })
}

/**
 * Retire une règle d'un compte, à la gestion du compte, comme on la pose, ou par l'administrateur du compte personnel
 * d'un membre parti (`cleanup`, `mayCleanDepartedAccount`), qui en retire les partages sans s'en servir. La règle d'un
 * compte que l'appelant ne voit pas est introuvable, comme une règle inconnue (H68). `removeRule` ne vise que les
 * règles d'un nœud : sa route et son écran restent ceux d'E05-S03.
 */
export async function removeAccountRule(db: PlatformDb, identity: Identity, ruleId: unknown): Promise<Mutation<{ id: string; accountId: string; label: string }>> {
  const id = parseId(ruleId, "rule")
  const unknownRule = () => new PlatformError("not_found", `No rule ${id} on an account of ${identity.org.name}.`)
  return inTransaction(db, "removeAccountRule", async (sql) => {
    const [rule] = await sql<{ id: string; account_id: string | null }[]>`select id, account_id from platform.access_rules where id = ${id} and org_id = ${identity.org.id}`
    const ruleAccount = rule?.account_id
    if (!ruleAccount) throw unknownRule()
    const account = await readAccount({ db, sql }, identity, ruleAccount, "cleanup").catch((refusal: unknown) => {
      throw isPlatformError(refusal) && refusal.code === "not_found" ? unknownRule() : refusal
    })
    const deleted = await sql`delete from platform.access_rules where id = ${id} returning id`
    if (deleted.length === 0) throw changedMeanwhile("removeAccountRule", id, accountRulesChanged(account.label))
    return { data: { id, accountId: account.id, label: account.label }, target: `account:${account.label}`, teamId: account.teamId }
  })
}
