// @vitest-environment node
// Outils d'administration de l'hôte (`hostTools` de `handleAdminMcp`) : déclarés après les huit outils du paquet, refusés à
// la déclaration s'ils sont mal formés ou reprennent un nom, servis aux mêmes gardes (code de session, champs, refus
// nommés, panne sans message) et journalisés dans `admin_journal` avec l'organisation qu'ils résolvent. Le refus hors de
// l'équipe plateforme se prouve sur la porte HTTP (`tests/integration/mcp-admin-handler.test.ts`).
import * as z from "zod/v4"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { handleAdminMcp } from "../../packages/plateforme/mcp/admin/handler"
import { defineAdminHostTool, type AdminHostTool, type AdminHostToolContext } from "../../packages/plateforme/mcp/admin/host-tools"
import { ADMIN_TOOL_KEYS } from "../../packages/plateforme/mcp/admin/tools"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { ADMIN_ORIGIN, connectAdminMcp, ORGS, simulatedAdmin } from "../helpers/mcp-admin"
import { seedAdminFixture, type AdminFixtureSql } from "../helpers/mcp-admin-sql"
import type { Row } from "../helpers/simulated-db"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"

const NETWORK_TIMEOUT = 60_000
const SETUP_TIMEOUT = 180_000
const MISSING = "Missing or unknown admin ctx. Call admin_context first and pass its ctx code."

