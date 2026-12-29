// @vitest-environment node
// Agenda et Sheets au journal, par de vrais appels de Claire chez un Google simulé (jamais le vrai) : lus, confirmés,
// refusés par le schéma ou par Google, aucun texte de la personne (titre, participants, plage, valeurs) n'est écrit.
import { googleCalendar, googleSheets } from "@otomata_tech/connectors"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { createAccount } from "../../packages/plateforme/server/connectors/accounts"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { describedConnector } from "../factories/described-connector"
import { connectMcp } from "../helpers/mcp"
import { createLocalFixtures } from "../helpers/session-locale"
import { testAdminSql } from "../helpers/sql"

const SETUP = 180_000
const MARK = "MOTPRIVE"
const SHEET = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"

/** `value` sans ces clés. */
const without = (value: object, ...keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)))

/** Le connecteur livré, ses fonctions intactes, connecté par une clé : le journal ne dépend pas de la connexion. */
function byKey(delivered: { functions: readonly object[] }): ConnectorDefinition {
  const { auth, credential, modes } = describedConnector()
  const functions = delivered.functions.map((fn) => without(fn, "scopes", "levels"))
  return { ...without(delivered, "identity", "levels"), auth, credential, modes, functions } as unknown as ConnectorDefinition
}

const event = {
  calendar_id: `${MARK}@x.test`,
  summary: MARK,
  description: `d ${MARK}`,
  location: MARK,
  start: { date: "2027-01-05" },
  end: { date: "2027-01-06" },
  attendees: [{ email: `${MARK}@x.test` }],
  send_updates: "none",
}
const sheet = { spreadsheet_id: SHEET, value_input: "USER_ENTERED" }
type Outcome = "done" | "confirmed" | "refused"
const CALLS: [string, object, Outcome][] = [
  ["google_calendar_act.create_event", event, "confirmed"],
  ["google_calendar_act.update_event", { ...event, event_id: "abc123" }, "confirmed"],
  ["google_calendar_act.delete_event", { calendar_id: event.calendar_id, event_id: "abc123", send_updates: "none" }, "confirmed"],
  ["google_calendar.list_events", { calendar_id: event.calendar_id, query: MARK }, "done"],
  ["google_calendar.list_events", { calendar_id: `refus${MARK}`, query: MARK }, "refused"],
  ["google_calendar_act.create_event", { ...event, attendees: MARK, send_updates: MARK }, "refused"],
  ["google_sheets.read_ranges", { spreadsheet_id: SHEET, ranges: [`${MARK}!A1`] }, "done"],
  ["google_sheets_act.append_rows", { ...sheet, range: `${MARK}!A:A`, values: [[MARK, 1]] }, "done"],
  ["google_sheets_act.write_ranges", { ...sheet, data: [{ range: `${MARK}!A1`, values: [[MARK]] }] }, "done"],
  ["google_sheets_act.clear_ranges", { spreadsheet_id: SHEET, ranges: [`${MARK}!A1`] }, "confirmed"],
  ["google_sheets_act.append_rows", { spreadsheet_id: SHEET, range: MARK, value_input: MARK, values: MARK }, "refused"],
]

describe("Google Calendar and Sheets calls in the journal", () => {
  let fx: ReturnType<typeof createLocalFixtures>
  let ref: Awaited<ReturnType<ReturnType<typeof createLocalFixtures>["buildReferenceOrg"]>>
  let sql: ReturnType<typeof testAdminSql>
  const sent: string[] = []

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", Buffer.alloc(32, 7).toString("base64"))
    registerConnectors([byKey(googleSheets.connector), byKey(googleCalendar.connector)])
    fx = createLocalFixtures()
    sql = testAdminSql()
    ref = await fx.buildReferenceOrg()
    const { claire } = ref.people
    const db = fx.as(claire)
    const identity = await resolveIdentity(db, ref.host, { userId: claire.id, email: claire.email })
    for (const connector of ["google_sheets", "google_calendar"]) {
      const account = await createAccount(db, identity, { connector, owner_kind: "user", label: connector, mode: "reel" })
      await setAccountSecret(db, identity, { account_id: account.id, input: { secret: { api_key: "key_test" } } })
    }
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)
      sent.push(url)
      if (url.includes("refus")) return Response.json({ error: { message: `${MARK} refused` } }, { status: 400 })
      return Response.json({ id: "ev", items: [], updatedCells: 1 })
    })
  }, SETUP)
  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    registerConnectors([])
    await fx?.cleanup()
    await sql?.end({ timeout: 5 })
  }, SETUP)

  it("should never write what the person typed, whether the call ran, was confirmed or was refused", async () => {
    const { claire } = ref.people
    const session = await connectMcp({ host: ref.host }, { id: claire.id, email: claire.email, accessToken: (await fx.sessionFor(claire)).accessToken })
    const { code } = await session.openContext("Écris")
    const outcomes: Outcome[] = []
    for (const [name, args] of CALLS) {
      const asked = { ctx: code, function: name, arguments: args }
      const first = await session.call("call", asked)
      const { confirm_token } = (first.result.structuredContent ?? {}) as { confirm_token?: string }
      const last = confirm_token ? await session.call("call", { ...asked, confirm: confirm_token }) : first
      outcomes.push(last.isError ? "refused" : confirm_token ? "confirmed" : "done")
    }
    await session.flush()
    expect(outcomes).toEqual(CALLS.map(([, , outcome]) => outcome))
    // Le tiers simulé a bien reçu chaque appel que le schéma admet.
    expect(sent).toHaveLength(CALLS.length - 2)

    const rows = await sql`select tool, target, is_error, error, args from platform.journal where org_id = ${ref.org.id}`
    for (const [name] of CALLS) expect(rows.some((row) => row.target === name), name).toBe(true)
    expect(rows.filter((row) => JSON.stringify(row).includes(MARK))).toEqual([])
  }, SETUP)
})
