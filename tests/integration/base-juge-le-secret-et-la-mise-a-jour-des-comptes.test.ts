// @vitest-environment node
// La base dit la même chose que le service sur qui obtient le secret d'un compte de connecteur et qui le met à jour
// (`droits-d-acces.md` § Partage d'un compte de connecteur, § Sécurité et confidentialité ; migration 20261219033238).
// Le service se sert d'un compte que l'appel résout (`resolveAccount` : le niveau qu'exige la fonction, jamais le compte
// personnel d'une personne partie pour une autre) et ne change ce que seul qui le gère change que par `managedAccount`
// (la gestion, jamais `owner_left`). Sur une vraie base, pour chaque personne type et chaque compte : le secret
// (`account_secret`) se lit sous la session de la personne et sous le rôle du serveur exactement quand l'appel résout le
// compte ; sous le rôle du serveur, les colonnes d'un appel (le jeton) se mettent à jour à la même condition, et celles
// de la gestion (la description, l'état désactivé) quand `managedAccount` admet la personne ; sous la session de la
// personne, rien ne se met à jour (aucun droit `UPDATE`). Les gestes du service passent la base. Depuis 20261219033238,
// qui se sert d'un compte sans le gérer ne le passe à reconnecter que depuis `active`, n'en efface pas le secret ni n'en
// retire un champ ; le jeton qu'un appel renouvelle (`tokenStore.write`) se range, et une écriture sans ligne hors d'un
// secret remplacé entre-temps lève un refus nommé. Portable : O de `seedReferenceOrg`, sessions `asCaller`, de la personne
// et du serveur.
import { randomBytes } from "crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { disableAccount, enableAccount, updateAccount } from "../../packages/plateforme/server/connectors/account-changes"
import { managedAccount } from "../../packages/plateforme/server/connectors/accounts"
import { resolveAccount, type FunctionTraits } from "../../packages/plateforme/server/connectors/resolution"
import { tokenStore, type OpenedSecret } from "../../packages/plateforme/server/connectors/token-store"
import { decryptCredential, decryptToken } from "../../packages/plateforme/server/connectors/vault"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import type { Tx } from "../../packages/plateforme/server/sql"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { ACCOUNTS, type AccountKey, type Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, codeOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData, type SeededPerson } from "../helpers/sql"

/** La mise en cohérence, puis l'état et le secret d'un compte tels que les écrit qui s'en sert sans le gérer. */
const VERSIONS = ["20261219033238"]
const missing = (await pendingMigrations()).filter((version) => VERSIONS.includes(version))
const pending = missing.length > 0
const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 120_000
const ORIGIN = "https://app.example.invalid"
/** Une fonction de lecture du connecteur des comptes de O : le plus bas niveau qu'un appel exige. */
const READ: FunctionTraits = { name: "mail.search", connector: "mail", class: "read", origin: "connecteur" }
/** Un chiffré fictif : la base le rend tel quel, rien ne l'ouvre ici. */
const CIPHERTEXT = "v2:parite"
const ACCOUNT_KEYS: AccountKey[] = ["org", "ventes", "claire"]

type Session = undefined | "server"
type Target = AccountKey | "zoe"
type Pair = `${Person | "zoe"}:${Target}`
type Decision = { use: boolean; manage: boolean }
type BaseAccess = { secret: boolean; token: boolean; use: boolean; manage: boolean }

/** Ce que le service admet et ce que la base doit admettre : se servir du compte (appel, secret), le gérer. */
const BOTH = { use: true, manage: true }
const USE = { use: true, manage: false }
const NONE = { use: false, manage: false }

