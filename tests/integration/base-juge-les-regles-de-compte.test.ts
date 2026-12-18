// @vitest-environment node
// La base dit la même chose que le service sur l'auteur d'une règle de compte (`droits-d-acces.md` § Partage d'un compte
// de connecteur, § Sécurité et confidentialité ; migration 20261218100938) : une règle d'un compte ne se pose, ne change
// de niveau ni ne se retire sous une session que par qui gère le compte (`setAccountRule`, `removeAccountRule`, `readAccount`
// au niveau `manage`). Sur une vraie base : le niveau d'un compte calculé par la base (`account_level_of`) est celui du
// service (`accountLevelOf`), et la gestion que lit la policy sous la session (`manages_account`) est le niveau 4 du service,
// pour chaque personne de O et chaque compte, règle après règle ; sous la RLS, un membre simple,
// un membre de l'équipe propriétaire qui n'en est pas responsable, un membre d'une autre équipe, l'administrateur sur le
// compte personnel d'une autre personne et un ancien responsable de l'équipe propriétaire sont refusés, à l'ajout, au
// changement de niveau et au retrait ; l'administrateur, l'équipe plateforme sous un accès en cours, la personne d'un compte
// personnel, le responsable de l'équipe propriétaire et qui tient la gestion par une règle passent ; les gestes du service
// passent la base ; l'administrateur retire les partages du compte d'un membre parti (`may_clean_departed_account`), un
// membre simple non, et un ancien membre de l'organisation reste refusé. Portable : O de `seedReferenceOrg`, sessions
// `asCaller`, de la personne et du serveur.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { accountLevel } from "../../packages/plateforme/server/access"
import { removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import type { Tx } from "../../packages/plateforme/server/sql"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { ACCOUNTS, type AccountKey, type Person, type RuleSpec } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, codeOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const VERSION = "20261218100938"
const pending = (await pendingMigrations()).includes(VERSION)
const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 120_000
const SESSIONS = [undefined, "server"] as const
type Session = (typeof SESSIONS)[number]

const EVERYONE: Person[] = ["ada", "claire", "lea", "paul", "marc", "s", "t"]
const ACCOUNT_KEYS: AccountKey[] = ["org", "ventes", "claire"]
const REFUSED = { insert: "42501", update: 0, remove: 0 }
const ADMITTED = { insert: null, update: 1, remove: 1 }

const suite = !sqlConfigured
  ? `the base judges the author of an account rule (${SQL_SKIP_REASON})`
  : pending
    ? `the base judges the author of an account rule (${pendingReason([VERSION])})`
    : "the base judges the author of an account rule as the service does (20261218100938)"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const userOf = (person: Person) => ref.people[person].id
  const accountOf = (key: AccountKey) => ref.id(ACCOUNTS[key].id)
  const clearAccountRules = () => seed.admin`delete from platform.access_rules where account_id in ${seed.admin(ACCOUNT_KEYS.map(accountOf))}`

  /**
   * Le niveau de chaque personne sur chaque compte, `[service, base]` : celui du service sous la session de la personne,
   * celui d'`account_level_of`, que seule la connexion d'administration exécute. `managed` : chaque paire où la gestion lue
   * sous la session de la personne (`manages_account`) n'est pas le niveau 4 du service.
   */
  async function levels(): Promise<{ pairs: Record<string, [number, number]>; managed: string[] }> {
    const pairs: Record<string, [number, number]> = {}
    const managed: string[] = []
    for (const person of EVERYONE) {
      for (const key of ACCOUNT_KEYS) {
        const id = accountOf(key)
        const service = await accountLevel(dbOf(person), ref.identityOf(person), id)
        const [base] = await seed.admin<{ level: number }[]>`select platform.account_level_of(${userOf(person)}, ${id}) as level`
        const [session] = await dbOf(person).tx((sql) => sql<{ manages: boolean }[]>`select platform.manages_account(${id}) as manages`)
        pairs[`${person}:${key}`] = [service, base?.level ?? -1]
        if (session?.manages !== (service === 4)) managed.push(`${person}:${key}`)
      }
    }
    return { pairs, managed }
  }

  /**
   * Les trois gestes sous la session de la personne, sur une règle qui nomme Léa : l'ajout (`null` ou le code du refus),
   * puis, sur une règle posée par la connexion d'administration, le changement de niveau et le retrait (lignes touchées).
   */
  async function gestures(person: Person, key: AccountKey, session: Session) {
    const account = accountOf(key)
    const lea = userOf("lea")
    const insert = await codeOf(
      dbOf(person).tx(
        (sql: Tx) => sql`insert into platform.access_rules (org_id, account_id, subject_user_id, level, created_by)
                           values (${ref.org.id}, ${account}, ${lea}, 'read', ${userOf(person)})`,
        session,
      ),
    )
    await seed.admin`delete from platform.access_rules where account_id = ${account} and subject_user_id = ${lea}`
    const [rule] = await seed.admin<{ id: string }[]>`
      insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${ref.org.id}, ${account}, ${lea}, 'read') returning id`
    const update = await dbOf(person).tx((sql: Tx) => sql`update platform.access_rules set level = 'write' where id = ${rule.id} returning id`, session)
    const remove = await dbOf(person).tx((sql: Tx) => sql`delete from platform.access_rules where id = ${rule.id} returning id`, session)
    await seed.admin`delete from platform.access_rules where id = ${rule.id}`
    return { insert, update: update.length, remove: remove.length }
  }

  it("should compute in the base the level of each person on each account as the service does, rule after rule", async () => {
    // Sans règle : le propriétaire décide ; l'administrateur et l'équipe plateforme sous un accès en cours (S, T) gèrent
    // les comptes d'organisation et d'équipe, jamais le compte personnel d'une autre personne.
    const start = await levels()
    expect(Object.fromEntries(Object.entries(start.pairs).map(([pair, [service]]) => [pair, service]))).toEqual({
      "ada:org": 4, "ada:ventes": 4, "ada:claire": 0,
      "claire:org": 1, "claire:ventes": 4, "claire:claire": 4,
      "lea:org": 1, "lea:ventes": 3, "lea:claire": 0,
      "paul:org": 1, "paul:ventes": 0, "paul:claire": 0,
      "marc:org": 1, "marc:ventes": 0, "marc:claire": 0,
      "s:org": 4, "s:ventes": 4, "s:claire": 0,
      "t:org": 4, "t:ventes": 4, "t:claire": 0,
    })
    const steps: RuleSpec[] = [
      { account: "ventes", user: "claire", level: "read" },
      { account: "ventes", team: "support", level: "manage" },
      { account: "claire", user: "paul", level: "manage" },
      { account: "claire", org: true, level: "read" },
      { account: "org", org: true, level: "manage" },
      { account: "org", user: "marc", level: "write" },
      { account: "ventes", team: "ventes", level: "none" },
    ]
    const mismatches = ({ pairs, managed }: Awaited<ReturnType<typeof levels>>) => ({
      levels: Object.entries(pairs).filter(([, [service, base]]) => service !== base),
      managed,
    })
    expect(mismatches(start)).toEqual({ levels: [], managed: [] })
    try {
      for (const step of steps) {
        await ref.addRules([step])
        expect({ step, ...mismatches(await levels()) }).toEqual({ step, levels: [], managed: [] })
      }
      // Ce que les règles ont changé : Claire, nommée sur le compte de son équipe, n'en a plus la gestion ; Paul gère le
      // compte de Ventes par son équipe et celui de Claire par sa règle ; tout membre gère le compte de l'organisation par
      // la règle d'organisation, sauf Marc, que sa propre règle place à l'écriture ; Léa tombe à 0 par la règle de son équipe.
      const { pairs: end } = await levels()
      expect([end["claire:ventes"], end["paul:ventes"], end["paul:claire"], end["lea:org"], end["marc:org"], end["lea:ventes"]]).toEqual([
        [1, 1], [4, 4], [4, 4], [4, 4], [2, 2], [0, 0],
      ])
    } finally {
      await clearAccountRules()
    }
  })

  it.each(SESSIONS)("should refuse an account rule set, changed or removed by whoever does not manage the account (session %s)", async (session) => {
    const before = await seed.admin`select id from platform.access_rules where account_id in ${seed.admin(ACCOUNT_KEYS.map(accountOf))}`
    expect({
      // Marc : membre simple, sans équipe.
      "marc:org": await gestures("marc", "org", session),
      "marc:ventes": await gestures("marc", "ventes", session),
      "marc:claire": await gestures("marc", "claire", session),
      // Léa : membre de Ventes, l'équipe propriétaire, sans en être responsable (niveau sensible).
      "lea:ventes": await gestures("lea", "ventes", session),
      // Paul : responsable d'une autre équipe.
      "paul:ventes": await gestures("paul", "ventes", session),
      "paul:claire": await gestures("paul", "claire", session),
      // Ada : l'administrateur ne gère pas le compte personnel d'une autre personne, comme dans le service.
      "ada:claire": await gestures("ada", "claire", session),
    }).toEqual({
      "marc:org": REFUSED,
      "marc:ventes": REFUSED,
      "marc:claire": REFUSED,
      "lea:ventes": REFUSED,
      "paul:ventes": REFUSED,
      "paul:claire": REFUSED,
      "ada:claire": REFUSED,
    })
    expect(await seed.admin`select id from platform.access_rules where account_id in ${seed.admin(ACCOUNT_KEYS.map(accountOf))}`).toEqual(before)
  })

  it.each(SESSIONS)("should refuse a former lead of the owning team, who managed the account while leading it (session %s)", async (session) => {
    const ventes = ref.id("team-ventes")
    await seed.admin`insert into platform.team_members (team_id, user_id, role) values (${ventes}, ${userOf("marc")}, 'lead')`
    try {
      expect(await gestures("marc", "ventes", session)).toEqual(ADMITTED)
    } finally {
      await seed.admin`update platform.team_members set role = 'member' where team_id = ${ventes} and user_id = ${userOf("marc")}`
      await seed.admin`delete from platform.team_members where team_id = ${ventes} and user_id = ${userOf("marc")}`
    }
    expect(await gestures("marc", "ventes", session)).toEqual(REFUSED)
  })

  it.each(SESSIONS)("should let whoever manages the account set, change and remove its rules: administrator, platform team, owner, lead, manage rule (session %s)", async (session) => {
    const [byTeam, byUser] = await ref.addRules([
      { account: "ventes", team: "support", level: "manage" },
      { account: "claire", user: "paul", level: "manage" },
    ])
    try {
      expect({
        "ada:org": await gestures("ada", "org", session),
        "ada:ventes": await gestures("ada", "ventes", session),
        "s:org": await gestures("s", "org", session),
        "t:ventes": await gestures("t", "ventes", session),
        "claire:claire": await gestures("claire", "claire", session),
        "claire:ventes": await gestures("claire", "ventes", session),
        "paul:ventes": await gestures("paul", "ventes", session),
        "paul:claire": await gestures("paul", "claire", session),
      }).toEqual({
        "ada:org": ADMITTED,
        "ada:ventes": ADMITTED,
        "s:org": ADMITTED,
        "t:ventes": ADMITTED,
        "claire:claire": ADMITTED,
        "claire:ventes": ADMITTED,
        "paul:ventes": ADMITTED,
        "paul:claire": ADMITTED,
      })
    } finally {
      await seed.admin`delete from platform.access_rules where id in ${seed.admin([byTeam, byUser])}`
    }
  })

  it("should let the gestures of the service through the base, and refuse the others in the service before any write", async () => {
    const [byUser] = await ref.addRules([{ account: "claire", user: "paul", level: "manage" }])
    try {
      const support = { kind: "team" as const, id: ref.id("team-support") }
      const byLead = await setAccountRule(dbOf("claire"), ref.identityOf("claire"), { accountId: accountOf("ventes"), subject: support, level: "read" })
      expect(byLead.data).toMatchObject({ level: "read", created: true })
      await removeAccountRule(dbOf("claire"), ref.identityOf("claire"), byLead.data.id)
      const byRule = await setAccountRule(dbOf("paul"), ref.identityOf("paul"), { accountId: accountOf("claire"), subject: support, level: "sensitive" })
      expect(byRule.data).toMatchObject({ level: "sensitive", created: true })
      await removeAccountRule(dbOf("paul"), ref.identityOf("paul"), byRule.data.id)
      const refused = await setAccountRule(dbOf("marc"), ref.identityOf("marc"), { accountId: accountOf("org"), subject: support, level: "read" }).catch((error: unknown) => error)
      expect(refused).toMatchObject({ code: "forbidden" })
      expect(await seed.admin`select id from platform.access_rules where account_id = ${accountOf("org")}`).toEqual([])
    } finally {
      await seed.admin`delete from platform.access_rules where id = ${byUser}`
    }
  })

  it("should let the administrator remove the shares of a former member's personal account, never a plain member, and keep refusing a former member", async () => {
    const zoe = seed.person()
    await seed.addMember(ref.org.id, zoe)
    const [account] = await seed.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
      values (${ref.org.id}, 'mail', 'user', ${zoe.id}, 'Mail Zoé', 'simule') returning id`
    const [rule] = await seed.admin<{ id: string }[]>`
      insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${ref.org.id}, ${account.id}, ${userOf("lea")}, 'read') returning id`
    await seed.admin`delete from platform.members where org_id = ${ref.org.id} and user_id = ${zoe.id}`
    const remove = (person: Person) => dbOf(person).tx((sql: Tx) => sql`delete from platform.access_rules where id = ${rule.id} returning id`)
    expect((await remove("marc")).length).toBe(0)
    expect((await remove("lea")).length).toBe(0)
    expect((await remove("ada")).length).toBe(1)
    // Partie de l'organisation, Zoé n'y écrit plus aucune règle, ni sur son ancien compte ni sur un autre.
    const asZoe = asCaller(zoe.id, zoe.email)
    for (const target of [account.id, accountOf("org")]) {
      expect(
        await codeOf(asZoe.tx((sql: Tx) => sql`insert into platform.access_rules (org_id, account_id, subject_user_id, level, created_by)
                                                values (${ref.org.id}, ${target}, ${userOf("lea")}, 'read', ${zoe.id})`)),
      ).toBe("42501")
    }
  })
})
