// @vitest-environment node
// `createPlatformDb({ caller, sql })` : la connexion que l'hôte fournit à son outillage hors Next (un semeur), sans
// `PLATFORM_DATABASE_URL`. Le paquet y garde ses bascules de rôle et ses garde-fous. Les refus décidés avant toute
// connexion (TLS, forme des lignes) sont dans `tests/unit/sql-session.test.ts`.
import postgres from "postgres"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createPlatformDb, PlatformConfigError, resolveIdentity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { portable, seedWithAdmin, sqlConfigured, type SeededData, type SeededOrg, type SeededPerson } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
// Lue avant que chaque test ne retire la variable de l'environnement.
const SERVER_URL = process.env.PLATFORM_DATABASE_URL ?? ""

/** Tout ce que la session d'une transaction pose : rôle, appelant, délais, fuseau, JIT. */
const sessionOf = (db: PlatformDb, session?: "server") =>
  db.tx(async (sql) => {
    const [row] = await sql`
      select current_user as role, auth.uid() as uid, current_setting('request.jwt.claims') as claims,
             current_setting('TimeZone') as zone, current_setting('jit') as jit,
             current_setting('statement_timeout') as statement, current_setting('lock_timeout') as lock,
             current_setting('idle_in_transaction_session_timeout') as idle`
    return { ...row }
  }, session)

const orgsSeen = (db: PlatformDb) => db.tx(async (sql) => (await sql<{ id: string }[]>`select id from platform.orgs`).map((row) => row.id))

const txidOf = (db: PlatformDb) => db.tx(async (sql) => (await sql<{ txid: string }[]>`select txid_current()::text as txid`)[0].txid)

describe.skipIf(!sqlConfigured)(portable("createPlatformDb on the connection of the host"), { timeout: 60_000 }, () => {
  let seed: SeededData
  let org: SeededOrg
  let lea: SeededPerson
  let stranger: SeededPerson
  let hostSql: postgres.Sql

  beforeAll(async () => {
    seed = seedWithAdmin()
    org = await seed.createOrg()
    lea = seed.person()
    stranger = seed.person()
    await seed.addMember(org.id, lea)
    // Une seule connexion : ce qu'une transaction y laisserait se lit à la suivante.
    hostSql = postgres(SERVER_URL, { max: 1, prepare: false, onnotice: () => {} })
  }, SETUP_TIMEOUT)

  beforeEach(() => {
    vi.stubEnv("PLATFORM_DATABASE_URL", undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await hostSql?.end({ timeout: 5 })
    await seed?.cleanup()
  })

  it("should open the same sessions as the connection of the package, caller and server, and give back a clean connection", async () => {
    const caller = { userId: lea.id, email: lea.email, name: "Léa Roux" }
    const onHost = createPlatformDb({ caller, sql: hostSql })
    const seen = { caller: await sessionOf(onHost), server: await sessionOf(onHost, "server") }

    vi.stubEnv("PLATFORM_DATABASE_URL", SERVER_URL)
    const onPackage = createPlatformDb({ caller })
    expect(seen).toEqual({ caller: await sessionOf(onPackage), server: await sessionOf(onPackage, "server") })
    expect(seen).toMatchObject({ caller: { role: "authenticated", uid: lea.id }, server: { role: "platform_server", uid: lea.id } })

    const [after] = await hostSql`select current_user = session_user as own, nullif(current_setting('request.jwt.claims', true), '') as claims`
    expect(after).toEqual({ own: true, claims: null })
  })

  it("should show and refuse the same things to each person, even on a connection that reads every organisation outside a session", async () => {
    const outcome = async (person: SeededPerson, sql: postgres.Sql) => {
      const db = createPlatformDb({ caller: { userId: person.id, email: person.email }, sql })
      const codeOf = (error: { code?: string }) => error.code
      return {
        orgs: await orgsSeen(db),
        entry: await resolveIdentity(db, org.host, { email: person.email }).then((identity) => identity.org.id, codeOf),
        // Réservée au rôle du serveur.
        reserved: await db.tx((tx) => tx`select platform.sweep_jobs()`).then(() => "ran", codeOf),
      }
    }
    // `seed.admin` : la connexion du propriétaire de la base.
    for (const sql of [hostSql, seed.admin]) {
      expect(await outcome(lea, sql)).toEqual({ orgs: [org.id], entry: org.id, reserved: "42501" })
      expect(await outcome(stranger, sql)).toEqual({ orgs: [], entry: "not_member", reserved: "42501" })
    }
  })

  it("should refuse a client without a verified caller, before any query on the connection of the host", async () => {
    const begin = vi.spyOn(hostSql, "begin")
    await expect(createPlatformDb({ caller: undefined, sql: hostSql }).tx(async () => "ran")).rejects.toThrow(PlatformConfigError)
    expect(begin).not.toHaveBeenCalled()
  })

  it("should translate an issued caller on the connection of the host, an unknown one seeing nothing", async () => {
    const caller = { issuer: "https://issuer.host-sql.test", issuerKind: "oidc" as const, subject: `sub-${stranger.id}`, email: stranger.email }
    expect(await sessionOf(createPlatformDb({ caller, sql: hostSql }))).toMatchObject({ role: "authenticated", uid: null })
  })

  it("should resume a transaction only on its own connection: the same caller on another one is refused", async () => {
    vi.stubEnv("PLATFORM_DATABASE_URL", SERVER_URL)
    const caller = { userId: lea.id, email: lea.email }
    const onHost = createPlatformDb({ caller, sql: hostSql })
    const onPackage = createPlatformDb({ caller })

    const [outer, inner] = await onHost.tx(async (sql) => [(await sql`select txid_current()::text as txid`)[0].txid, await txidOf(onHost)])
    expect(inner).toBe(outer)
    await expect(onHost.tx(() => txidOf(onPackage))).rejects.toThrow(/autre session/)
    await expect(onPackage.tx(() => txidOf(onHost))).rejects.toThrow(/autre session/)
  })
})
