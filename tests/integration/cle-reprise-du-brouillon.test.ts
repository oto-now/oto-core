// @vitest-environment node
// Une clé de bloc reprise dans la même écriture du brouillon (`saveDraft`, `server/nodes/store.ts`), sur une vraie base :
// le bloc qui la porte encore la quitte (retiré, ou sa clé change) pendant qu'un autre la prend. L'index unique
// `uq_blocks_node_id_state_key` se vérifie à chaque instruction : l'écriture libère d'abord la clé, sinon l'insertion ou la
// mise à jour qui la reprend butait sur le bloc qui la porte encore. Cas : le retour de toute une page à une version dont
// un bloc avait la clé qu'un bloc créé depuis porte, et les écritures qui retirent un bloc et en ajoutent un à sa clé, ou
// qui échangent deux clés. Suite portable.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { restoreRevision } from "../../packages/plateforme/server/nodes/restore"
import { loadBlocks } from "../../packages/plateforme/server/nodes/store"
import { writeNode } from "../../packages/plateforme/server/nodes/write"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"

const TIMEOUT = 60_000

describe.skipIf(!sqlConfigured)(portable("a block key taken back in the same draft write"), { timeout: TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
  }, TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, TIMEOUT)

  const write = async (input: Record<string, unknown>) => writeNode(await ref.db("claire"), ref.identityOf("claire"), input, { kind: "human" })
  const keyed = (text: string, key?: string) => ({ type: "paragraph", text, data: {}, ...(key === undefined ? {} : { key }) })
  /** Les blocs publiés de `path` : identifiant, texte et clé, dans l'ordre du document. */
  const published = async (path: string) => {
    const [node] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    return (await loadBlocks(await ref.db("claire"), node.id, "published")).map(({ id, text, key }) => ({ id, text, key }))
  }

  it("should restore a whole page whose version had a key that a block created since now holds, the version taking the key back", async () => {
    const path = "ventes/cle_retour_page"
    await write({ path, title: "Clé reprise", summary: "Retour de page.", ops: [{ op: "insert_after", input: keyed("Étapes, version 1.", "etapes") }] })
    const [first] = await published(path)
    await write({ path, base_revision: 1, ops: [{ op: "delete_block", block: "etapes" }, { op: "insert_after", input: keyed("Autre chose.") }] })
    await write({ path, base_revision: 2, ops: [{ op: "insert_after", input: keyed("Étapes, version 3.", "etapes") }] })
    const holder = (await published(path)).find((block) => block.key === "etapes")
    expect(holder).toBeDefined()
    const restored = await restoreRevision(await ref.db("claire"), ref.identityOf("claire"), { path, revision: 1, base_revision: 3 })
    expect(restored.data).toEqual({ path, revision: 4, restored: 1 })
    // Le bloc de la version revient, sous un identifiant neuf, avec sa clé ; celui qui la portait, créé depuis, est parti.
    const after = await published(path)
    expect(after.map(({ text, key }) => ({ text, key }))).toEqual([{ text: "Étapes, version 1.", key: "etapes" }])
    expect(after.map(({ id }) => id).filter((id) => id === first.id || id === holder?.id)).toEqual([])
  })

  it("should write in one call a block deleted and another added under its key, and a key handed over from one block to another", async () => {
    const path = "ventes/cle_ecriture"
    await write({ path, title: "Clé reprise", summary: "Écriture.", ops: [{ op: "insert_after", input: keyed("B.", "b") }, { op: "insert_after", input: keyed("A.", "a") }] })
    expect((await published(path)).map(({ key }) => key)).toEqual(["a", "b"])
    // Le bloc retiré libère sa clé pour le bloc ajouté dans la même écriture.
    await write({ path, base_revision: 1, ops: [{ op: "delete_block", block: "a" }, { op: "insert_after", input: keyed("A neuf.", "a") }] })
    expect((await published(path)).map(({ text, key }) => ({ text, key }))).toEqual([
      { text: "A neuf.", key: "a" },
      { text: "B.", key: "b" },
    ])
    // Le premier bloc prend la clé du second, qui la quitte dans la même écriture : mis à jour avant lui, il la trouvait prise.
    await write({ path, base_revision: 2, ops: [{ op: "replace_block", block: "b", input: keyed("B sans clé.") }, { op: "replace_block", block: "a", input: keyed("A devenu b.", "b") }] })
    expect((await published(path)).map(({ text, key }) => ({ text, key }))).toEqual([
      { text: "A devenu b.", key: "b" },
      { text: "B sans clé.", key: null },
    ])
  })
})
