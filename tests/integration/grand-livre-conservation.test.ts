// @vitest-environment node
// La conservation du grand livre de la clé de l'hôte, sur une vraie base (`connecteurs-et-comptes.md` § Grand livre de la
// clé de l'hôte, Conservation ; migration `20261217105132`) : `platform.purge_usage(mois)` retire les lignes réglées avant
// le début du mois civil UTC situé ce nombre de mois avant le mois courant, de toutes les organisations, à la seconde
// près de la frontière ; une réservation en cours (`held`) reste, si vieille soit-elle ; une durée nulle ne purge rien ;
// une durée hors de 1 à 1 200 est refusée ; aucun rôle de session ne l'exécute ; `oto-platform journal purge
// --usage-months` l'appelle. Les lignes semées ici sont plus vieilles que douze mois : aucune autre suite n'en écrit,
// la purge, qui balaie toute la base, ne touche que les siennes.
import { randomUUID } from "crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { purgeCommand } from "../../packages/plateforme/cli/purge.mjs"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { codeOf, createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20261217105132"
const pending = (await pendingMigrations()).includes(VERSION)
const suite = !sqlConfigured
  ? `the retention of the ledger (${SQL_SKIP_REASON})`
  : pending
    ? `the retention of the ledger (${pendingReason([VERSION])})`
    : "the retention of the ledger: purge_usage and journal purge --usage-months"

/** Le début du mois civil UTC situé `months` mois avant le mois courant, la frontière de la purge, calculé par la base. */
const BOUNDARY = (months: number) => `(date_trunc('month', now() at time zone 'UTC') - make_interval(months => ${months})) at time zone 'UTC'`

