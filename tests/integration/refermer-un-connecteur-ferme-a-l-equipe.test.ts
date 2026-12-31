// @vitest-environment node
// Refermer, dans une organisation cliente, un connecteur dont les comptes sont fermés à l'équipe plateforme
// (`application-oauth-d-une-organisation.md` § L'ouverture) : l'équipe le referme, avec le nombre de comptes, sans en
// retirer une autorisation, ni par l'outil, ni par le service, ni par la base ; une fois refermé, chaque personne déconnecte
// encore son compte, l'administrateur retire celui d'un membre parti, puis l'application. Dans une organisation de l'équipe,
// rien ne lui est fermé. Fournisseur simulé, aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { removeOrgOauthApplication } from "@otomata_tech/oto_platform/server"
import type { AdminDeps } from "../../packages/plateforme/mcp/admin/ops"
import { OPENING_OPS } from "../../packages/plateforme/mcp/admin/tools/openings"
import { listOwnAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { revokeClosed } from "../../packages/plateforme/server/connectors/closed-grants"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { applicationsSetup, clientOf, PROVIDER, VERSION, type ApplicationsSetup, type Organisation, type Person } from "../helpers/application-d-une-organisation"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "closing a connector whose accounts are closed to the platform team"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
/** Un connecteur de `platform.staff_closed_connectors`. */
const FILES = "google_drive_files"

type Refusal = { code?: string; details?: Record<string, unknown> }
const refusal = (run: Promise<unknown>) => run.then((): Refusal => ({}), (error: Refusal) => error)
const CLOSED = { code: "forbidden", details: { reason: "closed_to_platform_team" } }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let my: ApplicationsSetup
  let here: Organisation

  beforeAll(async () => {
    my = await applicationsSetup({ reserved: [FILES] })
    here = await my.organisation()
  }, 180_000)
  afterAll(() => my?.close(), 180_000)
  beforeEach(async () => {
    my.fresh()
    await my.openTo(here.staff, FILES, "org")
    await my.setApplication(here.ada, clientOf("100"))
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await my.clear()
  })

  const close = (staff: Person, input: object) => {
    const deps = { db: staff.db, caller: { userId: my.staffUser.id, email: my.staffUser.email }, origin: "https://admin.example.invalid" } satisfies AdminDeps
    return OPENING_OPS.close_connector.run({ deps, identity: staff.identity, input: { org: here.org.org.slug, connector: FILES, ...input }, ctx: "" })
  }
  const opened = () => my.admin`select 1 from platform.connector_openings where org_id = ${here.org.org.id} and connector = ${FILES}`

  it("should refuse to withdraw their authorizations through the tool, the service and the base, and still close it, with a number only", async () => {
    const account = await my.connect(here.lea, FILES)
    for (const confirm of [false, true]) expect(await refusal(close(here.staff, { revoke: true, confirm }))).toMatchObject(CLOSED)
    expect(await opened()).toHaveLength(1)

    const asked = await close(here.staff, {})
    expect(asked.text).toContain("1 connected account (1 live authorization at the provider)")
    expect(asked.text).not.toContain("add revoke")
    for (const one of [account.id, account.label, here.lea.email, account.provider_grant ?? "?"]) expect(asked.text + JSON.stringify(asked.data)).not.toContain(one)
    await close(here.staff, { confirm: true })
    expect(await opened()).toHaveLength(0)

    expect(await refusal(close(here.staff, { revoke: true, confirm: true }))).toMatchObject(CLOSED)
    expect(await refusal(revokeClosed(here.staff.db, here.staff.identity, FILES))).toMatchObject(CLOSED)
    const { db } = here.staff
    const org = here.org.org.id
    expect(await refusal(db.tx((sql) => sql`select * from platform.opened_accounts(${org}, ${FILES}, true)`, "server"))).toMatchObject({ code: "42501" })
    expect(await refusal(db.tx((sql) => sql`select platform.empty_closed_account(${org}, ${account.id}, 'x')`, "server"))).toMatchObject({ code: "42501" })
    expect(await db.tx((sql) => sql`select secret, token from platform.opened_accounts(${org}, ${FILES}, false)`, "server")).toEqual([{ secret: null, token: null }])
    expect([my.revocations(), await my.accountsOf(here.lea, FILES)]).toEqual([0, [account]])
  })

  it("should let each person disconnect their account and an administrator withdraw what is theirs to withdraw, once it is closed", async () => {
    const [lea, ada, claire] = [await my.connect(here.lea, FILES), await my.connect(here.ada, FILES), await my.connect(here.claire, FILES)]
    const [left] = await my.admin`delete from platform.members where org_id = ${here.org.org.id} and user_id = ${here.claire.identity.user.id} returning *`
    try {
      await close(here.staff, { confirm: true })
      // La personne trouve encore son compte à l'écran, et le déconnecte.
      expect((await listOwnAccounts(here.lea.db, here.lea.identity)).map((account) => account.id)).toContain(lea.id)
      expect([await my.disconnect(here.lea, lea.id), my.revocations()]).toEqual([200, 1])
      const withdrawn = await my.gate(here.ada, "POST", `admin/accounts/${ada.id}/provider-revocation`, {})
      expect([withdrawn.status, ((await withdrawn.json()) as { data: { confirmed: boolean } }).data.confirmed, my.revocations()]).toEqual([200, true, 2])
      // Le compte d'un membre parti : à l'administrateur du client, pas à l'équipe plateforme.
      expect((await my.gate(here.staff, "DELETE", `admin/accounts/${claire.id}`)).status).toBe(403)
      expect([(await my.gate(here.ada, "DELETE", `admin/accounts/${claire.id}`)).status, my.revocations()]).toEqual([200, 3])
      expect([here.lea, here.ada, here.claire].map((person) => my.provider().alive(person.email))).toEqual([[], [], []])
      // Plus rien n'en dépend : l'application se retire.
      await removeOrgOauthApplication(here.ada.db, here.ada.identity, { provider: PROVIDER })
    } finally {
      await my.admin`insert into platform.members ${my.admin(left)}`
    }
  })

  it("should let the platform team withdraw them in an organisation of its own", async () => {
    await my.connect(here.lea, FILES)
    await my.admin`insert into platform.platform_orgs (org_id) values (${here.org.org.id})`
    try {
      const own = { ...here.staff, identity: await resolveIdentity(here.staff.db, here.org.host, { userId: my.staffUser.id, email: my.staffUser.email }) }
      expect((await close(own, { revoke: true, confirm: true })).data).toMatchObject({ authorizations: { revoked: 1, kept: 0, left: 0 } })
    } finally {
      await my.admin`delete from platform.platform_orgs where org_id = ${here.org.org.id}`
    }
  })
})