/** L'outil d'hôte des tests : fixe le prix sur devis d'une organisation, en écho de ce qu'il a reçu. */
function businessTool(run: AdminHostTool["run"] = async (args, context) => ({ org: (await context.resolveOrg(String(args.org))).slug, price: args.price })) {
  return defineAdminHostTool({
    name: "admin_business",
    title: "Business plan",
    description: "Sets the quoted Business price of an organisation. Pass org = the organisation slug.",
    inputSchema: z.object({
      op: z.enum(["get", "set"]).describe("get or set"),
      org: z.string().describe("Organisation slug"),
      price: z.number().int().positive().optional().describe("Monthly price in cents (set)"),
    }),
    run: vi.fn(run),
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("host tools declared to handleAdminMcp", () => {
  it("should refuse a malformed host tool, or one that takes the name of another, before reading the token", async () => {
    const tool = businessTool()
    const cases: [string, unknown][] = [
      ["package tool", [{ ...tool, name: "admin_org" }]],
      ["twice", [tool, tool]],
      ["no admin_ prefix", [{ ...tool, name: "business" }]],
      ["uppercase", [{ ...tool, name: "admin_Business" }]],
      ["ctx declared", [{ ...tool, inputSchema: z.object({ ctx: z.string() }) }]],
      ["no schema", [{ ...tool, inputSchema: {} }]],
      ["empty description", [{ ...tool, description: " " }]],
      ["no run", [{ ...tool, run: undefined }]],
    ]
    const verifyToken = vi.fn()
    const refusals: Record<string, string> = {}
    for (const [label, hostTools] of cases) {
      const request = new Request("http://localhost:3000/api/mcp-admin", { method: "POST" })
      // Les cas mal formés sont l'objet du test : le type de l'option les refuserait à la compilation.
      const failure = await handleAdminMcp(request, { verifyToken, defer: () => {}, hostTools: hostTools as AdminHostTool[] }).catch((error: unknown) => error)
      refusals[label] = failure instanceof Error ? failure.message : "served"
    }
    expect(refusals).toEqual({
      "package tool": `handleAdminMcp: hostTools[0] admin_org is a tool of the package (${ADMIN_TOOL_KEYS.join(", ")}). Pick another name.`,
      twice: "handleAdminMcp: hostTools[1] admin_business is declared twice.",
      "no admin_ prefix": 'handleAdminMcp: hostTools[0] invalid name "business": expected admin_<name> in lowercase ASCII letters, digits and _, 64 characters at most.',
      uppercase: 'handleAdminMcp: hostTools[0] invalid name "admin_Business": expected admin_<name> in lowercase ASCII letters, digits and _, 64 characters at most.',
      "ctx declared": "handleAdminMcp: hostTools[0] admin_business: inputSchema must not declare ctx; the package adds and checks it.",
      "no schema": "handleAdminMcp: hostTools[0] admin_business: inputSchema must be a Zod object (z.object).",
      "empty description": "handleAdminMcp: hostTools[0] admin_business: description must be 1 to 943 characters.",
      "no run": "handleAdminMcp: hostTools[0] admin_business: run must be a function.",
    })
    expect(verifyToken).not.toHaveBeenCalled()
  })

  it("should list a host tool after the eight tools of the package, with the ctx prerequisite and ctx required first", async () => {
    const { deps } = simulatedAdmin()
    const session = await connectAdminMcp({ ...deps, hostTools: [businessTool(), { ...businessTool(), name: "admin_quota", readOnly: true, openWorld: false }] })
    const { tools } = await session.client.listTools()
    expect(tools.map((tool) => tool.name)).toEqual([...ADMIN_TOOL_KEYS, "admin_business", "admin_quota"])
    const [business, quota] = tools.slice(-2)
    expect(business).toMatchObject({
      title: "Platform admin: Business plan",
      description: "Requires the ctx code from admin_context; call it first. Sets the quoted Business price of an organisation. Pass org = the organisation slug.",
      annotations: { readOnlyHint: false, openWorldHint: true },
      _meta: { securitySchemes: [{ type: "oauth2" }] },
    })
    expect(Object.keys(business.inputSchema.properties ?? {})).toEqual(["ctx", "op", "org", "price"])
    expect(business.inputSchema.required).toEqual(["ctx", "op", "org"])
    expect(quota.annotations).toEqual({ readOnlyHint: true, openWorldHint: false })
  })
})

describe.skipIf(!sqlConfigured)(portable("host tools served by the admin MCP on a real database"), { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let admin: AdminFixtureSql

  beforeAll(async () => {
    seed = seedWithAdmin()
    admin = await seedAdminFixture(seed)
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    try {
      await admin?.forgetJournal()
    } finally {
      await seed?.cleanup()
    }
  }, SETUP_TIMEOUT)

  it("should serve a host tool behind the ctx code, with the caller, the origin and the organisation it resolves, and journal each call", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const tool = businessTool()
    const failing = { ...businessTool(), name: "admin_failing", run: vi.fn(async () => Promise.reject(new Error("secret detail"))) }
    const refusing = { ...businessTool(), name: "admin_refusing", run: vi.fn(async () => Promise.reject(new PlatformError("conflict", "A quote is already pending."))) }
    const session = await connectAdminMcp({ ...(await admin.deps("sam")), hostTools: [tool, failing, refusing] })
    const { code, text: opened } = await session.openAdmin()
    expect(opened).toContain("\n- admin_cell: version, migrations, health\n- admin_business\n- admin_failing\n- admin_refusing\n")

    const acme = admin.orgs.acme.slug
    const withoutCtx = await session.call("admin_business", { op: "set", org: acme, price: 9900 })
    const extra = await session.call("admin_business", { ctx: code, op: "set", org: acme, currency: "eur" })
    const invalid = await session.call("admin_business", { ctx: code, op: "set", org: acme, price: -1 })
    const unknownOrg = await session.call("admin_business", { ctx: code, op: "get", org: admin.orgs.other.slug })
    const served = await session.call("admin_business", { ctx: code, op: "set", org: acme, price: 9900 })
    const failed = await session.call("admin_failing", { ctx: code, op: "get", org: acme })
    const refused = await session.call("admin_refusing", { ctx: code, op: "get", org: acme })

    expect([withoutCtx, extra, invalid, unknownOrg, failed, refused].map((result) => [result.isError, result.text])).toEqual([
      [true, MISSING],
      [true, "Field currency is not used by admin_business. Fields: op, org, price."],
      [true, "Invalid arguments for admin_business: price: Too small: expected number to be >0."],
      [true, expect.stringMatching(/^Unknown organisation \S+, or you have no platform access to it\./)],
      [true, "Internal error. Retry once; if it fails again, report it to the platform developers."],
      [true, "A quote is already pending."],
    ])
    expect(served.isError).toBe(false)
    expect(served.structured).toMatchObject({ org: acme, price: 9900 })
    expect(JSON.parse(served.text)).toEqual({ org: acme, price: 9900 })
    // `run` n'est appelé qu'une fois les gardes passées : ni sans code, ni sur un champ en trop ou invalide.
    expect(vi.mocked(tool.run).mock.calls.map(([args, context]) => [args, context])).toEqual([
      [{ op: "get", org: admin.orgs.other.slug }, expect.anything()],
      [{ op: "set", org: acme, price: 9900 }, expect.anything()],
    ])
    const context: AdminHostToolContext = vi.mocked(tool.run).mock.calls[1][1]
    expect({ caller: context.caller, origin: context.origin, session: context.session }).toEqual({
      caller: { userId: admin.persons.sam.id, email: admin.persons.sam.email },
      origin: ADMIN_ORIGIN,
      session: code,
    })
    // Le message d'une exception de l'hôte ne va ni au modèle ni au log.
    expect(error.mock.calls).toEqual([["[platform] mcp-admin: host tool admin_failing failed"]])

    await session.flush()
    const lines = await seed.admin<Row[]>`
      select tool, op, ctx, org_id, target, is_error, error from platform.admin_journal
       where user_id = ${admin.persons.sam.id} and tool <> 'admin_context' and method = 'tools/call' order by id`
    expect(admin.readable([...lines])).toEqual([
      { tool: "admin_business", op: "set", ctx: null, org_id: null, target: null, is_error: true, error: `ctx_missing: ${MISSING}` },
      { tool: "admin_business", op: "set", ctx: code, org_id: null, target: null, is_error: true, error: "invalid_arguments: Refused before its arguments were accepted." },
      { tool: "admin_business", op: "set", ctx: code, org_id: null, target: null, is_error: true, error: "invalid_arguments: Refused before its arguments were accepted." },
      { tool: "admin_business", op: "get", ctx: code, org_id: null, target: `org:${admin.orgs.other.slug}`, is_error: true, error: "not_found: Refused: nothing matches what it was given." },
      { tool: "admin_business", op: "set", ctx: code, org_id: ORGS.acme.id, target: `org:${acme}`, is_error: false, error: null },
      { tool: "admin_failing", op: "get", ctx: code, org_id: null, target: null, is_error: true, error: expect.stringMatching(/^internal: Internal error\. Retry once/) },
      { tool: "admin_refusing", op: "get", ctx: code, org_id: null, target: null, is_error: true, error: "conflict: A quote is already pending." },
    ])
  })
})