/** L'organisation et le compte d'une ligne semée. */
type Ledger = { orgId: string; accountId: string }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let other: SqlReferenceOrg
  let account: string
  let otherAccount: string
  const mine = (): Ledger => ({ orgId: o.org.id, accountId: account })
  const theirs = (): Ledger => ({ orgId: other.org.id, accountId: otherAccount })

  /** Une ligne réglée à `offset` de la frontière de `months` mois (`'-1 second'`, `'0'`…) ; son unité la nomme. */
  const settled = ({ orgId, accountId }: Ledger, unit: string, months: number, offset: string) =>
    fx.admin.unsafe(
      `insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, settled_from, held_at, expires_at, settled_at)
       select $1::uuid, $2::uuid, null, $3::uuid, 'mail', 'mail.create_draft', $4, 5, 5, 'settled', 'requests', b - interval '1 minute', b, b
         from (select ${BOUNDARY(months)} + $5::interval as b) t`,
      [randomUUID(), orgId, accountId, unit, offset],
    )
  /** Une réservation en cours, posée il y a deux ans, échue dans un jour : aucun balayage d'une autre suite ne la règle. */
  const held = ({ orgId, accountId }: Ledger, unit: string) =>
    fx.admin`
      insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, held_at, expires_at)
      values (${randomUUID()}, ${orgId}, null, ${accountId}, 'mail', 'mail.create_draft', ${unit}, 5, 5, 'held', now() - interval '2 years', now() + interval '1 day')`
  const units = async (orgId: string) =>
    (await fx.admin<{ unit: string }[]>`select unit from platform.usage_ledger where org_id = ${orgId} order by unit`).map(({ unit }) => unit)

  beforeAll(async () => {
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
    other = await fx.buildReferenceOrg()
    account = await fx.createAccount(o.org.id, { ownerKind: "org", label: "Mail Acme" })
    otherAccount = await fx.createAccount(other.org.id, { ownerKind: "org", label: "Mail Other" })
  }, 180_000)

  afterAll(async () => {
    await fx?.cleanup()
  }, 180_000)

  afterEach(async () => {
    await fx.admin`delete from platform.usage_ledger where org_id in (${o.org.id}, ${other.org.id})`
  })

  it("should purge, in every organisation, the settled rows before the start of the month twelve months back, and keep the boundary and the holds", async () => {
    await settled(mine(), "a_before", 12, "-1 second")
    await settled(mine(), "b_at", 12, "0")
    await settled(mine(), "c_month_after", 12, "1 month")
    await settled(theirs(), "a_long_before", 12, "-3 years")
    await held(mine(), "d_held")
    const [{ purged }] = await fx.admin<{ purged: string }[]>`select platform.purge_usage(12) as purged`
    expect(Number(purged)).toBeGreaterThanOrEqual(2)
    expect({ o: await units(o.org.id), other: await units(other.org.id) }).toEqual({ o: ["b_at", "c_month_after", "d_held"], other: [] })
  })

  it("should count a month as a calendar month: with 1, the previous month stays and the one before goes", async () => {
    // Une durée d'un mois ne touche aucune ligne d'une autre suite : elles sont réglées à `now()`, au mois courant au plus tôt
    // au mois précédent, à minuit d'un changement de mois.
    await settled(mine(), "a_two_months_back", 2, "0")
    await settled(mine(), "b_before_previous_month", 1, "-1 second")
    await settled(mine(), "c_previous_month", 1, "0")
    await settled(mine(), "d_this_month", 0, "0")
    await fx.admin`select platform.purge_usage(1)`
    expect(await units(o.org.id)).toEqual(["c_previous_month", "d_this_month"])
  })

  it("should purge nothing with a null duration, and refuse a duration outside 1 to 1200 (22023)", async () => {
    await settled(mine(), "a_old", 12, "-1 year")
    const [{ purged }] = await fx.admin<{ purged: string }[]>`select platform.purge_usage(null) as purged`
    expect(Number(purged)).toBe(0)
    expect(await units(o.org.id)).toEqual(["a_old"])
    const codes = [await codeOf(fx.admin`select platform.purge_usage(0)`), await codeOf(fx.admin`select platform.purge_usage(1201)`)]
    expect(codes).toEqual(["22023", "22023"])
    expect(await units(o.org.id)).toEqual(["a_old"])
  })

  it("should be executable by no session role, under the person as under the server (42501)", async () => {
    await settled(mine(), "a_old", 12, "-1 year")
    const ada = fx.as(o.people.ada)
    const codes = [await codeOf(ada.tx((sql) => sql`select platform.purge_usage(12)`)), await codeOf(ada.tx((sql) => sql`select platform.purge_usage(12)`, "server"))]
    expect(codes).toEqual(["42501", "42501"])
    const [rights] = await fx.admin<{ authenticated: boolean; anon: boolean; server: boolean; definer: boolean; path: string[] }[]>`
      select pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
             pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
             pg_catalog.has_function_privilege('platform_server', p.oid, 'EXECUTE') as server,
             p.prosecdef as definer, p.proconfig as path
        from pg_catalog.pg_proc p where p.oid = 'platform.purge_usage(integer)'::regprocedure`
    expect(rights).toEqual({ authenticated: false, anon: false, server: false, definer: true, path: ['search_path=""'] })
    expect(await units(o.org.id)).toEqual(["a_old"])
  })

  it("should purge the ledger by journal purge --usage-months under the server role, and leave it without the option", async () => {
    await settled(mine(), "a_old", 12, "-1 second")
    await settled(mine(), "b_kept", 12, "0")
    const printed: string[] = []
    const base = { dbUrl: process.env.PLATFORM_DATABASE_URL ?? "", role: "server" as const, print: (line: string) => printed.push(line), printError: (line: string) => printed.push(line) }
    expect(await purgeCommand({ ...base, journalDays: "36500" })).toBe(0)
    expect(await units(o.org.id)).toEqual(["a_old", "b_kept"])
    expect(await purgeCommand({ ...base, usageMonths: "12" })).toBe(0)
    expect(await units(o.org.id)).toEqual(["b_kept"])
    // Chaque passage dit aussi les trois purges à terme fixe, sans option : les accords, les envois et la liste des effacements.
    const asked = printed.filter((line) => !/accord\(s\) effacé\(s\)|envoi\(s\) depuis un compte|effacements de plus de 120 jours/.test(line))
    expect([asked.length, printed.length]).toEqual([2, 8])
    expect(asked[0]).toMatch(/^journal purge : \d+ ligne\(s\) du journal, \d+ du journal de l'équipe plateforme, \d+ retour\(s\) retirés\.$/)
    expect(asked[1]).toMatch(/^journal purge : [1-9]\d* ligne\(s\) réglée\(s\) du grand livre retirée\(s\), au-delà de 12 mois après le mois facturé\.$/)
  })
})
