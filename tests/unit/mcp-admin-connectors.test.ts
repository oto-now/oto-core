// @vitest-environment node
// `admin_connector` par InMemoryTransport sur une vraie base (E08-S06, AC7 à AC13 ; E01-S10, lot t1-d2a) :
// catalogue, activation et désactivation d'E04-S01 et d'E08-S03, comptes par libellé, règles d'un compte
// (`server/rules.ts`) ; les refus des services rendus tels quels, et ceux que le service décide avant
// toute écriture (`security-patterns.md § Droits dans le service`). La base des tests admin avec l'arbre
// d'acme (`seedAdminFixture`) et les lignes de `connectorTables` sont semées une fois pour le fichier ; ce
// qu'un test y change, il le défait après lui, même en échec (`undo`). La RLS n'isole que les
// organisations : le compte personnel de Claire, invisible pour l'équipe plateforme, revient à chaque
// lecture, et le service l'écarte. En suite portable (`sqlConfigured`) : le projet, ou le Postgres nu du job `bare-postgres`.
import * as z from "zod/v4"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { resolveAdminOrg } from "../../packages/plateforme/server/admin/context"
import { defineErpFunction, registerFunctions } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions } from "../../packages/plateforme/server/catalog/registry"
import { providerOf } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { listAccountRules } from "../../packages/plateforme/server/rules"
import { asNeverShared, describedConnector, AGREEMENT, hostedConnector, PROVIDER } from "../factories/described-connector"
import { adminTree, codes, connectAdminMcp, NODES, ORGS, PERSONS, TEAMS, type AdminPerson } from "../helpers/mcp-admin"
import { seedAdminFixture, type AdminFixtureSql } from "../helpers/mcp-admin-sql"
import { hex } from "../helpers/plateforme"
import type { Row, Tables } from "../helpers/simulated-db"
import { isoInstants, sqlConfigured, seedWithAdmin, type SeededData, portable } from "../helpers/sql"
import { recordRequests, requestedWrites, undoAll, type RecordedRequest } from "../helpers/spy-t1-d2a"
import "../helpers/mail-simule"

const NETWORK_TIMEOUT = 60_000
const SETUP_TIMEOUT = 180_000

const ACTIVATED_AT = "2026-09-24T10:00:00.000Z"
const DEFAULTS =
  "Without a rule, members read an organisation account, its team uses a team account up to its sensitive functions, its owner manages a personal one. A sensitive function needs the level sensitive, above write."
const NOTHING = (verb: string) => `Nothing was ${verb}. Show this to the user and ask for explicit approval, then call again with confirm: true.`

const accountId = (n: number) => `c1000000-0000-4000-8000-00000000000${n}`

function account(n: number, label: string, owner: Row, status = "active"): Row {
  const columns = { owner_kind: "org", owner_team_id: null, owner_user_id: null, ...owner }
  return { id: accountId(n), org_id: ORGS.acme.id, connector: "mail", label, mode: "simule", status, ...columns }
}

function accountRule(n: number, subject: Row, level: string): Row {
  const columns = { subject_team_id: null, subject_user_id: null, ...subject }
  return { id: `f1000000-0000-4000-8000-00000000000${n}`, org_id: ORGS.acme.id, node_id: null, account_id: accountId(1), ...columns, level }
}

/**
 * `mail` actif chez acme ; quatre comptes, dont le compte personnel de Claire (invisible pour l'équipe
 * plateforme, H61) et un compte désactivé ; la procédure publiée `ventes/relance` appelle `mail` dans un
 * bloc publié (son brouillon ne compte pas) ; sur « Mail Ventes », Support et Marc en lecture.
 */
function connectorTables(tables: Tables): void {
  adminTree(tables)
  tables.connector_activations = [{ org_id: ORGS.acme.id, connector: "mail", state: "active", activated_by: PERSONS.ada.id, updated_at: ACTIVATED_AT }]
  tables.accounts = [
    account(1, "Mail Ventes", { owner_kind: "team", owner_team_id: TEAMS.ventes.id }),
    account(2, "Mail Acme", {}),
    account(3, "Mail Direction", { owner_kind: "user", owner_user_id: PERSONS.claire.id }),
    account(4, "Mail Ancien", {}, "disabled"),
  ]
  const call = (n: number, state: string, fn: string) => ({ id: `b1000000-0000-4000-8000-00000000000${n}`, org_id: ORGS.acme.id, node_id: NODES["ventes/relance"], state, type: "call", data: { function: fn, args: {} } })
  tables.blocks = [call(1, "published", "mail.send_draft"), call(2, "draft", "mail.create_draft")]
  tables.access_rules.push(accountRule(1, { subject_team_id: TEAMS.support.id }, "read"), accountRule(2, { subject_user_id: PERSONS.marc.id }, "read"))
}

/** Dix procédures publiées de plus sous support, dont un bloc publié appelle `mail` : avec ventes/relance, onze. */
function tenMoreProcedures(tables: Tables): void {
  const relance = tables.nodes.find((row) => row.id === NODES["ventes/relance"])
  for (let index = 0; index < 10; index++) {
    const n = String(index).padStart(2, "0")
    const node = { ...relance, id: `e2000000-0000-4000-8000-0000000000${n}`, path: `support/proc_${n}`, parent_id: NODES.support }
    tables.nodes.push(node)
    const data = { function: "mail.create_draft", args: {} }
    tables.blocks.push({ id: `b2000000-0000-4000-8000-0000000000${n}`, org_id: ORGS.acme.id, node_id: node.id, state: "published", type: "call", data })
  }
}

/** Chaque bloc à une place : la base l'exige hors des lignes de tableau (`blocks_position_check`), la base simulée ne la pose pas. */
function placed(blocks: Row[]): Row[] {
  return blocks.map((block, index) => ({ position: index + 1, ...block }))
}

/** Les lignes que `connectorTables` ajoute à l'arbre d'acme : activation, comptes, blocs d'appel, règles des comptes. */
function connectorRows(): Tables {
  const tables: Tables = { access_rules: [] }
  connectorTables(tables)
  return { connector_activations: tables.connector_activations, accounts: tables.accounts, blocks: placed(tables.blocks), access_rules: tables.access_rules }
}

