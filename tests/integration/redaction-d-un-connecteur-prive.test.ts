// @vitest-environment node
// La rédaction d'un connecteur privé par l'assistant (`docs/conception/connecteurs-prives.md` § Rédaction par
// l'assistant), par la porte MCP d'une organisation, sur une vraie base : `private_api.read` et `private_api.save` ne
// se voient que de l'équipe plateforme ; une définition refusée nomme ses problèmes sans jeton d'accord ; acceptée, elle
// n'est servie qu'après le jeton de son récapitulatif, qui dit les fonctions ajoutées, retirées et changées ; une longue
// définition se lit par parties et se recompose ; aucun journal ne garde une définition, et le journal d'administration
// nomme l'auteur de chaque version. Organisations de référence jetables. Suite portable.
import { createHash, randomBytes } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { resolveIdentity } from "@otomata_tech/oto_platform/server"
import { MAX_RESULT_CHARS } from "../../packages/plateforme/server/tool-output"
import { connectDeps } from "../helpers/mcp"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { ERP, erpDefinition } from "../helpers/private-connectors"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

// Les domaines de test ne se résolvent pas : toute adresse jugée est publique.
vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()),
  resolutionFault: () => Promise.resolve(null),
}))

const VERSION = "20261127170000"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "private connectors written by an assistant"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
/** Un texte de la définition que rien d'autre ne porte : trouvé dans un journal, il dirait qu'elle y est. */
const MARK = "Products of the catalogue whose name contains"

