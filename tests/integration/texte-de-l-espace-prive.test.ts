// @vitest-environment node
// Les résumés d'un espace privé (`20261231133000`) : les textes générés changent, ceux que quelqu'un a réécrits restent,
// et aucune date ne bouge. Les `update` joués sont ceux du fichier de la version.
import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const VERSION = "20261231133000"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "generated summaries of a private space"
const NAME = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

const SPACE = { old: "Votre espace privé, visible de vous seul.", now: "Votre espace privé. Les autres membres ne le voient pas, sauf ce que vous partagez." }
const CONTEXT = { old: "Ce que votre assistant lit à chaque conversation ; vous seul le recevez.", now: "Ce que votre assistant lit à chaque conversation." }

function dataUpdates(): string {
  const text = fs.readFileSync(path.resolve(__dirname, `../../packages/plateforme/migrations/${VERSION}_v7_0_0.sql`), "utf8")
  const start = text.indexOf("ALTER TABLE platform.nodes DISABLE TRIGGER")
  return text.slice(start, text.indexOf("-- ROLLBACK", start))
}

describe.skipIf(!sqlConfigured || pending)(NAME, { timeout: 60_000 }, () => {
  let seed: SeededData
  let orgId: string

  beforeAll(async () => {
    seed = seedWithAdmin()
    orgId = (await seed.createOrg()).id
    const [root] = await seed.admin<{ id: string }[]>`
      insert into platform.nodes (org_id, parent_id, path, title, summary, owner_kind)
      values (${orgId}, null, 'guide', 'Guide', 'Racine.', 'org') returning id`
    await seed.admin`insert into platform.nodes (org_id, parent_id, path, title, summary)
                     values (${orgId}, ${root.id}, 'private', 'Espaces personnels', 'Un espace par personne.')`
    for (const handle of ["ada", "bob"]) {
      const person = seed.person()
      await seed.admin`insert into platform.members (org_id, user_id, role, email, profile)
                       values (${orgId}, ${person.id}, 'member', ${person.email}, ${seed.admin.json({ handle })})`
    }
  }, 180_000)
  afterAll(async () => {
    await seed?.cleanup()
  }, 180_000)

  const nodes = () =>
    seed.admin<{ path: string; summary: string; updated_at: string }[]>`
      select path, summary, updated_at::text from platform.nodes where org_id = ${orgId} and path like 'private/%' order by path`

  it("should write the new summaries for a new member", async () => {
    expect((await nodes()).map(({ path, summary }) => [path, summary])).toEqual([
      ["private/ada", SPACE.now],
      ["private/ada/contexte", CONTEXT.now],
      ["private/bob", SPACE.now],
      ["private/bob/contexte", CONTEXT.now],
    ])
  })

  it("should rewrite the generated summaries and their drafts, and leave what someone wrote and every date", async () => {
    await seed.admin`update platform.nodes set summary = ${SPACE.old} where org_id = ${orgId} and path = 'private/ada'`
    await seed.admin`update platform.nodes set summary = ${CONTEXT.old} where org_id = ${orgId} and path in ('private/ada/contexte', 'private/bob/contexte')`
    await seed.admin`update platform.nodes set summary = 'Mes notes.' where org_id = ${orgId} and path = 'private/bob'`
    await seed.admin`
      insert into platform.node_drafts (node_id, base_revision, title, summary)
      select id, revision, title, case path when 'private/ada/contexte' then summary else 'Écrit par Bob.' end
        from platform.nodes where org_id = ${orgId} and path in ('private/ada/contexte', 'private/bob/contexte')`
    const drafts = () =>
      seed.admin<{ path: string; summary: string; updated_at: string }[]>`
        select n.path, d.summary, d.updated_at::text from platform.node_drafts d join platform.nodes n on n.id = d.node_id where n.org_id = ${orgId} order by n.path`
    const [before, draftsBefore] = [await nodes(), await drafts()]

    await seed.admin.begin((tx) => tx.unsafe(dataUpdates()))

    const [after, draftsAfter] = [await nodes(), await drafts()]
    expect(after.map(({ summary }) => summary)).toEqual([SPACE.now, CONTEXT.now, "Mes notes.", CONTEXT.now])
    expect(draftsAfter.map(({ summary }) => summary)).toEqual([CONTEXT.now, "Écrit par Bob."])
    expect(after.map((n) => n.updated_at)).toEqual(before.map((n) => n.updated_at))
    expect(draftsAfter.map((d) => d.updated_at)).toEqual(draftsBefore.map((d) => d.updated_at))
  })
})