const suite = !sqlConfigured
  ? `the base judges the secret and the update of an account (${SQL_SKIP_REASON})`
  : pending
    ? `the base judges the secret and the update of an account (${pendingReason(missing)})`
    : "the base judges the secret and the update of an account as the service does (20261219033238)"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql
  let zoe: SeededPerson
  let zoeAccount: string
  let rules: string[] = []
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const userOf = (person: Person) => ref.people[person].id
  const accountOf = (target: Target) => (target === "zoe" ? zoeAccount : ref.id(ACCOUNTS[target].id))
  const allAccounts = () => [...ACCOUNT_KEYS.map(accountOf), zoeAccount]
  const reset = () =>
    seed.admin`update platform.accounts set description = null, status = 'active', status_reason = null, token_expires_at = null
                where id in ${seed.admin(allAccounts())}`

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
    // Zoé, membre partie : son compte personnel, partagé à Léa (lecture) et à Paul (gestion) avant son départ.
    zoe = seed.person()
    await seed.addMember(ref.org.id, zoe)
    const [account] = await seed.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
      values (${ref.org.id}, 'mail', 'user', ${zoe.id}, 'Mail Zoé', 'simule') returning id`
    zoeAccount = account.id
    const shares = await seed.admin<{ id: string }[]>`
      insert into platform.access_rules (org_id, account_id, subject_user_id, level)
      values (${ref.org.id}, ${zoeAccount}, ${userOf("lea")}, 'read'), (${ref.org.id}, ${zoeAccount}, ${userOf("paul")}, 'manage')
      returning id`
    await seed.admin`delete from platform.members where org_id = ${ref.org.id} and user_id = ${zoe.id}`
    // Paul reçoit l'usage du compte personnel de Claire par une règle (lecture).
    rules = [...shares.map((row) => row.id), ...(await ref.addRules([{ account: "claire", user: "paul", level: "read" }]))]
    await seed.admin`update platform.accounts set secret_ciphertext = ${CIPHERTEXT}, token_ciphertext = ${CIPHERTEXT} where id in ${seed.admin(allAccounts())}`
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    if (rules.length > 0) await seed.admin`delete from platform.access_rules where id in ${seed.admin(rules)}`
    if (zoeAccount) await seed.admin`delete from platform.accounts where id = ${zoeAccount}`
    await seed?.cleanup()
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
  }, SETUP_TIMEOUT)

  /** Un refus du service (`PlatformError` nommée) : faux ; toute autre erreur remonte. */
  const admitted = (attempt: Promise<unknown>) =>
    attempt.then(
      () => true,
      (error: unknown) => {
        if (error instanceof PlatformError && error.code !== "internal") return false
        throw error
      },
    )

  /** Le service : l'appel résout-il le compte nommé (`resolveAccount`), la personne le gère-t-elle (`managedAccount`) ? */
  async function service(person: Person, target: Target): Promise<Decision> {
    const db = dbOf(person)
    const identity = ref.identityOf(person)
    const account = accountOf(target)
    return {
      use: await admitted(resolveAccount(db, identity, { fn: READ, team: null, account, origin: ORIGIN })),
      manage: await admitted(managedAccount(db, identity, account, { service: "parity", gesture: "Checking" })),
    }
  }

  /** Une mise à jour : une ligne écrite, vrai ; aucune ligne (RLS) ou un refus `42501` (droit, garde), faux. */
  async function written(attempt: Promise<readonly unknown[]>): Promise<boolean> {
    const code = await codeOf(attempt.then((rows) => (rows.length === 1 ? null : Promise.reject(Object.assign(new Error("no row"), { code: "no_row" })))))
    if (code === null) return true
    if (code === "no_row" || code === "42501") return false
    throw new Error(`unexpected code ${code}`)
  }

  /**
   * La base, sous `session` : les chiffrés lus (`account_secret`, `account_token`), la colonne d'un appel (l'échéance du
   * jeton) et celle de la gestion (la description) mises à jour ; chaque écriture défaite par la connexion
   * d'administration.
   */
  async function base(db: PlatformDb, target: Target, session: Session): Promise<BaseAccess> {
    const account = accountOf(target)
    const [row] = await db.tx(
      (sql: Tx) => sql<{ secret: string | null; token: string | null }[]>`select platform.account_secret(${account}) as secret, platform.account_token(${account}) as token`,
      session,
    )
    const use = await written(db.tx((sql: Tx) => sql`update platform.accounts set token_expires_at = now() where id = ${account} returning id`, session))
    const manage = await written(db.tx((sql: Tx) => sql`update platform.accounts set description = 'parité' where id = ${account} returning id`, session))
    await reset()
    return { secret: row?.secret === CIPHERTEXT, token: row?.token === CIPHERTEXT, use, manage }
  }

  const PAIRS: [Person, Target][] = [
    ["ada", "org"], ["ada", "ventes"], ["ada", "claire"],
    ["claire", "claire"], ["claire", "ventes"],
    ["lea", "ventes"],
    ["paul", "claire"], ["paul", "ventes"],
    ["marc", "org"], ["marc", "ventes"], ["marc", "claire"],
    ["s", "org"], ["s", "ventes"], ["s", "claire"], ["t", "org"],
    ["ada", "zoe"], ["lea", "zoe"], ["paul", "zoe"],
  ]

  it("should give the secret and the update of each account to the same people as the service, under the person's session and the server's", async () => {
    const decisions: Partial<Record<Pair, Decision>> = {}
    const mismatches: string[] = []
    for (const [person, target] of PAIRS) {
      const decided = await service(person, target)
      decisions[`${person}:${target}`] = decided
      const asPerson = await base(dbOf(person), target, undefined)
      const asServer = await base(dbOf(person), target, "server")
      // Sous la session de la personne : le secret et le jeton comme l'appel, aucune mise à jour (aucun droit `UPDATE`).
      if (JSON.stringify(asPerson) !== JSON.stringify({ secret: decided.use, token: decided.use, use: false, manage: false })) mismatches.push(`${person}:${target} session ${JSON.stringify(asPerson)}`)
      // Sous le rôle du serveur, aux claims de la personne : le secret et le jeton lus et écrits comme l'appel, la gestion
      // comme `managedAccount`.
      if (JSON.stringify(asServer) !== JSON.stringify({ secret: decided.use, token: decided.use, ...decided })) mismatches.push(`${person}:${target} server ${JSON.stringify(asServer)}`)
    }
    expect(decisions).toEqual({
      // L'administrateur gère les comptes d'organisation et d'équipe, jamais le compte personnel d'une autre personne.
      "ada:org": BOTH, "ada:ventes": BOTH, "ada:claire": NONE,
      // La personne d'un compte personnel, le responsable de l'équipe propriétaire.
      "claire:claire": BOTH, "claire:ventes": BOTH,
      // Un membre de l'équipe propriétaire (sensible), un membre qui reçoit l'usage par une règle : ils s'en servent.
      "lea:ventes": USE, "paul:claire": USE, "paul:ventes": NONE,
      // Un membre sans règle : la lecture du compte de l'organisation, rien sur les autres.
      "marc:org": USE, "marc:ventes": NONE, "marc:claire": NONE,
      // L'équipe plateforme sous un accès en cours, membre de O ou non.
      "s:org": BOTH, "s:ventes": BOTH, "s:claire": NONE, "t:org": BOTH,
      // Le compte personnel d'une personne partie ne sert plus à personne, ni ne se gère, même par une règle de gestion.
      "ada:zoe": NONE, "lea:zoe": NONE, "paul:zoe": NONE,
    })
    expect(mismatches).toEqual([])
  })

  it("should keep refusing the secret and any update to a former member, on her own account and on the others", async () => {
    const asZoe = asCaller(zoe.id, zoe.email)
    for (const target of ["zoe", "org"] as const) {
      for (const session of [undefined, "server"] as const) {
        expect({ target, session, ...(await base(asZoe, target, session)) }).toEqual({ target, session, secret: false, token: false, use: false, manage: false })
      }
    }
  })

  it("should let whoever uses an account mark its consent as failed under the server, and only whoever manages it change its state", async () => {
    const ventes = accountOf("ventes")
    const state = (person: Person, status: string) =>
      codeOf(dbOf(person).tx((sql: Tx) => sql`update platform.accounts set status = ${status}, status_reason = ${status === "error" ? "consent revoked" : null} where id = ${ventes}`, "server"))
    try {
      // Léa s'en sert (sensible) : un appel passe le compte en `error` ; elle ne le désactive ni ne le réactive.
      expect(await state("lea", "error")).toBeNull()
      expect(await state("lea", "active")).toBe("42501")
      expect(await state("lea", "disabled")).toBe("42501")
      expect(await codeOf(dbOf("lea").tx((sql: Tx) => sql`update platform.accounts set label = 'Autre' where id = ${ventes}`, "server"))).toBe("42501")
      // Claire, responsable de l'équipe propriétaire, le gère.
      expect(await state("claire", "disabled")).toBeNull()
      expect(await state("claire", "active")).toBeNull()
    } finally {
      await reset()
    }
  })

  it("should keep a disabled account disabled, with its reason, for whoever uses it without managing it", async () => {
    const ventes = accountOf("ventes")
    const state = (person: Person, status: string, reason: string | null) =>
      codeOf(dbOf(person).tx((sql: Tx) => sql`update platform.accounts set status = ${status}, status_reason = ${reason} where id = ${ventes}`, "server"))
    try {
      // Désactivé par qui le gère, avec sa raison : Léa, qui s'en sert, ne le passe pas à reconnecter.
      expect(await state("claire", "disabled", "seat_removed")).toBeNull()
      expect(await state("lea", "error", "consent revoked")).toBe("42501")
      // Déjà à reconnecter : elle n'en change pas la raison ; qui le gère, si.
      await seed.admin`update platform.accounts set status = 'error', status_reason = 'consent revoked' where id = ${ventes}`
      expect(await state("lea", "error", "another reason")).toBe("42501")
      expect(await state("claire", "error", "another reason")).toBeNull()
      const [kept] = await seed.admin<{ status: string; status_reason: string | null }[]>`select status, status_reason from platform.accounts where id = ${ventes}`
      expect(kept).toEqual({ status: "error", status_reason: "another reason" })
    } finally {
      await reset()
    }
  })

  it("should let whoever uses an account replace its secret as a call does, never erase it nor drop one of its fields, and nobody write it under a session", async () => {
    const ventes = accountOf("ventes")
    const write = (person: Person, session: Session, ciphertext: string | null, fields: string[]) =>
      codeOf(dbOf(person).tx((sql: Tx) => sql`update platform.accounts set secret_ciphertext = ${ciphertext}, secret_fields = ${fields}::text[] where id = ${ventes}`, session))
    const secret = (person: Person, ciphertext: string | null, fields: string[]) => write(person, "server", ciphertext, fields)
    try {
      await seed.admin`update platform.accounts set secret_fields = '{client_id,refresh_token}' where id = ${ventes}`
      // Sous la session d'une personne, rien : aucun droit `UPDATE`, même pour qui gère le compte.
      expect(await write("lea", undefined, "v2:autre", ["client_id", "refresh_token"])).toBe("42501")
      expect(await write("claire", undefined, "v2:autre", ["client_id", "refresh_token"])).toBe("42501")
      // Sous le rôle du serveur, Léa s'en sert : un secret remplacé, ses champs gardés ou étendus.
      expect(await secret("lea", "v2:autre", ["client_id", "refresh_token"])).toBeNull()
      expect(await secret("lea", "v2:autre", ["client_id", "id_token", "refresh_token"])).toBeNull()
      // Un secret effacé, un champ retiré : à qui le gère seulement.
      expect(await secret("lea", null, ["client_id", "id_token", "refresh_token"])).toBe("42501")
      expect(await secret("lea", "v2:autre", ["refresh_token"])).toBe("42501")
      expect(await secret("claire", null, [])).toBeNull()
    } finally {
      await seed.admin`update platform.accounts set secret_ciphertext = ${CIPHERTEXT}, secret_fields = '{}' where id = ${ventes}`
    }
  })

  it("should keep the token a call renews, the rotated refresh token of an account shared by a rule included, and refuse by name a write that finds no row", async () => {
    const claire = accountOf("claire")
    const versionOf = async (id: string) =>
      (await seed.admin<{ version: string | null }[]>`select to_json(secret_updated_at) #>> '{}' as version from platform.accounts where id = ${id}`)[0]?.version ?? null
    const notReopened = (): Record<string, string> => {
      throw new Error("not reopened outside an exchange")
    }
    const opened = async (id: string): Promise<OpenedSecret> => ({ fields: { refresh_token: "rt-old" }, version: await versionOf(id), origin: null })
    const initial = await versionOf(claire)
    let ephemeral: string | null = null
    vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await seed.admin`update platform.accounts set secret_fields = '{refresh_token}' where id = ${claire}`
      // Paul se sert du compte personnel de Claire par une règle (lecture) : le jeton renouvelé et le jeton de
      // rafraîchissement qui tourne sont rangés.
      const shared = await opened(claire)
      expect(await tokenStore(dbOf("paul"), { accountId: claire, privateOrgId: null }, shared, { reopen: notReopened }).write({ token: "at-new", expiresAt: null }, { refresh_token: "rt-new" })).toBe(true)
      const [row] = await seed.admin<{ secret: string; token: string; fields: string[] }[]>`
        select secret_ciphertext as secret, token_ciphertext as token, secret_fields as fields from platform.accounts where id = ${claire}`
      expect([decryptCredential(claire, row.secret), decryptToken(claire, row.token), row.fields]).toEqual([{ fields: { refresh_token: "rt-new" } }, "at-new", ["refresh_token"]])
      expect(shared.version).toBe(await versionOf(claire))

      // Le secret remplacé depuis l'ouverture (une reconnexion) : le plus récent est gardé, rien n'est écrit.
      const stale: OpenedSecret = { fields: { refresh_token: "rt-old" }, version: "2000-01-01T00:00:00+00:00", origin: null }
      expect(await tokenStore(dbOf("paul"), { accountId: claire, privateOrgId: null }, stale, { reopen: notReopened }).write({ token: "at-late", expiresAt: null }, { refresh_token: "rt-late" })).toBe(false)
      const [after] = await seed.admin<{ token: string }[]>`select token_ciphertext as token from platform.accounts where id = ${claire}`
      expect(decryptToken(claire, after.token)).toBe("at-new")

      // Un compte dont l'appelant ne se sert plus : refus nommé, jamais un `false` silencieux.
      const ventes = accountOf("ventes")
      const unusable = await tokenStore(dbOf("marc"), { accountId: ventes, privateOrgId: null }, await opened(ventes), { reopen: notReopened }).write({ token: "at-lost", expiresAt: null }).catch((error: unknown) => error)
      expect(unusable).toMatchObject({ code: "forbidden", details: { reason: "account_unusable" } })

      // Un compte supprimé pendant l'appel : refus nommé.
      const [created] = await seed.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, label, mode) values (${ref.org.id}, 'mail', 'org', 'Mail éphémère', 'simule') returning id`
      ephemeral = created.id
      const store = tokenStore(dbOf("ada"), { accountId: ephemeral, privateOrgId: null }, await opened(ephemeral), { reopen: notReopened })
      await seed.admin`delete from platform.accounts where id = ${ephemeral}`
      const gone = await store.write({ token: "at-lost", expiresAt: null }, { refresh_token: "rt-lost" }).catch((error: unknown) => error)
      expect(gone).toMatchObject({ code: "conflict", details: { reason: "account_gone" } })
    } finally {
      vi.restoreAllMocks()
      if (ephemeral) await seed.admin`delete from platform.accounts where id = ${ephemeral}`
      await seed.admin`update platform.accounts set secret_ciphertext = ${CIPHERTEXT}, token_ciphertext = ${CIPHERTEXT}, secret_fields = '{}',
                         secret_updated_at = ${initial}::text::timestamptz where id = ${claire}`
    }
  })

  it("should let the gestures of the service through the base, and refuse the others in the service before any write", async () => {
    const ventes = accountOf("ventes")
    const org = accountOf("org")
    try {
      const changed = await updateAccount(dbOf("claire"), ref.identityOf("claire"), { account_id: ventes, input: { description: "Boîte de l'équipe" } })
      expect(changed).toMatchObject({ description: "Boîte de l'équipe" })
      expect(await disableAccount(dbOf("ada"), ref.identityOf("ada"), { account_id: org })).toMatchObject({ status: "disabled" })
      expect(await enableAccount(dbOf("ada"), ref.identityOf("ada"), { account_id: org })).toMatchObject({ status: "active" })
      const refused = await updateAccount(dbOf("lea"), ref.identityOf("lea"), { account_id: ventes, input: { description: "x" } }).catch((error: unknown) => error)
      expect(refused).toMatchObject({ code: "forbidden" })
      const [kept] = await seed.admin<{ description: string | null }[]>`select description from platform.accounts where id = ${ventes}`
      expect(kept.description).toBe("Boîte de l'équipe")
    } finally {
      await reset()
    }
  })
})
