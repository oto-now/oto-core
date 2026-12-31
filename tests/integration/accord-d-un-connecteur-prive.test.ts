// @vitest-environment node
// Le texte de l'hôte avant de brancher un connecteur privé (`connecteurs-prives.md` § Texte à accepter), sur une vraie base et
// par la vraie porte : un connecteur servi avant que ses conditions soient demandées continue, sous le texte sans lien ; une
// définition neuve les dit, un retour non ; l'accord se range sous la clé du connecteur, pour une clé et un consentement.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AdminDeps } from "../../packages/plateforme/mcp/admin/ops"
import { PRIVATE_CONNECTOR_OPS } from "../../packages/plateforme/mcp/admin/tools/private-connector"
import type { AgreementAcceptance } from "../../packages/plateforme/schemas/agreement"
import { orgConnectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import { listOwnAccounts } from "../../packages/plateforme/server/connectors/accounts"
import type { Agreement } from "../../packages/plateforme/server/connectors/agreement-declaration"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { setConnectorApplication } from "../../packages/plateforme/server/private-connectors/application"
import { orgConnectorApplications } from "../../packages/plateforme/server/private-connectors/application-view"
import { checkRestoration } from "../../packages/plateforme/server/private-connectors/screen"
import { checkPrivateConnector, restorePrivateConnector, savePrivateConnector } from "../../packages/plateforme/server/private-connectors/service"
import { AGREEMENT } from "../factories/described-connector"
import { forgetAgreements } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type Answer, type Caller, type ConnectorDoor, type Person } from "../helpers/porte-d-un-connecteur"
import { erpConsentDefinition, erpDefinition } from "../helpers/private-connectors"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()),
  resolutionFault: async () => null,
}))