/**
 * La lecture des règles d'un compte (`listAccountRules`) : `access_rules` par égalité sur `account_id`
 * (`account_id = ?`), à part celle des faits de la décision (une liste de comptes, `access.ts`).
 */
const ruleListings = (requests: readonly RecordedRequest[]) =>
  requests.filter((request) => request.objects.includes("access_rules") && /\baccount_id\s*=\s*\?/.test(request.text))

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  registerFunctions([])
  registerConnectors([])
})

describe.skipIf(!sqlConfigured)(portable("admin_connector of the admin MCP (E08-S06)"), { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let admin: AdminFixtureSql
  /** Ce que le test en cours a changé dans la graine, défait après lui dans l'ordre inverse, même en échec. */
  const undo: (() => Promise<unknown>)[] = []

  beforeAll(async () => {
    seed = seedWithAdmin()
    admin = await seedAdminFixture(seed, { tree: true })
    await admin.write(connectorRows())
  }, SETUP_TIMEOUT)

  afterEach(() => undoAll(undo), SETUP_TIMEOUT)

  afterAll(async () => {
    try {
      await admin?.forgetJournal()
    } finally {
      await seed?.cleanup()
    }
  }, SETUP_TIMEOUT)

  /** Le MCP admin de `caller` sur la graine, espionné, sa session ouverte, et `admin_connector` sur acme. */
  async function session(caller: AdminPerson = "sam") {
    const deps = await admin.deps(caller)
    const spy = recordRequests(deps.db)
    const mcp = await connectAdminMcp({ ...deps, db: spy.db })
    const { code } = await mcp.openAdmin()
    const connector = (args: Record<string, unknown>) => mcp.call("admin_connector", { ctx: code, org: admin.orgs.acme.slug, ...args })
    return { spy, journal: deps.journal, connector }
  }

  /** L'activation de `mail` de la graine (par Ada, à `ACTIVATED_AT`), remise après le test : réécrite, puisqu'une mise à jour y poserait l'heure (`set_updated_at`). */
  function restoreActivation(): void {
    undo.push(async () => {
      await seed.admin`delete from platform.connector_activations where org_id = ${admin.orgs.acme.id}`
      await admin.write({ connector_activations: connectorRows().connector_activations })
    })
  }

  async function withoutActivation(): Promise<void> {
    restoreActivation()
    await seed.admin`delete from platform.connector_activations where org_id = ${admin.orgs.acme.id}`
  }

  async function activations() {
    return admin.readable([...(await seed.admin`select connector, state, activated_by from platform.connector_activations where org_id = ${admin.orgs.acme.id}`)])
  }

  /** Le statut d'un compte de la graine, dans la base. */
  async function statusOf(simulated: string): Promise<string | undefined> {
    const [row] = await seed.admin<{ status: string }[]>`select status from platform.accounts where id = ${admin.id(simulated)}`
    return row?.status
  }

  /** Les règles de « Mail Ventes » dans la base, `[sujet, niveau]` en identifiants simulés, triées. */
  async function ventesRules(): Promise<string[][]> {
    const rows = await seed.admin`select subject_team_id, subject_user_id, level from platform.access_rules where account_id = ${admin.id(accountId(1))}`
    return admin
      .readable([...rows])
      .map((rule) => [String(rule.subject_team_id ?? rule.subject_user_id), String(rule.level)])
      .sort()
  }

  /** Les règles de « Mail Ventes » de la graine, remises après le test. */
  function restoreVentesRules(): void {
    undo.push(async () => {
      await seed.admin`delete from platform.access_rules where account_id = ${admin.id(accountId(1))}`
      await admin.write({ access_rules: connectorRows().access_rules })
    })
  }

  describe("admin_connector catalogue (AC7)", () => {
    it("should list each activable connector with its state and functions, then the functions that are always active", async () => {
      // Un connecteur réel déclaré par l'hôte (moteur des connecteurs décrits), à côté du mail simulé du paquet.
      registerConnectors([describedConnector()])
      registerFunctions([
        defineErpFunction({ name: "erp.lookup_customer", class: "read", description: "Reads a customer.", schema: z.strictObject({ code: z.string() }), examples: [{ code: "C-1" }], run: async () => ({ text: "ok" }) }),
      ])
      const { connector } = await session()
      const listed = await connector({ op: "catalogue" })
      // Trois connecteurs natifs : `table`, `node` (E11-S02, AC-h1 : abandon d'un brouillon, corbeille) et `upload`
      // (E10-S02 lot f, ADR-018 : le dépôt par lien).
      const native = catalogFunctions().filter((fn) => fn.origin === "paquet" && fn.connector === "table")
      const nodes = catalogFunctions().filter((fn) => fn.origin === "paquet" && fn.connector === "node")
      const uploads = catalogFunctions().filter((fn) => fn.origin === "paquet" && fn.connector === "upload")
      // Les fonctions d'un connecteur activable, par nom.
      const crm = catalogFunctions()
        .filter((fn) => fn.connector === "crm")
        .sort((a, b) => a.name.localeCompare(b.name))
      expect(nodes.map((fn) => `${fn.name} (${fn.class})`)).toEqual(["node.discard_draft (sensitive)", "node.trash (sensitive)", "node.move (write)", "node.describe (read)", "node.write_many (write)", "node.export_tree (read)", "node.import_tree (write)", "node.tree (read)", "node.check (read)", "node.count (read)", "node.access (read)", "node.share (sensitive)", "node.public_link (sensitive)"])
      expect(uploads.map((fn) => `${fn.name} (${fn.class})`)).toEqual(["upload.link (write)"])
      expect(listed.text).toBe(
        [
          `- crm (live): open by default — ${crm.map((fn) => `${fn.name} (${fn.class})`).join(", ")}`,
          "- mail (simulated): active since 2026-09-24 by Ada Martin — mail.create_draft (write), mail.send_draft (sensitive)",
          `- table (built in): always active — ${native.map((fn) => `${fn.name} (${fn.class})`).join(", ")}`,
          `- node (built in): always active — ${nodes.map((fn) => `${fn.name} (${fn.class})`).join(", ")}`,
          "- upload (built in): always active — upload.link (write)",
          "- connector (built in): always active — connector.connect (read)",
          "- file (built in): always active — file.keep (write)",
          "- job (built in): always active — job.read (read)",
          "- comment (built in): always active — comment.list (read), comment.add (write), comment.edit (write), comment.delete (sensitive), comment.resolve (write), comment.mark_read (write)",
          "- citation (built in): always active — citation.cited_by (read)",
          "- team (built in): always active — team.shares (read), team.create (write), team.from_folder (sensitive)",
          "- member (built in): always active — member.list (read), member.add (write), member.set_teams (write), member.remove (sensitive)",
          "- private_api (built in): always active — private_api.read (read), private_api.save (sensitive)",
          "- application functions: always active — erp.lookup_customer (read)",
        ].join("\n"),
      )
      expect(isoInstants(listed.structured?.connectors)).toEqual([
        { name: "crm", kind: "live", activable: true, state: "active", since: null, functions: crm.map((fn) => ({ name: fn.name, class: fn.class })) },
        {
          name: "mail",
          kind: "simulated",
          activable: true,
          state: "active",
          since: ACTIVATED_AT,
          functions: [
            { name: "mail.create_draft", class: "write" },
            { name: "mail.send_draft", class: "sensitive" },
          ],
        },
        { name: "table", kind: "built_in", activable: false, state: "always_active", since: null, functions: native.map((fn) => ({ name: fn.name, class: fn.class })) },
        { name: "node", kind: "built_in", activable: false, state: "always_active", since: null, functions: nodes.map((fn) => ({ name: fn.name, class: fn.class })) },
        { name: "upload", kind: "built_in", activable: false, state: "always_active", since: null, functions: [{ name: "upload.link", class: "write" }] },
        { name: "connector", kind: "built_in", activable: false, state: "always_active", since: null, functions: [{ name: "connector.connect", class: "read" }] },
        { name: "file", kind: "built_in", activable: false, state: "always_active", since: null, functions: [{ name: "file.keep", class: "write" }] },
        { name: "job", kind: "built_in", activable: false, state: "always_active", since: null, functions: [{ name: "job.read", class: "read" }] },
        {
          name: "comment",
          kind: "built_in",
          activable: false,
          state: "always_active",
          since: null,
          functions: [
            { name: "comment.list", class: "read" },
            { name: "comment.add", class: "write" },
            { name: "comment.edit", class: "write" },
            { name: "comment.delete", class: "sensitive" },
            { name: "comment.resolve", class: "write" },
            { name: "comment.mark_read", class: "write" },
          ],
        },
        { name: "citation", kind: "built_in", activable: false, state: "always_active", since: null, functions: [{ name: "citation.cited_by", class: "read" }] },
        {
          name: "team",
          kind: "built_in",
          activable: false,
          state: "always_active",
          since: null,
          functions: [
            { name: "team.shares", class: "read" },
            { name: "team.create", class: "write" },
            { name: "team.from_folder", class: "sensitive" },
          ],
        },
        {
          name: "member",
          kind: "built_in",
          activable: false,
          state: "always_active",
          since: null,
          functions: [
            { name: "member.list", class: "read" },
            { name: "member.add", class: "write" },
            { name: "member.set_teams", class: "write" },
            { name: "member.remove", class: "sensitive" },
          ],
        },
        {
          name: "private_api",
          kind: "built_in",
          activable: false,
          state: "always_active",
          since: null,
          functions: [
            { name: "private_api.read", class: "read" },
            { name: "private_api.save", class: "sensitive" },
          ],
        },
        { name: "application", kind: "application", activable: false, state: "always_active", since: null, functions: [{ name: "erp.lookup_customer", class: "read" }] },
      ])
      // Sans ligne d'activation, le connecteur activable est ouvert par défaut (HN-E08S06-9, décision du 2026-11-25).
      await withoutActivation()
      const untouched = await session()
      expect((await untouched.connector({ op: "catalogue" })).text.split("\n")[1]).toBe("- mail (simulated): open by default — mail.create_draft (write), mail.send_draft (sensitive)")
    })

    it("should page a catalogue larger than 45,000 characters by cursor, saying the total, and narrow it by name or domain", async () => {
      // 120 connecteurs réels de six fonctions : bien plus que ce qui tient sous le plafond ; l'un porte un domaine.
      const bulk = Array.from({ length: 120 }, (_, index) => describedConnector(`bulk${String(index).padStart(3, "0")}`))
      registerConnectors([...bulk, { ...describedConnector("compta"), label: "Compta", logoDomain: "ledger.example" }])
      const { connector } = await session()
      const names = (result: { structured: Record<string, unknown> | null }) => (result.structured?.connectors as { name: string }[]).map((entry) => entry.name)
      const first = await connector({ op: "catalogue" })
      const total = first.structured?.total as number
      // Un connecteur par nom de connecteur du registre, activable ou natif : sans fonction de l'application, pas de ligne `application`.
      expect(total).toBe(new Set(catalogFunctions().map((fn) => fn.connector)).size)
      expect(total).toBeGreaterThan(121)
      expect(names(first).length).toBeLessThan(total)
      expect(JSON.stringify(first.structured).length).toBeLessThanOrEqual(45_000)
      expect(first.structured?.truncated).toBeUndefined()
      const cursor = first.structured?.next_cursor as string
      expect(first.text.split("\n").at(-1)).toBe(`Shown 1 to ${names(first).length} of ${total} connectors. next_cursor: ${cursor} (call catalogue again with this cursor for the rest).`)
      // Page après page jusqu'au bout : chaque connecteur une fois, la dernière page sans curseur.
      const served = [...names(first)]
      let next: string | null = cursor
      while (next) {
        const page = await connector({ op: "catalogue", cursor: next })
        expect(names(page)[0]).toBe(next)
        served.push(...names(page))
        next = page.structured?.next_cursor as string | null
      }
      expect(served.length).toBe(total)
      expect(new Set(served).size).toBe(total)
      // Le filtre, sans casse : par nom, puis par domaine de l'outil ; rien ne correspond, et le dire.
      const byName = await connector({ op: "catalogue", filter: "MAIL" })
      expect([names(byName), byName.structured?.total, byName.structured?.next_cursor]).toEqual([["mail"], 1, null])
      expect(byName.text.split("\n")[0]).toBe(`1 of ${total} connectors match "MAIL".`)
      expect(names(await connector({ op: "catalogue", filter: "ledger" }))).toEqual(["compta"])
      expect((await connector({ op: "catalogue", filter: "fax" })).text).toBe(`No connector matches "fax" among ${total}.`)
      // Un curseur qui ne nomme plus aucun connecteur : la première page, dite.
      const stale = await connector({ op: "catalogue", filter: "bulk", cursor: "gone" })
      expect(stale.text.split("\n")[0]).toBe("The cursor is no longer valid: this is the first page again.")
      expect(names(stale)[0]).toBe("bulk000")
    })
  })

  describe("admin_connector activate (AC8)", () => {
    it("should activate a connector, say when it was already active, and serve the refusals of E04-S01", async () => {
      await withoutActivation()
      const { journal, connector } = await session()
      const acme = admin.orgs.acme.slug
      expect((await connector({ op: "activate", connector: "mail" })).text).toBe(`mail is now active in ${acme}: its functions are callable at once.`)
      expect(await activations()).toEqual([expect.objectContaining({ connector: "mail", state: "active", activated_by: PERSONS.sam.id })])
      expect((await connector({ op: "activate", connector: "mail" })).text).toBe(`mail is already active in ${acme}; nothing changed.`)
      expect((await connector({ op: "activate", connector: "fax" })).text).toBe("Unknown connector fax. Connectors you can activate: mail.")
      expect((await connector({ op: "activate", connector: "table" })).text).toBe("table is built in: it is always active and has no accounts.")
      expect(codes(journal)).toEqual([null, null, "not_found", "invalid_arguments"])
    })
  })

  describe("admin_connector activate, a connector whose provider the host names", () => {
    it("should always refuse, by the page an administrator opens, and leave neither activation nor trace", async () => {
      const name = `t${hex(4)}`
      registerConnectors([hostedConnector(name)], {
        hostCredentials: { [name]: () => ({ api_key: "k" }) },
        providers: { [name]: PROVIDER },
      })
      undo.push(async () => {
        await seed.admin`delete from platform.connector_activations where connector = ${name}`
        await seed.admin`delete from platform.connectors where name = ${name}`
      })
      const { connector } = await session()
      const states = async () => (await seed.admin<{ state: string }[]>`select state from platform.connector_activations where connector = ${name}`).map(({ state }) => state)
      const refused = await connector({ op: "activate", connector: name })
      expect(refused.text).toMatch(new RegExp(`opens this connector, from their own web session\\. Nothing was opened\\. Give them the address of the page: https://\\S+/connect/${name}\\?\\S*activate=1`))
      expect(refused.text).not.toContain(providerOf(name)!.digest)
      expect([await states(), await seed.admin`select 1 from platform.provider_authorizations where connector = ${name}`]).toEqual([[], []])
    })
  })

  describe("admin_connector deactivate (AC9)", () => {
    it("should summarise the impact of a deactivation without deactivating, naming 10 procedures at most, then deactivate once confirmed", async () => {
      restoreActivation()
      const scratch: Tables = {}
      adminTree(scratch)
      tenMoreProcedures(scratch)
      const procedures = scratch.nodes.filter((node) => String(node.path).startsWith("support/proc_"))
      const added = new Set(procedures.map((node) => node.id))
      undo.push(() => seed.admin`delete from platform.nodes where org_id = ${admin.orgs.acme.id} and path in ${seed.admin(procedures.map((node) => String(node.path)))}`)
      await admin.write({ nodes: procedures, blocks: placed(scratch.blocks.filter((block) => added.has(block.node_id))) })
      const { connector } = await session()
      const acme = admin.orgs.acme.slug
      const summary = await connector({ op: "deactivate", connector: "mail" })
      const named = Array.from({ length: 10 }, (_, index) => `support/proc_${String(index).padStart(2, "0")}`).join(", ")
      expect(summary.text).toBe(
        [
          `About to deactivate mail in ${acme}: its functions (mail.create_draft, mail.send_draft) stop at once for everyone (not_enabled); 11 published procedures call it in their call blocks (${named}, +1 more) and will fail at those steps; its 3 accounts are kept.`,
          NOTHING("deactivated"),
        ].join("\n"),
      )
      expect(summary.structured?.next_actions).toEqual([])
      expect((await activations())[0]).toMatchObject({ state: "active" })
      expect((await connector({ op: "deactivate", connector: "mail", confirm: true })).text).toBe(`mail deactivated in ${acme}: its functions answer not_enabled from now on.`)
      expect((await activations())[0]).toMatchObject({ state: "inactive" })
      expect((await connector({ op: "deactivate", connector: "mail" })).text).toBe(`mail is not active in ${acme}; nothing changed.`)
    })
  })

  describe("admin_connector accounts (AC10)", () => {
    it("should list the accounts the caller sees, disabled ones included, and say how to create the first one", async () => {
      const { connector } = await session()
      expect((await connector({ op: "accounts" })).text).toBe(
        [
          "- Mail Acme · mail · organisation · simulated · active",
          "- Mail Ancien · mail · organisation · simulated · disabled",
          "- Mail Ventes · mail · team Ventes · simulated · active",
        ].join("\n"),
      )
      // `demo`, sans compte dans la graine : les comptes d'acme, que lisent les autres tests, restent.
      const { demo } = admin.orgs
      expect((await connector({ op: "accounts", org: demo.slug })).text).toBe(
        `${demo.slug} has no account yet. Create one with admin_connector {"op": "create_account"}.`,
      )
    })

    it("should say the mark of an account, its reason and its date, in the line and in the data (oto-core#69)", async () => {
      const ventes = admin.id(accountId(1))
      undo.push(() => seed.admin`update platform.accounts set health = '{}'::jsonb where id = ${ventes}`)
      await seed.admin`update platform.accounts set health = ${seed.admin.json({ mark: { reason: "credential_rejected", at: "2026-10-17T09:12:34.000+00:00" } })} where id = ${ventes}`
      const { connector } = await session()
      const output = await connector({ op: "accounts" })
      expect(output.text.split("\n")[2]).toBe("- Mail Ventes · mail · team Ventes · simulated · active · marked: key refused since 2026-10-17 09:12 UTC")
      expect(output.structured).toMatchObject({ accounts: [{}, {}, { label: "Mail Ventes", mark: { reason: "credential_rejected", at: "2026-10-17T09:12:34.000Z" } }] })
    })
  })

  describe("admin_connector create_account (AC11)", () => {
    it("should create a simulated team account, and refuse a personal owner, a live mode, a taken label and an unknown connector", async () => {
      undo.push(() => seed.admin`delete from platform.accounts where org_id = ${admin.orgs.acme.id} and label = 'Mail Support'`)
      const { journal, connector } = await session()
      const create = (args: Record<string, unknown>) => connector({ op: "create_account", connector: "mail", ...args })
      expect((await create({ account: "Mail Support", owner: "team:support" })).text).toBe(
        `Simulated account Mail Support (mail) created in ${admin.orgs.acme.slug}, owned by team Support. Nothing it does leaves the server.`,
      )
      const created = await seed.admin`select label, owner_kind, owner_team_id, mode, status from platform.accounts where org_id = ${admin.orgs.acme.id} and label = 'Mail Support'`
      expect(admin.readable([...created])).toEqual([{ label: "Mail Support", owner_kind: "team", owner_team_id: TEAMS.support.id, mode: "simule", status: "active" }])
      expect((await create({ account: "Mail Claire", owner: `user:${admin.persons.claire.email}` })).text).toBe(
        "owner must be org or team:<slug>: a personal account is created by its owner, not by the platform team.",
      )
      expect((await create({ account: "Mail Live", owner: "org", mode: "reel" })).text).toBe(
        "mail is simulated in this version: its accounts are simulated, a live account is not available. Create it with mode simule.",
      )
      // Le libellé d'un compte du même propriétaire, sans casse : l'index unique (propriétaire, libellé) refuse (N6).
      expect((await create({ account: "mail acme", owner: "org" })).text).toBe("An account labelled mail acme already exists for the same owner in Acme Test.")
      expect((await create({ account: "Fax", connector: "fax", owner: "org" })).text).toBe("Unknown connector fax. Connectors you can activate: mail.")
      expect(codes(journal)).toEqual([null, "invalid_arguments", "unavailable_in_v1", "conflict", "not_found"])
    })
  })

  describe("admin_connector disable_account (AC12)", () => {
    it("should summarise the disabling of an account found by its label, disable it once confirmed, and never find an account the caller cannot see", async () => {
      undo.push(() => seed.admin`update platform.accounts set status = 'active' where id = ${admin.id(accountId(1))}`)
      const { connector } = await session()
      const disable = (args: Record<string, unknown>) => connector({ op: "disable_account", ...args })
      expect((await disable({ account: "mail ventes" })).text).toBe(
        [
          "About to disable account Mail Ventes (mail, team Ventes): calls that resolve to it fail from now on. Its secret is kept: whoever manages it can enable it again from the dashboard's Connectors screen.",
          NOTHING("disabled"),
        ].join("\n"),
      )
      expect(await statusOf(accountId(1))).toBe("active")
      expect((await disable({ account: "Mail Ventes", confirm: true })).text).toBe("Account Mail Ventes disabled.")
      expect(await statusOf(accountId(1))).toBe("disabled")
      expect((await disable({ account: "Mail Ventes" })).text).toBe("Account Mail Ventes is already disabled; nothing changed.")
      // Le compte personnel de Claire est de niveau 0 : ni trouvé, ni nommé dans la liste.
      expect((await disable({ account: "Mail Direction", confirm: true })).text).toBe(
        `No account labelled Mail Direction in ${admin.orgs.acme.slug}. Accounts: Mail Acme, Mail Ancien, Mail Ventes.`,
      )
      expect((await disable({ account: "Mail Acme", connector: "mail" })).text).toBe(
        'Field connector is not used by op disable_account of admin_connector. Fields of disable_account: org, account, confirm. Call admin_connector {"op": "help"} for details.',
      )
      expect(await statusOf(accountId(3))).toBe("active")
    })
  })

  describe("admin_connector accounts of former members (decided on 15/12/2026)", () => {
    it("should list the account of a former member with its shares, remove a share and delete it once confirmed, never a present member's", async () => {
      // Le compte d'une personne qui n'est plus membre d'acme : sa personne n'est dans aucune organisation.
      const [{ id }] = await seed.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
        values (${admin.orgs.acme.id}, 'mail', 'user', gen_random_uuid(), 'Mail Parti', 'simule') returning id`
      undo.push(() => seed.admin`delete from platform.accounts where id = ${id}`)
      await seed.admin`
        insert into platform.access_rules (org_id, account_id, subject_team_id, level) values (${admin.orgs.acme.id}, ${id}, ${admin.id(TEAMS.support.id)}, 'read')`
      const { connector } = await session()
      const acme = admin.orgs.acme.slug
      expect((await connector({ op: "departed_accounts" })).text).toBe(
        [
          `Personal accounts of former members of ${acme}: they serve no one. You may remove their shares or delete them, never use them; until deleted, each comes back to its owner if they rejoin.`,
          "- Mail Parti · mail · active · shared with team Support (read)",
        ].join("\n"),
      )
      expect((await connector({ op: "remove_account_rule", account: "Mail Parti", subject: "team:support" })).text).toBe(
        `team Support no longer has a rule on account Mail Parti (it was read). ${DEFAULTS}`,
      )
      expect((await connector({ op: "delete_account", account: "mail parti" })).text).toBe(
        [
          "About to delete account Mail Parti (mail) of a former member, with its key and its shares (not shared): it will not come back if its owner rejoins.",
          NOTHING("deleted"),
        ].join("\n"),
      )
      expect((await connector({ op: "delete_account", account: "Mail Parti", confirm: true })).text).toBe(
        "Account « Mail Parti » of a former member deleted, with its key and its shares.",
      )
      expect(await seed.admin`select id from platform.accounts where id = ${id}`).toHaveLength(0)
      expect((await connector({ op: "departed_accounts" })).text).toBe(`${acme} has no account of a former member.`)
      // Le compte personnel de Claire, membre présente, n'est pas un compte d'ancien membre.
      expect((await connector({ op: "delete_account", account: "Mail Direction", confirm: true })).text).toBe(
        `No account of a former member labelled Mail Direction in ${acme}. Accounts of former members: none.`,
      )
      expect(await statusOf(accountId(3))).toBe("active")
    })
  })

  describe("admin_connector add_account_rule on the personal hosted account of another person", () => {
    it("should set nothing, even for an administrator whom a rule lets manage it", async () => {
      registerConnectors([hostedConnector("personal")])
      await seed.admin`insert into platform.connectors (name, label) values ('personal', 'Hosted Crm') on conflict do nothing`
      const [{ id }] = await seed.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
        values (${admin.orgs.acme.id}, 'personal', 'user', ${admin.persons.claire.id}, 'Compte de Claire', 'reel') returning id`
      undo.push(() => seed.admin`delete from platform.accounts where id = ${id}`)
      await seed.admin`insert into platform.access_rules (org_id, account_id, subject_org, level) values (${admin.orgs.acme.id}, ${id}, true, 'manage')`
      const { connector } = await session()
      expect((await connector({ op: "add_account_rule", account: "Compte de Claire", subject: "team:conseil", level: "read" })).text).toBe(
        "Only the person of account « Compte de Claire » can share it: it is their own account at Hosted Crm.",
      )
      expect(await seed.admin`select 1 from platform.access_rules where account_id = ${id}`).toHaveLength(1)
    })
  })

  describe("admin_connector accounts that are never shared", () => {
    const NEVER = "never"
    /** Le compte de Claire pour un connecteur dont les comptes ne se partagent jamais, une règle ancienne posée dessus. */
    async function neverShared(): Promise<string> {
      registerConnectors([asNeverShared(hostedConnector(NEVER))])
      await seed.admin`insert into platform.connectors (name, label) values (${NEVER}, 'Hosted Crm') on conflict do nothing`
      const [{ id }] = await seed.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
        values (${admin.orgs.acme.id}, ${NEVER}, 'user', ${admin.persons.claire.id}, 'Compte de Claire', 'reel') returning id`
      undo.push(() => seed.admin`delete from platform.accounts where id = ${id}`)
      return id
    }

    it("should list them with their owner and state only, refuse a rule on one, and disable it in two steps, never listing its rules, saying it is not a ban", async () => {
      const NOT_A_BAN = "This is not a ban: its owner can connect it again. To prevent it, remove their seat (a connector with seats), block never for the organisation (deactivate) or remove the member. Their session stays open at never."
      const id = await neverShared()
      const { connector } = await session()
      const acme = admin.orgs.acme.slug
      const listed = await connector({ op: "unshared_accounts" })
      expect(listed.text).toBe(
        [
          `Accounts of other members of ${acme} that are never shared: only their owner uses them. You may disable them, never use, read or share them.`,
          "- Compte de Claire · never · personal, Claire Morel · active",
        ].join("\n"),
      )
      expect((await connector({ op: "accounts" })).text).not.toContain("Compte de Claire")
      expect((await connector({ op: "account_rules", account: "Compte de Claire" })).text).toMatch(/^No account labelled Compte de Claire/)
      expect((await connector({ op: "add_account_rule", account: "Compte de Claire", subject: "org", level: "read" })).text).toBe(
        "Account « Compte de Claire » cannot be shared: accounts of Hosted Crm are personal, and only their owner uses them. No access rule can be set on it; each person connects their own account.",
      )
      expect(await seed.admin`select 1 from platform.access_rules where account_id = ${id}`).toHaveLength(0)
      expect((await connector({ op: "disable_account", account: "compte de claire" })).text).toBe(
        [
          `About to disable account Compte de Claire (never, personal, Claire Morel): calls that resolve to it fail from now on. Its secret is kept: only its owner can enable it again from the dashboard's Connectors screen. ${NOT_A_BAN}`,
          NOTHING("disabled"),
        ].join("\n"),
      )
      expect((await connector({ op: "disable_account", account: "Compte de Claire", confirm: true })).text).toBe(`Account Compte de Claire disabled. ${NOT_A_BAN}`)
      expect(await seed.admin`select status from platform.accounts where id = ${id}`).toEqual([{ status: "disabled" }])
    })

    it("should say there is none when no connector declares it", async () => {
      const { connector } = await session()
      expect((await connector({ op: "unshared_accounts" })).text).toBe(`${admin.orgs.acme.slug} has no account of another member that is never shared.`)
    })
  })

  describe("admin_connector add_account_rule, a connector with a sharing notice", () => {
    it("should return the notice and set nothing, then share once the user approved it", async () => {
      const text = { fr: "{name} pourra tout lire.", en: "{name} will be able to read everything." }
      registerConnectors([hostedConnector("noticed")], { sharingNotices: { noticed: { person: text, group: text } } })
      await seed.admin`insert into platform.connectors (name, label) values ('noticed', 'Hosted Crm') on conflict do nothing`
      const [{ id }] = await seed.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
        values (${admin.orgs.acme.id}, 'noticed', 'user', ${admin.persons.claire.id}, 'Compte de Claire', 'reel') returning id`
      undo.push(() => seed.admin`delete from platform.accounts where id = ${id}`)
      const rules = () => seed.admin`select 1 from platform.access_rules where account_id = ${id}`
      // Une session du MCP d'administration : Claire entre dans l'équipe plateforme le temps du test.
      undo.push(() => seed.admin`delete from platform.platform_staff where user_id = ${admin.persons.claire.id}`)
      await admin.write({ platform_staff: [{ user_id: PERSONS.claire.id }] })
      const claire = await session("claire")
      const share = { op: "add_account_rule", account: "Compte de Claire", subject: "team:conseil", level: "read" }
      expect((await claire.connector(share)).text).toBe(["Team Conseil will be able to read everything.", NOTHING("shared")].join("\n"))
      expect(await rules()).toHaveLength(0)
      expect((await claire.connector({ ...share, confirm: true })).text).toBe("team Conseil now has read on account Compte de Claire.")
      expect(await rules()).toHaveLength(1)
      // La gestion à toute l'organisation : l'avertissement du compte hébergé, avant la confirmation comme une fois la règle posée.
      const role = (value: string) => seed.admin`update platform.members set role = ${value} where org_id = ${admin.orgs.acme.id} and user_id = ${admin.persons.claire.id}`
      undo.push(() => role("member"))
      await role("admin")
      const manage = { ...share, subject: "org", level: "manage" }
      const en = "Every member will be able to remove the shares of this account; only its owner will be able to share it."
      const warning = { fr: "Chaque membre pourra retirer les partages de ce compte ; seule la personne du compte pourra le partager.", en }
      const asked = await claire.connector(manage)
      expect(asked.text).toBe(["The whole organisation will be able to read everything.", en, NOTHING("shared")].join("\n"))
      expect(asked.structured?.warning).toEqual(warning)
      expect(await rules()).toHaveLength(1)
      const set = await claire.connector({ ...manage, confirm: true })
      expect(set.text).toBe(`organisation ${admin.orgs.acme.name} now has manage on account Compte de Claire. ${en}`)
      expect(set.structured?.warning).toEqual(warning)
      await seed.admin`delete from platform.access_rules where account_id = ${id} and subject_org`
      // Un texte à accepter : confirmer ne suffit plus, et l'adresse est celle de l'organisation.
      registerConnectors([hostedConnector("noticed")], { agreement: AGREEMENT })
      await seed.admin`update platform.accounts set linked_id = 'acc-notice', linked_at = now() where id = ${id}`
      const refused = (await claire.connector({ ...share, level: "sensitive", confirm: true })).text
      const [{ host }] = await seed.admin<{ host: string }[]>`select host from platform.org_domains where org_id = ${admin.orgs.acme.id} order by host limit 1`
      expect(refused).toContain("Sharing your Hosted Crm account, or opening it further, requires reading a text")
      expect(refused).toContain(`://${host}`)
      expect(refused).toContain("/connect/noticed?space=me")
      expect(await seed.admin`select level from platform.access_rules where account_id = ${id}`).toEqual([{ level: "read" }])
    })
  })

  describe("admin_connector homonyms (oto-core#103)", () => {
    it("should name the homonyms of two owners with their id, never pick one, and find an account by its id", async () => {
      // Le libellé est unique pour un même propriétaire : l'équipe Ventes nomme un compte comme celui de l'organisation.
      const [{ id }] = await seed.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, owner_team_id, label, mode)
        values (${admin.orgs.acme.id}, 'mail', 'team', ${admin.id(TEAMS.ventes.id)}, 'Mail Acme', 'simule') returning id`
      undo.push(() => seed.admin`delete from platform.accounts where id = ${id}`)
      const { connector, journal } = await session()
      const refused = (await connector({ op: "disable_account", account: "mail acme", confirm: true })).text
      expect(refused).toMatch(new RegExp(`^Several accounts are labelled mail acme in ${admin.orgs.acme.slug}: `))
      expect(refused).toContain(`Mail Acme (organisation, id ${admin.id(accountId(2))})`)
      expect(refused).toContain(`Mail Acme (team Ventes, id ${id})`)
      expect(refused).toMatch(/Ask which one is meant, then name it by its id\.$/)
      expect(await statusOf(accountId(2))).toBe("active")
      expect((await connector({ op: "account_rules", account: id })).text).toMatch(/Owner: team Ventes/)
      expect(codes(journal)).toEqual(["ambiguous_account", null])
    })
  })

  describe("admin_connector rules of an account (AC13)", () => {
    it("should list, set and remove the rules of an account with the renders of a node, and the defaults of H67", async () => {
      restoreVentesRules()
      const { connector } = await session()
      const { marc, ada } = admin.persons
      const rules = (args: Record<string, unknown>) => connector({ account: "Mail Ventes", ...args })
      expect((await rules({ op: "account_rules" })).text).toBe(
        ["- team Support: read", `- user Marc Petit <${marc.email}>: read`, `Owner: team Ventes (lead: Claire Morel). ${DEFAULTS}`].join("\n"),
      )
      expect((await rules({ op: "add_account_rule", subject: "team:conseil", level: "write" })).text).toBe("team Conseil now has write on account Mail Ventes.")
      expect((await rules({ op: "add_account_rule", subject: `user:${marc.email}`, level: "write" })).text).toBe(
        `user Marc Petit <${marc.email}> now has write on account Mail Ventes. It was read.`,
      )
      expect((await rules({ op: "remove_account_rule", subject: "team:support" })).text).toBe(
        `team Support no longer has a rule on account Mail Ventes (it was read). ${DEFAULTS}`,
      )
      expect((await rules({ op: "remove_account_rule", subject: `user:${ada.email}` })).text).toBe(`No rule for user Ada Martin <${ada.email}> on account Mail Ventes.`)
      expect(await ventesRules()).toEqual([
        [PERSONS.marc.id, "write"],
        [TEAMS.conseil.id, "write"],
      ])
    })

    it("should set, replace and remove the rule of the whole organisation on an account (org), as the Connectors screen does", async () => {
      restoreVentesRules()
      const { connector, journal } = await session()
      const rules = (args: Record<string, unknown>) => connector({ account: "Mail Ventes", ...args })
      const orgRules = async () =>
        (await seed.admin<{ level: string }[]>`select level from platform.access_rules where account_id = ${admin.id(accountId(1))} and subject_org`).map((rule) => rule.level)
      const organisation = `organisation ${admin.orgs.acme.name}`
      expect((await rules({ op: "add_account_rule", subject: "org", level: "read" })).text).toBe(`${organisation} now has read on account Mail Ventes.`)
      expect((await rules({ op: "add_account_rule", subject: "org", level: "write" })).text).toBe(`${organisation} now has write on account Mail Ventes. It was read.`)
      expect(await orgRules()).toEqual(["write"])
      expect((await rules({ op: "account_rules" })).text.split("\n")).toContain(`- ${organisation}: write`)
      expect((await rules({ op: "remove_account_rule", subject: "org" })).text).toBe(`${organisation} no longer has a rule on account Mail Ventes (it was write). ${DEFAULTS}`)
      expect((await rules({ op: "remove_account_rule", subject: "org" })).text).toBe(`No rule for ${organisation} on account Mail Ventes.`)
      expect((await rules({ op: "add_account_rule", subject: "inherit", level: "read" })).text).toBe("subject must be org, team:<slug> or user:<email>.")
      expect(await orgRules()).toEqual([])
      expect(codes(journal)).toEqual([null, null, null, null, "not_found", "invalid_arguments"])
    })

    it("should warn, in the answer that gives the management to the whole organisation and in no other, with the text of the Connectors screen", async () => {
      restoreVentesRules()
      const { connector } = await session()
      const set = (subject: string, level: string) => connector({ op: "add_account_rule", account: "Mail Ventes", subject, level })
      const organisation = `organisation ${admin.orgs.acme.name}`
      const warned = await set("org", "manage")
      expect(warned.text).toBe(`${organisation} now has manage on account Mail Ventes. Every member will be able to share this account with others and remove their shares.`)
      expect(warned.structured).toMatchObject({
        rules: [{ subject: organisation, level: "manage", previous: null }],
        warning: {
          fr: "Chaque membre pourra partager ce compte avec d'autres et retirer leurs partages.",
          en: "Every member will be able to share this account with others and remove their shares.",
        },
      })
      for (const other of [await set("org", "sensitive"), await set("team:conseil", "manage")]) {
        expect(other.isError).toBe(false)
        expect(other.text).not.toContain("Every member")
        expect(other.structured).not.toHaveProperty("warning")
      }
    })

    it("should read the rules of an account beyond one page of the database (supabase-patterns.md § Error Handling)", async () => {
      restoreVentesRules()
      // 1 001 règles de plus sur « Mail Ventes » : avec les deux du jeu, 1 003, au-delà d'une lecture (`max_rows`).
      const many = Array.from({ length: 1001 }, (_, index) => {
        const n = String(index).padStart(4, "0")
        return { ...accountRule(9, { subject_user_id: `d1000000-0000-4000-8000-00000000${n}` }, "read"), id: `f2000000-0000-4000-8000-00000000${n}` }
      })
      await admin.write({ access_rules: many })
      const { connector } = await session()
      const lines = (await connector({ op: "account_rules", account: "Mail Ventes" })).text.split("\n")
      expect(lines).toHaveLength(202)
      expect(lines.at(-2)).toBe("… and 803 more")
    })

    it("should refuse to list, set or remove the rules without the management of the account, and the manage level to a non-administrator, before any write", async () => {
      // La base simulée faisait de tout appelant du MCP admin un membre de l'équipe plateforme (`is_staff`) :
      // Marc et Claire y entrent le temps du test.
      const staff = [admin.persons.marc.id, admin.persons.claire.id]
      undo.push(() => seed.admin`delete from platform.platform_staff where user_id in ${seed.admin(staff)}`)
      await admin.write({ platform_staff: [{ user_id: PERSONS.marc.id }, { user_id: PERSONS.claire.id }] })
      // Marc lit « Mail Ventes » par une règle, sans le gérer : il ne pose ni ne retire une règle.
      const marc = await session("marc")
      const reserved = "Using account « Mail Ventes » is reserved to team Ventes (lead: Claire Morel). Ask them for access."
      // La liste des partages est réservée, comme leur journal, à qui gère le compte (oto-core#103).
      expect((await marc.connector({ op: "account_rules", account: "Mail Ventes" })).text).toBe(reserved)
      expect((await marc.connector({ op: "add_account_rule", account: "Mail Ventes", subject: "team:conseil", level: "read" })).text).toBe(reserved)
      expect((await marc.connector({ op: "remove_account_rule", account: "Mail Ventes", subject: "team:support" })).text).toBe(reserved)
      expect((await ventesRules()).map(([subject]) => subject)).toEqual([TEAMS.support.id, PERSONS.marc.id].sort())
      // Claire le gère (responsable de Ventes), sans administrer acme (fiche D4).
      const claire = await session("claire")
      expect((await claire.connector({ op: "add_account_rule", account: "Mail Ventes", subject: "team:conseil", level: "manage" })).text).toBe(
        "Only an administrator of Acme Test can grant the manage level.",
      )
      expect(requestedWrites([...marc.spy.requests, ...claire.spy.requests])).toEqual([])
      expect(codes([...marc.journal, ...claire.journal])).toEqual(["forbidden", "forbidden", "forbidden", "forbidden"])
    })

    it("should let the owner of a personal account share it to her own team and keep managing it (decided on 19/10)", async () => {
      const staff = [admin.persons.claire.id]
      undo.push(() => seed.admin`delete from platform.platform_staff where user_id in ${seed.admin(staff)}`)
      undo.push(() => seed.admin`delete from platform.access_rules where account_id = ${admin.id(accountId(3))}`)
      await admin.write({ platform_staff: [{ user_id: PERSONS.claire.id }] })
      // « Mail Direction » est le compte personnel de Claire, membre (et responsable) de Ventes.
      const claire = await session("claire")
      const rules = (args: Record<string, unknown>) => claire.connector({ account: "Mail Direction", ...args })
      expect((await rules({ op: "add_account_rule", subject: "team:ventes", level: "read" })).text).toBe("team Ventes now has read on account Mail Direction.")
      expect((await rules({ op: "add_account_rule", subject: "team:conseil", level: "read" })).text).toBe("team Conseil now has read on account Mail Direction.")
      expect((await rules({ op: "remove_account_rule", subject: "team:ventes" })).text).toBe(
        `team Ventes no longer has a rule on account Mail Direction (it was read). ${DEFAULTS}`,
      )
      expect(codes(claire.journal)).toEqual([null, null, null])
    })

    it("should refuse the owner a rule naming herself on her personal account, before any write (decided on 19/10)", async () => {
      const staff = [admin.persons.claire.id]
      undo.push(() => seed.admin`delete from platform.platform_staff where user_id in ${seed.admin(staff)}`)
      await admin.write({ platform_staff: [{ user_id: PERSONS.claire.id }] })
      const claire = await session("claire")
      const refused = await claire.connector({ op: "add_account_rule", account: "Mail Direction", subject: `user:${admin.persons.claire.email}`, level: "read" })
      expect(refused.text).toBe(
        "A rule naming the owner of the personal account « Mail Direction » would change nothing: its owner manages it whatever the rules. Share it with a team, another person or the whole organisation.",
      )
      expect(requestedWrites(claire.spy.requests)).toEqual([])
      expect(codes(claire.journal)).toEqual(["invalid_arguments"])
    })

    it("should serve the rules of an account the caller manages only, an invisible account answering as an unknown one (H68)", async () => {
      const deps = await admin.deps("sam")
      const spy = recordRequests(deps.db)
      const identity = await resolveAdminOrg(spy.db, deps.caller, admin.orgs.acme.slug)
      const before = spy.requests.length
      // Le compte personnel de Claire est de niveau 0 pour l'équipe plateforme : ni ses règles ni son libellé (H61).
      for (const id of [admin.id(accountId(3)), accountId(9)]) {
        await expect(listAccountRules(spy.db, identity, id), id).rejects.toMatchObject({ code: "not_found", message: `Unknown account ${id}.` })
      }
      expect(ruleListings(spy.requests.slice(before))).toEqual([])
    })
  })
})