type Person = { id: string; email: string }
type Data = Record<string, unknown>

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 60_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let other: SqlReferenceOrg
  let sam: Person
  const savedVaultKey = process.env.PLATFORM_VAULT_KEY

  /** Une session MCP de `person` dans `org` : ses appels de fonctions, et son journal écrit après chacun. */
  async function session(person: Person, org: SqlReferenceOrg) {
    const db = fx.as(person)
    const identity = await resolveIdentity(db, org.host, { userId: person.id, email: person.email })
    const none = () => Promise.resolve(new Set<string>())
    const mcp = await connectDeps({ db, org: identity.org, caller: { kind: "member", identity }, userAgent: `private-api-${hex(4)}`, journal: [], activeConnectors: none, adoptedConnectors: none, origin: `https://${org.host}` })
    const { code } = await mcp.openContext("Ajoute une fonction au connecteur privé")
    const tool = async (name: string, args: Data) => {
      const { result, text, isError } = await mcp.call(name, { ctx: code, ...args })
      return { text, isError, data: (result.structuredContent ?? {}) as Data }
    }
    const call = (fn: string, args: Data, confirm?: unknown) => tool("call", { function: fn, arguments: args, ...(confirm === undefined ? {} : { confirm }) })
    return { tool, call, flush: mcp.flush }
  }

  /** Enregistre `definition` par ses deux temps, et rend le récapitulatif puis l'enregistrement. */
  async function saved(staff: Awaited<ReturnType<typeof session>>, definition: Data, base?: number) {
    const args = { definition, ...(base === undefined ? {} : { base_version: base }) }
    const asked = await staff.call("private_api.save", args)
    const done = await staff.call("private_api.save", args, asked.data.confirm_token)
    return { asked, done }
  }

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
    other = await fx.buildReferenceOrg()
    sam = await fx.createUser({ fullName: "Sam Staff" })
    await fx.makeStaff(sam.id)
    await fx.grantPlatformAccess(o.org.id, sam.id, null)
    await fx.grantPlatformAccess(other.org.id, sam.id, null)
  }, 180_000)

  afterAll(async () => {
    if (savedVaultKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedVaultKey
    if (o) await fx.admin`delete from platform.admin_journal where org_id in (${o.org.id}, ${other.org.id})`
    await fx?.cleanup()
  }, 180_000)

  it("should stay unknown to everyone outside the platform team, an administrator included", async () => {
    const ada = await session(o.people.ada, o)
    for (const refused of [
      await ada.call("private_api.read", {}),
      await ada.call("private_api.save", { definition: erpDefinition() }),
      await ada.tool("read", { path: "private_api.read", arguments: {} }),
      await ada.tool("read", { path: "private_api.save" }),
    ]) {
      expect(refused.isError, refused.text).toBe(true)
      expect(refused.text).toMatch(/^(not_found: )?Unknown function private_api\./)
    }
    const listed = await ada.tool("read", { path: "functions" })
    const found = await ada.tool("find", { query: "enregistrer un connecteur privé Custom API", type: "function" })
    expect([listed.text, found.text].filter((text) => text.includes("private_api"))).toEqual([])
    const staff = await session(sam, o)
    expect((await staff.tool("find", { query: "enregistrer un connecteur privé Custom API", type: "function" })).text).toContain("private_api.save")
    expect((await staff.tool("read", { path: "functions" })).text).toContain("private_api.read")
    expect((await staff.tool("read", { path: "private_api.read", arguments: {} })).text).toContain("has no private connector")
  })

  it("should name every problem of a refused definition, with nothing to confirm and nothing saved", async () => {
    const staff = await session(sam, o)
    const broken = erpDefinition("custom_casse")
    broken.connector.base_url = "http://erp.exemple.test/api"
    broken.connector.auth.kind = "oauth2_user"
    const refused = await staff.call("private_api.save", { definition: broken })
    expect(refused.isError).toBe(false)
    expect(refused.text).toContain("nothing was saved. Fix them all")
    expect(refused.text).not.toContain("explicit approval")
    expect([refused.data.status, refused.data.confirm_token]).toEqual([undefined, undefined])
    expect((refused.data.result as { problems: unknown[] }).problems.length).toBeGreaterThan(1)
    // `confirm: true` ne passe pas outre : la définition est jugée à nouveau.
    expect((await staff.call("private_api.save", { definition: broken }, true)).text).toContain("nothing was saved")
    expect((await staff.call("private_api.read", { namespace: "custom_casse" })).text).toContain("No private connector custom_casse")
  })

  it("should save only with the token of the summary, which names what is added, removed and changed", async () => {
    const staff = await session(sam, o)
    const first = erpDefinition()
    expect((await staff.call("private_api.save", { definition: first }, true)).data.status).toBe("needs_confirmation")
    expect((await staff.call("private_api.read", {})).text).toContain("has no private connector")
    const created = await saved(staff, first)
    expect(created.asked.text).toContain(`About to create the private connector ${ERP}`)
    // L'adresse des clés et les fonctions se lisent avant l'accord.
    expect(created.asked.text).toContain("Its keys will be sent to https://erp.exemple.test. Functions (2): search_produits, create_commande. Asking for confirmation: create_commande.")
    expect(created.done.text).toContain(`${ERP} of ${o.org.slug} is served at version 1.`)

    // Une fonction ajoutée, une changée ; puis la même définition amputée d'une fonction, sous le jeton de la première.
    const [search, create] = first.functions
    const next = { connector: { ...first.connector, version: "1.1.0" }, functions: [{ ...search, description: "Products, by name." }, create, { ...search, name: "search_clients" }] }
    const asked = await staff.call("private_api.save", { definition: next, base_version: 1 })
    expect(asked.text).toContain("Functions: 2 in version 1, 3 in this definition. Added: search_clients. Removed: none. Changed: search_produits. Changed in the connector itself: version.")
    const shorter = { ...next, functions: next.functions.slice(1) }
    const swapped = await staff.call("private_api.save", { definition: shorter, base_version: 1 }, asked.data.confirm_token)
    expect(swapped.data.status).toBe("needs_confirmation")
    expect(swapped.text).toContain("Removed: search_produits.")
    expect((await staff.call("private_api.save", { definition: next, base_version: 1 }, asked.data.confirm_token)).text).toContain("is served at version 2.")

    const read = await staff.call("private_api.read", { namespace: ERP })
    expect((read.data.result as { private_connector: { document: unknown } }).private_connector.document).toEqual(next)
    const past = await staff.call("private_api.read", { namespace: ERP, version: 1 })
    expect((past.data.result as { private_connector: { document: unknown } }).private_connector.document).toEqual(first)
    // L'organisation est celle de l'adresse appelée : une autre ne montre rien de celle-ci.
    expect((await (await session(sam, other)).call("private_api.read", {})).text).toContain("has no private connector")
  })

  it("should refuse a definition that starts from a version no longer the last one, and a token used twice", async () => {
    const staff = await session(sam, o)
    const first = erpDefinition("custom_course")
    await saved(staff, first)
    const label = (text: string) => ({ ...first, connector: { ...first.connector, label: text } })
    // Sans version de départ sur un connecteur qui existe, puis une version périmée : refusés dès le récapitulatif.
    expect(await staff.call("private_api.save", { definition: label("A") })).toMatchObject({ isError: true, text: expect.stringContaining("No base_version was given, but custom_course is at version 1") })
    // Deux récapitulatifs partis de la version 1 : le second accord n'écrase pas ce que le premier a enregistré.
    const [a, b] = [{ definition: label("A"), base_version: 1 }, { definition: label("B"), base_version: 1 }]
    const [askedA, askedB] = [await staff.call("private_api.save", a), await staff.call("private_api.save", b)]
    expect((await staff.call("private_api.save", a, askedA.data.confirm_token)).text).toContain("is served at version 2.")
    expect(await staff.call("private_api.save", b, askedB.data.confirm_token)).toMatchObject({ isError: true, text: expect.stringContaining("starts from version 1, but custom_course is at version 2") })
    expect(await staff.call("private_api.save", a, askedA.data.confirm_token)).toMatchObject({ isError: true, text: expect.stringMatching(/^Nothing was run: this confirm_token was used on .* and the call was carried out\./) })
    expect((await staff.call("private_api.read", { namespace: "custom_course" })).text).toContain("custom_course (A): version 2")
    // Relue aussi sous le verrou de l'écriture : deux accords au même instant, un seul enregistre.
    const next = [{ definition: label("C"), base_version: 2 }, { definition: label("D"), base_version: 2 }]
    const asked = await Promise.all(next.map((args) => staff.call("private_api.save", args)))
    const both = await Promise.all(next.map((args, i) => staff.call("private_api.save", args, asked[i].data.confirm_token)))
    expect(both.map((one) => one.isError).sort()).toEqual([false, true])
  })

  it("should serve a long definition by parts that fit one result and rebuild it whole", async () => {
    const staff = await session(sam, o)
    const base = erpDefinition("custom_long")
    const functions = Array.from({ length: 60 }, (_, rank) => ({ ...base.functions[0], name: `search_${rank}`, description: `Products of shelf ${rank}. ${"Each one with its « label » and \"price\". ".repeat(20)}`.trim() }))
    const definition = { ...base, functions }
    expect((await saved(staff, definition)).done.text).toContain("is served at version 1.")
    const parts: unknown[] = []
    let cursor: unknown
    let pages = 0
    do {
      const page = await staff.call("private_api.read", { namespace: "custom_long", ...(cursor ? { cursor } : {}) })
      expect([JSON.stringify(page.data).length <= MAX_RESULT_CHARS, page.data.truncated]).toEqual([true, undefined])
      parts.push(...page.text.split("\n").flatMap((line) => /^(?:connector|functions\[\d+\]): (\{.*\})$/.exec(line)?.[1] ?? []).map((json) => JSON.parse(json) as unknown))
      cursor = (page.data.result as { next_cursor?: string | null }).next_cursor
      pages += 1
    } while (cursor && pages < 10)
    expect(pages).toBeGreaterThan(1)
    const [connector, ...rest] = parts
    expect({ connector, functions: rest }).toEqual(definition)
  })

  it("should keep no definition in any journal, and name the author of each version in the admin journal", async () => {
    const staff = await session(sam, o)
    const definition = erpDefinition("custom_trace")
    await saved(staff, definition)
    // Refusés avant la fonction : un nom mal écrit ou absent, une définition hors de sa place ou en texte.
    await staff.call("privateapi.save", { definition })
    await staff.call("privateapi.save", definition)
    await staff.call("private_connector.save", definition)
    await staff.call("private_api_act.save", { definition: JSON.stringify(definition) })
    await staff.tool("call", { function: "private_api.save", definition })
    await staff.tool("call", { function: "private_connector.save", definition })
    await staff.tool("call", { definition })
    await staff.call("private_api.save", { definition: JSON.stringify(definition) })
    await staff.tool("read", { path: "private_api.save", arguments: { definition } })
    await staff.flush()
    const lines = await fx.admin<{ target: string; text: string }[]>`select target, args::text || coalesce(error, '') as text from platform.journal where org_id = ${o.org.id} and user_id = ${sam.id} and (tool like '%call' or tool like '%read')`
    expect(lines.length).toBeGreaterThanOrEqual(11)
    expect(lines.filter((line) => line.text.includes(MARK) || line.text.includes("erp.exemple.test"))).toEqual([])
    // Un refus d'avant l'admission ne garde pas même l'empreinte : restent la version écrite et le refus de la fonction.
    const sha256 = createHash("sha256").update(JSON.stringify(definition)).digest("hex")
    expect(lines.filter((line) => line.text.includes(sha256)).length).toBeGreaterThanOrEqual(2)
    const written = await fx.admin<{ user_id: string; tool: string; op: string; args: unknown }[]>`
      select user_id, tool, op, args from platform.admin_journal where org_id = ${o.org.id} and target = 'private_connector:custom_trace v1'`
    expect(written).toEqual([{ user_id: sam.id, tool: "private_api", op: "save", args: { definition: { sha256, bytes: Buffer.byteLength(JSON.stringify(definition)) } } }])
  })
})