const VERSION = "20261230233100"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "the text of the host before a private connector"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
const PAGE = "https://erp.exemple.test/conditions"
const TERMS = { url: PAGE, checked_on: "2026-12-30" }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let sam: Pick<Person, "db" | "identity">
  const keys: string[] = []
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const asking = (agreement: Partial<Agreement> = {}) => registerConnectors([], { agreement: { ...AGREEMENT, ...agreement } })
  const newNamespace = () => `custom_t${hex(4)}`
  const erp = (namespace: string, more: object = {}) => {
    const { connector, functions } = erpDefinition(namespace)
    return { connector: { ...connector, ...more }, functions }
  }
  const save = async (document: object) => {
    const outcome = await savePrivateConnector(sam.db, sam.identity, document)
    if (outcome.kind === "refused") throw new Error(JSON.stringify(outcome.problems))
    keys.push(outcome.view.key)
    return outcome.view
  }
  const problems = async (document: object) => (await checkPrivateConnector(sam.db, sam.identity, document)).problems.map(({ code, path }) => `${code} ${path}`)
  const create = (caller: Caller, connector: string, more: object = {}) => door.gate(caller, "admin/accounts", { connector, owner_kind: "user", label: `Compte ${hex(3)}`, mode: "reel", ...more })
  const idIn = (answer: Answer) => (answer.data?.account as { id: string }).id
  const step = async (caller: Caller, connector: string) => {
    const { db, identity } = door.people[caller]
    const seen = await connectionStep(db, identity, { connector }, { origin: door.origin })
    return "terms" in seen ? seen.terms : undefined
  }
  const acceptedBy = async (caller: Caller, connector: string): Promise<AgreementAcceptance> => {
    const shown = await step(caller, connector)
    if (!shown) throw new Error("nothing to accept")
    return { version: shown.version, locale: shown.locale, checks: shown.checks.map(({ id }) => id) }
  }
  const due = async (caller: Caller, connector: string) => {
    const { db, identity } = door.people[caller]
    const form = (await orgConnectorAccountForms(db, identity)).find((candidate) => candidate.connector === connector)
    return [form?.agreement ?? false, (await listOwnAccounts(db, identity)).filter((account) => account.connector === connector).map((account) => [account.status, account.termsPending ?? false])]
  }
  const lines = (connector: string) => door.admin<{ id: string; user_id: string }[]>`select id, user_id from platform.terms_agreements where connector = ${connector} order by accepted_at, id`

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    registerConnectors([])
    door = await connectorDoor(`t${hex(4)}`, "Autre")
    const staff = await door.fx.createUser({ fullName: "Sam Staff" })
    await door.fx.makeStaff(staff.id)
    await door.fx.grantPlatformAccess(door.o.org.id, staff.id, null)
    const db = door.fx.as(staff)
    sam = { db, identity: await resolveIdentity(db, door.o.host, { userId: staff.id, email: staff.email }) }
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    if (door) for (const key of keys) await forgetAgreements(door.admin, key)
    await door?.cleanup()
  }, 180_000)
  beforeEach(() => {
    registerConnectors([])
    vi.spyOn(console, "error").mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should keep serving a connector saved before its terms were asked, under the text without a link, and take the agreement of its account", async () => {
    const { key, namespace } = await save(erp(newNamespace(), { label: "ERP {interne}" }))
    const id = idIn(await create("lea", key))
    expect((await door.gate("lea", `admin/accounts/${id}/secret`, { secret: { token: "k-1" } })).status).toBe(200)
    expect(await due("lea", key)).toEqual([false, [["active", false]]])

    asking()
    // Le compte sert toujours ; l'écran le dit à sa personne, et à elle seule.
    expect(await due("lea", key)).toEqual([true, [["active", true]]])
    expect(await due("claire", key)).toEqual([true, []])
    const shown = await step("lea", key)
    expect(shown).toMatchObject({ title: "Relier ERP interne", text: AGREEMENT.textWithoutTerms.fr, checks: [{ id: "right" }] })
    expect(shown?.terms).toBeUndefined()

    expect((await door.gate("lea", "hosted-link/terms", { connector: key, terms: await acceptedBy("lea", key) })).status).toBe(200)
    const [line, ...others] = await lines(key)
    expect([line.user_id, others]).toEqual([door.o.people.lea.id, []])
    expect((await door.admin`select terms_agreements from platform.accounts where id = ${id}`)[0].terms_agreements).toEqual([line.id])
    expect(await due("lea", key)).toEqual([false, [["active", false]]])
    // Rangé sous la clé : rien ne porte l'espace, que deux organisations peuvent avoir.
    expect(await lines(namespace)).toEqual([])

    // Un texte changé par l'hôte se redemande, sans rien couper.
    asking({ version: "test-2" })
    expect(await due("lea", key)).toEqual([true, [["active", true]]])
  })

  it("should connect no key without the agreement, which links to the terms of the service, nor enable an account", async () => {
    asking()
    const { key } = await save(erp(newNamespace(), { terms: TERMS }))
    expect((await create("lea", key)).error).toMatchObject({ code: "forbidden", details: { reason: "terms_required", url: `${door.origin}/connect/${key}?space=me` } })
    expect(await step("lea", key)).toMatchObject({ text: `Texte. Conditions : ${PAGE}`, terms: { url: PAGE, domain: "erp.exemple.test" } })
    const id = idIn(await create("lea", key, { terms: await acceptedBy("lea", key) }))
    expect((await door.gate("lea", `admin/accounts/${id}/secret`, { secret: { token: "k-1" } })).status).toBe(200)
    expect((await door.gate("lea", `admin/accounts/${id}/disable`, {})).status).toBe(200)
    asking({ version: "test-2" })
    expect((await door.gate("lea", `admin/accounts/${id}/enable`, {})).error?.details?.reason).toBe("terms_required")
    // L'accord d'une personne ne vaut pour aucune autre.
    expect((await create("claire", key)).error?.details?.reason).toBe("terms_required")
  })

  it("should start no consent without the agreement, and send nobody to the service", async () => {
    asking()
    const { key } = await save(erpConsentDefinition({ connector: { terms: TERMS } }, newNamespace()))
    const { db, identity } = door.people.ada
    const boundTo = (await orgConnectorApplications(db, identity, { origin: door.origin })).find((item) => item.connector === key)?.boundTo
    await setConnectorApplication(db, identity, { connector: key, client_id: "client", client_secret: randomBytes(12).toString("hex"), bound_to: boundTo })
    const refused = await door.gate("lea", "connector-consent", { connector: key })
    expect([refused.error?.details?.reason, refused.data]).toEqual(["terms_required", undefined])
    const started = await door.gate("lea", "connector-consent", { connector: key, terms: await acceptedBy("lea", key) })
    expect([started.status, new URL(String(started.data?.url)).host]).toEqual([200, "login.exemple.test"])
    expect(await lines(key)).toHaveLength(1)
  })

  it("should ask a new definition for the terms and a readable label, never an open tool nor a past version", async () => {
    const namespace = newNamespace()
    await save(erp(namespace))
    asking()
    expect(await problems(erp(namespace, { label: "ERP {1}" }))).toEqual(["private_connector_label_braces connector.label", "private_connector_terms_missing connector.terms"])
    expect(await problems(erp(namespace, { terms: { ...TERMS, url: `${PAGE}?utm_source=x` } }))).toEqual(["private_connector_terms_address connector.terms.url"])
    expect(await problems(erp(namespace, { terms: { ...TERMS, url: `${PAGE}?api_key=${randomBytes(20).toString("hex")}` } }))).toEqual(["private_connector_literal_secret connector.terms.url"])
    for (const terms of [TERMS, { none: "not_found" }, { none: "no_terms" }]) expect(await problems(erp(namespace, { terms }))).toEqual([])
    const { connector, functions } = erpDefinition(namespace)
    const open = { ...connector, auth: { kind: "none" }, modes: ["none"] } as Partial<typeof connector>
    delete open.credential
    expect((await problems({ connector: open, functions })).filter((problem) => problem.includes("terms"))).toEqual([])

    expect(await savePrivateConnector(sam.db, sam.identity, erp(namespace, { label: "ERP 2" }))).toMatchObject({ kind: "refused" })
    expect(await save(erp(namespace, { terms: TERMS }))).toMatchObject({ version: 2 })
    expect((await checkRestoration(sam.db, sam.identity, namespace, { version: 1, base: 2 })).problems).toEqual([])
    expect(await restorePrivateConnector(sam.db, sam.identity, namespace, { version: 1, base: 2 })).toMatchObject({ kind: "saved", view: { version: 3 } })
  })

  it("should say, before going back to a version without terms, the accounts whose key will be refused, in the words of a save", async () => {
    // `as AdminDeps` : ces opérations ne lisent que `db`, le reste des dépendances n'est pas monté ici.
    const preview = (op: "save_private_connector" | "restore_private_connector", input: Record<string, unknown>) =>
      PRIVATE_CONNECTOR_OPS[op].run({ deps: { db: sam.db } as AdminDeps, identity: sam.identity, input: { org: door.o.org.slug, ...input }, ctx: "" })
    const namespace = newNamespace()
    await save(erp(namespace))
    const { key } = await save(erp(namespace, { base_url: "https://erp2.exemple.test/api" }))
    const id = idIn(await create("lea", key))
    expect((await door.gate("lea", `admin/accounts/${id}/secret`, { secret: { token: "k-1" } })).status).toBe(200)
    asking()

    const back = await preview("restore_private_connector", { namespace, version: 1 })
    expect(back.data).toMatchObject({ namespace, version: 1, origin: { from: "https://erp2.exemple.test", to: "https://erp.exemple.test", accounts: 1 } })
    const saving = await preview("save_private_connector", { definition: JSON.stringify(erp(namespace, { terms: TERMS })) })
    const said = saving.text.split("\n").find((line) => line.startsWith("The address changes from"))
    expect(said).toContain("1 account will be refused until their key is set again")
    expect(back.text.split("\n")).toContain(said)

    // La version déjà servie : aucune version neuve annoncée.
    const served = await preview("restore_private_connector", { namespace, version: 2 })
    expect(served.text).toBe(`${namespace} of ${door.o.org.slug} already serves this definition (version 2): nothing changed.`)

    // Sans changement d'origine, rien de plus.
    await save(erp(namespace, { base_url: "https://erp2.exemple.test/api/v2", terms: TERMS }))
    const same = await preview("restore_private_connector", { namespace, version: 2 })
    expect([same.text.includes("The address changes"), same.data]).toEqual([false, { namespace, version: 2 }])
  })
})
