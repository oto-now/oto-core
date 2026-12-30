// Les gestes sur un compte existant, réservés à qui le gère (`managedAccount`, décidé avant l'écriture) : le désactiver
// (AC9), le réactiver, le renommer et le décrire (`connecteurs-et-comptes.md` § Écran Connecteurs). Chaque écriture
// passe sous le rôle du serveur, qui seul modifie l'état, le libellé et la description d'un compte ; la réactivation
// revérifie ce que vérifie la création (`createAccount`, `accounts.ts`) : connecteur ouvert et capacités de l'hôte.
import { disableAccountSchema, type AccountView } from "../../schemas"
import { updateAccountSchema } from "../../schemas/connectors"
import { ACCOUNT_LEVELS } from "../access"
import type { DeclaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { fromDatabaseError, inTransaction, invalidInput, isUniqueViolation, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { holdAccountLimits, orgLimits, requireAccountCapacity, seatsConnector, type AccountOwnerRef, type LimitScope } from "../limits"
import { ownerNames } from "../directory"
import { connectorScopeFor } from "../private-connectors/served"
import type { Tx } from "../sql"
import { outdatedOf } from "./account-outdated"
import { accountOwner, accountRows, type AccountRow } from "./account-rows"
import { accountView, labelTaken, managedAccount, summary, type AccountSummary } from "./accounts"
import { openConnectorForAccount } from "./activations"
import { closedConnector } from "./adoption"
import { accessAsk, agreementIn, askOf, attachAgreement, requireAccountAgreement } from "./agreement"
import { accountFieldNames } from "./host-fields"
import { accountMode } from "./modes"
import { disconnectUnsharedAccount } from "./unshared-accounts"
import { holdsSeatIn, seatRequired, seatsMaxIn } from "./seat-guard"

/**
 * Désactive un compte (AC9) : réservé à qui le gère (la gestion : responsable d'un compte d'équipe,
 * administrateur d'un compte d'organisation, propriétaire d'un compte personnel), décidé avant
 * l'écriture. Inconnu ou invisible (niveau 0) : `not_found`. Déjà désactivé : rien n'est écrit. Une
 * écriture qui ne rend aucune ligne après la décision est un conflit (HN-E01S07-6). L'état d'un compte ne s'écrit
 * que sous le rôle du serveur. Un compte jamais partagé d'un autre, que l'administrateur ne gère pas mais débranche :
 * `disconnectUnsharedAccount`.
 */
export async function disableAccount(
  db: PlatformDb,
  identity: Identity,
  input: unknown,
): Promise<AccountSummary & { status: "disabled" }> {
  const parsed = disableAccountSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const id = parsed.data.account_id
  const unshared = await disconnectUnsharedAccount(db, identity, id)
  if (unshared) return { ...summary(unshared), status: "disabled" }
  const row = await managedAccount(db, identity, id, { service: "disableAccount", gesture: "Disabling" })
  if (row.status !== "disabled") {
    const updated = await inTransaction(
      db,
      "disableAccount: accounts update",
      (sql) => sql`update platform.accounts set status = 'disabled' where id = ${id} returning id`,
      "server",
    )
    // Aucune ligne après la décision : le compte a changé entre la lecture et l'écriture.
    if (updated.length === 0) {
      console.error(`[platform] disableAccount: no row written for account ${id}`)
      throw new PlatformError("conflict", `Account « ${row.label} » changed meanwhile. Reload it and retry.`)
    }
  }
  return { ...summary(row), status: "disabled" }
}

/** Le compte relu après une écriture du service, vu par qui le gère ; une ligne qui manque est une panne. */
async function managedView(db: PlatformDb, identity: Identity, id: string, service: string): Promise<AccountView> {
  const [row] = await inTransaction(db, `${service}: accounts`, (sql) => accountRows(sql, identity.org.id, { id }))
  if (!row) {
    console.error(`[platform] ${service}: account ${id} written but not read back`)
    throw new PlatformError("internal", "Internal error.")
  }
  const scope = await connectorScopeFor(db, identity, row.connector)
  return accountView(row, ACCOUNT_LEVELS.manage, await ownerNames(db, identity.org.id, [row]), scope.secretOrigin(row.connector))
}

/**
 * Renomme un compte, pose ou efface sa description (`PATCH admin/accounts/<id>`) : réservé à qui le gère, décidé avant
 * l'écriture (`managedAccount`). Aucun alias : l'ancien libellé ne désigne plus rien (un appel qui le nomme rend
 * `unknown_named`, avec les comptes utilisables). Refus : inconnu ou invisible (`not_found`), non géré (`forbidden`),
 * libellé vide ou de plus de 80 caractères, description de plus de 200 (`invalid_arguments`), libellé déjà pris par le
 * même propriétaire (`conflict`, `label_taken`). Écrit sous le rôle du serveur ; rend le compte tel que l'écran le lit.
 */
export async function updateAccount(db: PlatformDb, identity: Identity, input: unknown): Promise<AccountView> {
  const parsed = updateAccountSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const id = parsed.data.account_id
  const change = parsed.data.input
  await managedAccount(db, identity, id, { service: "updateAccount", gesture: "Changing" })
  // Une moitié de paire de substitution ne s'écrit jamais telle quelle : U+FFFD.
  const label = change.label?.toWellFormed() ?? null
  const description = change.description === undefined ? undefined : change.description ? change.description.toWellFormed() : null
  // `db.tx` et non `inTransaction` : la violation d'unicité se lit avant sa traduction (`label_taken`).
  const updated = await db
    .tx(
      (sql) => sql`
        update platform.accounts
           set label = coalesce(${label}::text, label),
               description = case when ${description !== undefined} then ${description ?? null}::text else description end
         where id = ${id} and org_id = ${identity.org.id}
         returning id`,
      "server",
    )
    .catch((error) => {
      if (isUniqueViolation(error)) throw labelTaken(label ?? "", identity.org.name)
      throw fromDatabaseError(error, "updateAccount: accounts update")
    })
  // Aucune ligne après la décision : le compte a disparu entre la lecture et l'écriture.
  if (updated.length === 0) {
    console.error(`[platform] updateAccount: no row written for account ${id}`)
    throw new PlatformError("conflict", `Account ${id} changed meanwhile. Reload it and retry.`)
  }
  return managedView(db, identity, id, "updateAccount")
}

/**
 * Ce que revérifie la réactivation d'un compte désactivé dans la transaction qui l'écrit, par `enableAccount`, par la
 * reconnexion d'un consentement (`keepConsent`, `consent.ts`) et par la liaison d'un compte hébergé (`hosted-link.ts`,
 * après la base, le compte déjà écrit) : les capacités de l'hôte pour un compte de plus (`requireAccountCapacity` :
 * `account_owner_kinds`, `accounts_per_owner_max`, qui ne compte ni un compte désactivé ni le compte lui-même), et, pour le compte personnel relié chez un tiers
 * d'un connecteur à sièges (`host_seats_max`), un siège valide de sa personne (`seat-guard.ts`), sans quoi un compte
 * `seat_removed` ou `member_removed` reviendrait sans siège. `seatless` : sans siège valide, l'appelant n'écrit rien et
 * refuse (`seatRequired`, hors de la transaction) ; au plafond, le refus de la limite ; une source de limites qui
 * répond sans `host_seats_max` pour un connecteur à sièges, pour un compte relié, `internal`. Les capacités de l'hôte
 * (`scope.limits`) sont lues avant la transaction, comme toute capacité. `served` : la liaison de la version servie d'un
 * connecteur privé (`AccountCapacity`), `null` pour tout autre.
 */
export async function reactivationRefusal(
  sql: Tx,
  scope: LimitScope,
  account: { id: string; connector: string; owner: AccountOwnerRef; served: string | null },
): Promise<"seatless" | null> {
  const { id, connector, owner, served } = account
  await requireAccountCapacity(sql, scope, { connector, owner, except: id, served })
  // Un connecteur à sièges : un compte personnel relié chez le tiers ne se réactive qu'avec un siège valide de sa personne.
  if (owner.kind !== "user" || owner.userId === null || !seatsConnector(connector)) return null
  const [{ linked }] = await sql<{ linked: boolean }[]>`select platform.account_linked_id(${id}) is not null as linked`
  // Le plafond lu seulement pour un compte relié : un compte jamais relié ne coûte rien à l'hôte, et une clé absente
  // ne le refuse pas (`internal` sinon, rien n'est écrit).
  const seatsMax = linked ? seatsMaxIn(scope.limits, scope.identity, connector) : null
  // Sous la ligne de membre de la personne, partagée jusqu'à l'écriture (`holds_host_seat`) : un retrait de la
  // désignation en cours finit avant, un retrait suivant désactive de nouveau ce compte.
  if (seatsMax !== null && !(await holdsSeatIn(sql, { orgId: scope.identity.org.id, userId: owner.userId, connector, max: seatsMax }))) return "seatless"
  return null
}

/**
 * Sort de la file des identifiants à supprimer chez le tiers (`hosted_releases`) celui du compte qu'une réactivation va
 * écrire, dans la même transaction et juste avant (`enableAccount`, `keepConsent`) ; la liaison le fait elle-même
 * (`link_hosted_account`). Rien pour un compte jamais relié. Sous le rôle du serveur.
 */
export async function keepHostedAccount(sql: Tx, id: string): Promise<void> {
  await sql`select platform.keep_hosted_account(${id}::uuid)`
}

/**
 * Vrai pour un compte qu'un connecteur privé a mis de côté en changeant de mode (`outdatedOf`, motif `mode`), et qu'une
 * écriture reprendrait sous la liaison servie : il n'était pas compté, il le redevient. Pas un compte
 * désactivé, qui ne l'est ni avant ni après : sa réactivation contrôle.
 */
export function takesBack(account: { status: string; secret_origin: string | null }, served: string | null): boolean {
  return account.status !== "disabled" && outdatedOf(account, served) === "mode"
}

/**
 * Le contrôle d'une clé posée sur un compte mis de côté (`takesBack`) : les capacités de l'hôte pour un compte de plus
 * (`requireAccountCapacity`), lues ici, hors de la transaction qui l'écrit, et à appeler en tête de celle-ci. Pour tout
 * autre compte, rien n'est lu ni contrôlé.
 */
export async function takenBackGuard(db: PlatformDb, identity: Identity, account: AccountRow, served: string | null): Promise<(sql: Tx) => Promise<void>> {
  if (!takesBack(account, served)) return async () => undefined
  const scope: LimitScope = { db, identity, limits: await orgLimits(identity.org) }
  return (sql) => requireAccountCapacity(sql, scope, { connector: account.connector, owner: accountOwner(account), except: account.id, served })
}

/** Un compte personnel de plus pour un connecteur : les capacités de l'hôte (`scope`), lues avant la transaction, et son propriétaire. */
export type PersonalCapacity = { scope: LimitScope; connector: string; owner: AccountOwnerRef }

/** Les capacités de l'hôte pour un compte personnel de la personne connectée, lues hors de la transaction qui l'écrira. */
export async function personalCapacity(db: PlatformDb, identity: Identity, connector: string): Promise<PersonalCapacity> {
  return { scope: { db, identity, limits: await orgLimits(identity.org) }, connector, owner: { kind: "user", teamId: null, userId: identity.user.id } }
}

/**
 * Les capacités de l'hôte pour un compte personnel de la personne connectée et le plafond de sièges du connecteur qu'elles
 * donnent (`seatsMaxIn`), d'une seule lecture chez l'hôte : la liaison d'un compte hébergé lit l'un et l'autre.
 */
export async function personalSeating(db: PlatformDb, identity: Identity, connector: string): Promise<{ capacity: PersonalCapacity; seatsMax: number | null }> {
  const capacity = await personalCapacity(db, identity, connector)
  return { capacity, seatsMax: seatsMaxIn(capacity.scope.limits, identity, connector) }
}

/**
 * Le contrôle d'un compte qu'une écriture de la base choisit et écrit actif (la liaison d'un compte hébergé,
 * `link_hosted_account`), dans la même transaction. Avant l'écriture : le verrou des limites, dans l'ordre du retrait d'un
 * siège (organisation, ligne de membre, identifiants), puis l'état des comptes du propriétaire. Rend le contrôle à
 * appeler après l'écriture avec le compte écrit : neuf, les capacités de sa création (`requireAccountCapacity`, comme
 * `createAccount`) ; désactivé, celles de sa réactivation (`reactivationRefusal`, comme `enableAccount`) ; déjà actif ou
 * à reconnecter, rien. `seatless` : sans siège valide ; un refus lève, et l'écriture s'annule avec la transaction. Le
 * nombre de comptes actifs est tenu sous le verrou des limites jusqu'à la fin de la transaction. L'état d'avant se lit
 * sans verrou de ligne : verrouiller les comptes ici inverserait l'ordre des verrous (limites, puis ligne de membre, puis
 * identifiants, que prend ensuite `link_hosted_account`). Un connecteur à compte hébergé est de l'instance, jamais privé
 * (`served` nul).
 */
export async function capacityGuard(sql: Tx, capacity: PersonalCapacity): Promise<(id: string) => Promise<"seatless" | null>> {
  const { scope, connector, owner } = capacity
  await holdAccountLimits(sql, scope)
  const rows = await sql<{ id: string; status: string }[]>`
    select id, status from platform.accounts
     where org_id = ${scope.identity.org.id} and connector = ${connector} and owner_kind = ${owner.kind}
       and owner_team_id is not distinct from ${owner.teamId}::uuid and owner_user_id is not distinct from ${owner.userId}::uuid`
  const before = new Map(rows.map((row) => [row.id, row.status]))
  return async (id) => {
    if (!before.has(id)) {
      await requireAccountCapacity(sql, scope, { connector, owner, except: id, served: null })
      return null
    }
    return before.get(id) === "disabled" ? reactivationRefusal(sql, scope, { id, connector, owner, served: null }) : null
  }
}

/**
 * Le texte que demande l'accès d'un compte, et si sa page prend une clé ; un accès que la déclaration ne porte plus demande
 * celui de son connecteur ; `null` : aucun.
 */
function askOfAccount(row: Pick<AccountRow, "connector" | "access">, declared: DeclaredConnector | null) {
  const access = declared?.accesses.find((candidate) => candidate.name === row.access)
  const terms = access ? accessAsk(access) : askOf(declared)
  return terms && { terms, keyed: access !== undefined && access.auth.kind !== "user_consent" && accountFieldNames(access.definition).length > 0 }
}

/**
 * Réactive un compte désactivé (`POST admin/accounts/<id>/enable`), le pendant de `disableAccount` : réservé à qui le
 * gère ; son secret a été gardé, rien à ressaisir. Revérifie, dans la transaction qui l'écrit, ce que vérifie la
 * création : le connecteur ouvert (`openConnectorForAccount` : fermé par un administrateur, `not_enabled`, `closed`) et
 * les capacités de l'hôte (`account_owner_kinds`, `accounts_per_owner_max`) ; pour le compte personnel relié chez un
 * tiers d'un connecteur à sièges (`host_seats_max`), un siège valide de sa personne (`seat-guard.ts`), sans quoi un compte
 * `seat_removed` ou `member_removed` reviendrait sans siège. Refus : inconnu ou invisible (`not_found`), non géré
 * (`forbidden`), pas désactivé (`conflict`, `not_disabled`), sans siège valide (`forbidden`, `seat_required`), source de
 * limites qui répond sans `host_seats_max` pour un connecteur à sièges, pour un compte relié chez le tiers (`internal`,
 * rien n'est écrit ; un compte jamais relié se réactive). Un compte relié sort de la file des identifiants à supprimer
 * chez le tiers (`keepHostedAccount`). Le texte de l'hôte, s'il en déclare un, s'accepte avant, même pour un compte sans clé
 * (`requireAccountAgreement` : `forbidden`, `terms_required` avec l'adresse de la page, bâtie sur `options.origin`, ou
 * `owner_terms_required`) ; l'accord de qui rebranche s'ajoute à ceux du compte. Écrit sous le rôle du serveur.
 */
export async function enableAccount(db: PlatformDb, identity: Identity, input: unknown, options: { origin?: string } = {}): Promise<AccountView> {
  const parsed = disableAccountSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const id = parsed.data.account_id
  const row = await managedAccount(db, identity, id, { service: "enableAccount", gesture: "Enabling" })
  if (row.status !== "disabled") {
    throw new PlatformError("conflict", `Account « ${row.label} » is not disabled: there is nothing to enable.`, { reason: "not_disabled" })
  }
  const owner = accountOwner(row)
  const scope: LimitScope = { db, identity, limits: await orgLimits(identity.org) }
  const connectors = await connectorScopeFor(db, identity, row.connector)
  const ask = accountMode(row.mode) === "simule" ? null : askOfAccount(row, connectors.declared(row.connector))
  const acceptance = ask && (await requireAccountAgreement({ db, identity, origin: options.origin }, ask.terms, { ...row, owner, keyed: ask.keyed }, undefined))
  const enabled = await inTransaction(
    db,
    "enableAccount: accounts update",
    async (sql) => {
      const opened = await openConnectorForAccount(sql, identity, row.connector, connectors)
      if (opened !== "open") return opened
      if ((await reactivationRefusal(sql, scope, { id, connector: row.connector, owner, served: connectors.secretOrigin(row.connector) })) === "seatless") return { seatless: true as const }
      await keepHostedAccount(sql, id)
      const written = await sql<{ id: string }[]>`update platform.accounts set status = 'active' where id = ${id} and status = 'disabled' returning id`
      if (written.length > 0 && ask && acceptance) {
        const [{ connected }] = await sql<{ connected: boolean }[]>`select platform.account_connected(${id}::uuid) as connected`
        if (connected) await attachAgreement(sql, id, (await agreementIn(sql, identity, ask.terms, acceptance)).id, { replaces: false })
      }
      return written
    },
    "server",
  )
  if (typeof enabled === "string") throw await closedConnector(db, identity, row.connector, enabled)
  if ("seatless" in enabled) throw await seatRequired(db, identity, row.connector)
  // Aucune ligne après la décision : le compte a changé entre la lecture et l'écriture.
  if (enabled.length === 0) {
    console.error(`[platform] enableAccount: no row written for account ${id}`)
    throw new PlatformError("conflict", `Account « ${row.label} » changed meanwhile. Reload it and retry.`)
  }
  return managedView(db, identity, id, "enableAccount")
}
