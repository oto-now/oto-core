// @vitest-environment node
// Une ligne `files` jointe à un nœud s'insère en base avec l'écriture sur ce nœud (`files_insert_member`) : une personne
// qui le lit seulement est refusée, une personne qui l'écrit passe, un fichier en transit reste à son auteur.
import { afterAll, beforeAll, expect, it, describe } from "vitest"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const TIMEOUT = 180_000
const SUITE = "a file row asks for the write level of its node"

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let nodeId: string
  const db = {} as Record<"ada" | "claire", PlatformDb>

  /** Le code du refus de l'insertion par cette personne, `null` si la ligne passe. */
  const inserting = (who: "ada" | "claire", node: string | null) =>
    db[who]
      .tx((sql) => sql`
        insert into platform.files (org_id, node_id, name, mime, size, status, created_by, expires_at)
        values (${o.org.id}, ${node}, 'note.txt', 'text/plain', 5, 'pending', ${o.people[who].id}, ${node === null ? sql`now() + interval '24 hours'` : null})`)
      .then(() => null, (error: { code?: string }) => error.code)

  const organisation = async (level: "read" | "write") => {
    await fx.admin`delete from platform.access_rules where node_id = ${nodeId}`
    await fx.admin`insert into platform.access_rules (org_id, node_id, subject_org, level) values (${o.org.id}, ${nodeId}, true, ${level})`
  }

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    for (const who of ["ada", "claire"] as const) db[who] = fx.as(o.people[who])
    const path = `pieces_${hex(3)}`
    const identity = await resolveIdentity(db.ada, o.host, { userId: o.people.ada.id, email: o.people.ada.email })
    await writeNodeLazily(db.ada, identity, { path, kind: "page", title: "Pièces", summary: "Une page.", space: "everyone" }, { kind: "agent", ctx: null })
    const [node] = await fx.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${o.org.id} and path = ${path}`
    nodeId = node.id
  }, TIMEOUT)

  afterAll(async () => {
    await fx?.cleanup()
  }, TIMEOUT)

  it("should refuse a reader and admit a writer", async () => {
    await organisation("read")
    expect({ claire: await inserting("claire", nodeId), ada: await inserting("ada", nodeId) }).toEqual({ claire: "42501", ada: null })
    await organisation("write")
    expect(await inserting("claire", nodeId)).toBeNull()
  })

  it("should leave a transit file to its author, whatever the level", async () => {
    await organisation("read")
    expect(await inserting("claire", null)).toBeNull()
  })
})
