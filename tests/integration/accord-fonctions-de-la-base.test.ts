// @vitest-environment node
// Les fonctions de la base qui lisent et rangent un accord (`connecteurs-et-comptes.md` § Journal des accords), appelées sous
// le rôle du serveur sans les services qui les gardent d'ordinaire : chacune ne sert que la personne connectée, dans une
// organisation dont elle est membre, et ne range rien sur le compte personnel d'une autre. Sur une vraie base, sans réseau.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { AGREEMENT, agreementOf, describedConnector, TERMS } from "../factories/described-connector"
import { forgetAgreements, giveAgreement } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261230233100"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "the functions of the database behind an agreement"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  const idOf = (caller: Caller) => door.o.people[caller].id
  /** Un compte branché de cette personne, ou de l'organisation. */
  const account = async (owner: Caller | "org") =>
    (
      await door.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, secret_ciphertext)
        values (${door.o.org.id}, ${CONNECTOR}, ${owner === "org" ? "org" : "user"}, ${owner === "org" ? null : idOf(owner)}, ${`Compte ${hex(3)}`}, 'reel', 'x') returning id`
    )[0].id
  const carried = async (id: string) => (await door.admin<{ terms_agreements: string[] }[]>`select terms_agreements from platform.accounts where id = ${id}`)[0].terms_agreements
  const own = (caller: Caller) => {
    const { hostVersion, wording, template } = agreementOf(CONNECTOR)
    return door.people[caller].db.tx(async (sql) => (await sql<{ id: string }[]>`select id from platform.own_terms_agreement(${door.o.org.id}::uuid, ${CONNECTOR}, ${hostVersion}, ${wording}, ${template && sql.json(template)}::jsonb)`).map((row) => row.id), "server")
  }
  const attach = (caller: Caller, id: string, agreement: string) =>
    door.people[caller].db.tx(async (sql) => (await sql<{ done: boolean }[]>`select platform.attach_terms_agreement(${id}::uuid, ${agreement}::uuid, true, false) as done`)[0].done, "server")

  beforeAll(async () => {
    registerConnectors([{ ...describedConnector(CONNECTOR), terms: TERMS }], { agreement: AGREEMENT })
    door = await connectorDoor(CONNECTOR, "Crm")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await forgetAgreements(door.admin, CONNECTOR)
  })

  it("should find the agreement of the person connected alone, and nothing once they have left the organisation", async () => {
    const agreement = await giveAgreement(door.admin, await account("paul"))
    expect([await own("paul"), await own("lea"), await own("ada")]).toEqual([[agreement], [], []])
    const [member] = await door.admin`delete from platform.members where org_id = ${door.o.org.id} and user_id = ${idOf("paul")} returning org_id, user_id, role, email`
    try {
      expect(await own("paul")).toEqual([])
    } finally {
      await door.admin`insert into platform.members ${door.admin(member)}`
    }
  })

  it("should count an account as connected with a key, a token or an id alone, and never once disabled", async () => {
    const connected = async (status: string, linked: string | null, secret: string | null, token: string | null) =>
      (await door.admin<{ is: boolean }[]>`select platform.account_is_connected(${status}, ${linked}, ${secret}, ${token}) as is`)[0].is
    const only: [string | null, string | null, string | null][] = [["x", null, null], [null, "x", null], [null, null, "x"]]
    for (const one of only) expect([await connected("active", ...one), await connected("error", ...one), await connected("disabled", ...one)]).toEqual([true, true, false])
    expect(await connected("active", null, null, null)).toBe(false)
  })

  it("should attach nothing but the agreement of the person connected", async () => {
    const agreement = await giveAgreement(door.admin, await account("paul"))
    const shared = await account("org")
    expect([await attach("ada", shared, agreement), await carried(shared)]).toEqual([false, []])
    expect([await attach("paul", shared, agreement), await carried(shared)]).toEqual([true, [agreement]])
  })

  it("should attach nothing to the personal account of another person", async () => {
    const [paul, lea] = [await account("paul"), await account("lea")]
    const [ofPaul, ofLea] = [await giveAgreement(door.admin, paul), await giveAgreement(door.admin, lea)]
    expect([await attach("paul", lea, ofPaul), await carried(lea)]).toEqual([false, [ofLea]])
  })
})
