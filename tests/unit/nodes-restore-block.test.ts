// @vitest-environment node
// Le retour d'un seul bloc à une version (`blockRestored`, portée « Ce bloc » de l'historique) : le bloc reprend son
// contenu de la version, le reste ne change pas ; retiré depuis, il revient après le bloc qui le précédait dans la
// version, en tête s'il y était le premier, en fin de page si ce précédent n'existe plus ; il ne reprend sa clé que si
// aucun autre bloc ne la porte. Blocs en mémoire.
import { describe, expect, it } from "vitest"
import type { DocBlock } from "../../packages/plateforme/server/nodes/document"
import { blockRestored } from "../../packages/plateforme/server/nodes/restore"
import { blockUuid } from "../helpers/reference-org"

const id = (rank: number) => blockUuid(rank)

function paragraph(rank: number, text: string, position: number): DocBlock {
  return { id: id(rank), type: "paragraph", text, data: {}, key: null, position, revision: 1, provenance: { origin: "human" } }
}

/** Le texte de chaque bloc, dans l'ordre, et si son identifiant est gardé (`null` : un bloc neuf). */
const lu = (blocks: readonly DocBlock[]) => blocks.map((block) => [block.text, block.id])

describe("blockRestored", () => {
  it("should give back the block's content of the version and leave every other block as it is", () => {
    const version = [paragraph(1, "a1", 1024), paragraph(2, "b1", 2048)]
    const current = [paragraph(1, "a2", 1024), paragraph(2, "b2", 2048), paragraph(3, "c1", 3072)]
    const restored = blockRestored(current, version, id(1)) ?? []
    expect(lu(restored)).toEqual([
      ["a1", id(1)],
      ["b2", id(2)],
      ["c1", id(3)],
    ])
    expect(restored.map((block) => block.position)).toEqual([1024, 2048, 3072])
  })

  it("should put a block deleted since back after the one before it in the version, first if it was first, last when that one is gone too, and refuse a block the version has not", () => {
    const version = [paragraph(1, "a", 1024), paragraph(2, "b", 2048), paragraph(3, "c", 3072)]
    const verdicts = {
      apresSonPrecedent: lu(blockRestored([paragraph(1, "a", 1024), paragraph(3, "c", 3072), paragraph(4, "d", 4096)], version, id(2)) ?? []),
      enTete: lu(blockRestored([paragraph(2, "b", 2048), paragraph(3, "c", 3072)], version, id(1)) ?? []),
      enFin: lu(blockRestored([paragraph(1, "a", 1024), paragraph(4, "d", 4096)], version, id(3)) ?? []),
      absentDeLaVersion: blockRestored([paragraph(1, "a", 1024)], version, id(9)),
    }
    expect(verdicts).toEqual({
      apresSonPrecedent: [
        ["a", id(1)],
        ["b", null],
        ["c", id(3)],
        ["d", id(4)],
      ],
      enTete: [
        ["a", null],
        ["b", id(2)],
        ["c", id(3)],
      ],
      enFin: [
        ["a", id(1)],
        ["d", id(4)],
        ["c", null],
      ],
      absentDeLaVersion: null,
    })
    const recreated = blockRestored([paragraph(1, "a", 1024), paragraph(3, "c", 3072)], version, id(2)) ?? []
    expect(recreated.map((block) => block.position)).toEqual([1024, 2048, 3072])
  })

  it("should give the block back its key of the version only when no other block of the page holds it now", () => {
    const keyed = (block: DocBlock, key: string | null): DocBlock => ({ ...block, key })
    const version = [keyed(paragraph(1, "a", 1024), "tarif"), paragraph(2, "b", 2048)]
    /** La clé du bloc rendu, gardé (`id(1)`) ou recréé (`null`). */
    const keyOf = (blocks: DocBlock[] | null) => blocks?.find((block) => block.text === "a")?.key
    const verdicts = {
      garde: keyOf(blockRestored([paragraph(1, "a2", 1024), paragraph(2, "b", 2048)], version, id(1))),
      gardePrise: keyOf(blockRestored([paragraph(1, "a2", 1024), keyed(paragraph(2, "b", 2048), "tarif")], version, id(1))),
      gardePriseSaCleLibre: keyOf(blockRestored([keyed(paragraph(1, "a2", 1024), "prix"), keyed(paragraph(2, "b", 2048), "tarif")], version, id(1))),
      versionSansCle: keyOf(blockRestored([keyed(paragraph(1, "a2", 1024), "prix")], [paragraph(1, "a", 1024)], id(1))),
      recree: keyOf(blockRestored([paragraph(2, "b", 2048)], version, id(1))),
      recreePrise: keyOf(blockRestored([keyed(paragraph(2, "b", 2048), "tarif")], version, id(1))),
    }
    expect(verdicts).toEqual({ garde: "tarif", gardePrise: null, gardePriseSaCleLibre: "prix", versionSansCle: null, recree: "tarif", recreePrise: null })
  })
})
