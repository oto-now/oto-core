// @vitest-environment node
// La garde contre une seconde recréation d'un bloc supprimé (`alreadyInPage`, refus `already_in_page` du retour d'un
// bloc) : le bloc est déjà dans la page seulement si un bloc de même contenu est à la place où il reviendrait ; un bloc
// au texte vide, ou sans texte ni données, n'est jamais gardé. Blocs en mémoire.
import { describe, expect, it } from "vitest"
import type { DocBlock } from "../../packages/plateforme/server/nodes/document"
import { alreadyInPage } from "../../packages/plateforme/server/nodes/restore"
import { blockUuid } from "../helpers/reference-org"

const id = (rank: number) => blockUuid(rank)

function block(rank: number, type: string, text: string | null, data: Record<string, unknown> = {}): DocBlock {
  return { id: id(rank), type, text, data, key: null, position: rank * 1024, revision: 1, provenance: { origin: "human" } }
}

/** Le même contenu, recréé par un premier retour sous un identifiant neuf. */
const recreated = (source: DocBlock, rank: number): DocBlock => ({ ...source, id: id(rank) })

describe("alreadyInPage", () => {
  it("should find a deleted block in the page only where a restore would put it back, by its type, text and data, never an empty one", () => {
    const notes = block(1, "heading", "Notes", { level: 1 })
    const n1 = block(2, "paragraph", "n1")
    const vide = block(3, "paragraph", "")
    const notesBis = block(4, "heading", "Notes", { level: 1 })
    const videBis = block(5, "paragraph", "  ")
    const liste = block(6, "list", null, { items: ["un", "deux"] })
    const fin = block(7, "paragraph", "fin")
    const separateur = block(8, "divider", null)
    const version = [notes, n1, vide, notesBis, videBis, liste, fin, separateur]
    const verdicts = {
      // Un autre titre « Notes » plus haut ; le précédent du titre (le paragraphe vide) retiré, il reviendrait en fin de page.
      titreAilleurs: alreadyInPage([notes, n1, videBis, fin], version, notesBis.id ?? ""),
      titreEnFin: alreadyInPage([notes, n1, videBis, fin, recreated(notesBis, 20)], version, notesBis.id ?? ""),
      titreEnTete: alreadyInPage([recreated(notes, 21), n1, fin], version, notes.id ?? ""),
      titreAutreNiveau: alreadyInPage([{ ...recreated(notes, 21), data: { level: 2 } }, n1, fin], version, notes.id ?? ""),
      // Après « n1 », un autre paragraphe vide : un texte vide, ou de seuls espaces, n'est jamais gardé.
      videASaPlace: alreadyInPage([notes, n1, recreated(vide, 22), videBis, fin], version, vide.id ?? ""),
      listeASaPlace: alreadyInPage([notes, n1, videBis, recreated(liste, 23), fin], version, liste.id ?? ""),
      listeAutresDonnees: alreadyInPage([notes, n1, videBis, { ...recreated(liste, 23), data: { items: ["un"] } }, fin], version, liste.id ?? ""),
      listeAilleurs: alreadyInPage([recreated(liste, 23), notes, n1, videBis, fin], version, liste.id ?? ""),
      separateurASaPlace: alreadyInPage([notes, fin, recreated(separateur, 24)], version, separateur.id ?? ""),
      encoreLa: alreadyInPage(version, version, liste.id ?? ""),
    }
    expect(verdicts).toEqual({
      titreAilleurs: false,
      titreEnFin: true,
      titreEnTete: true,
      titreAutreNiveau: false,
      videASaPlace: false,
      listeASaPlace: true,
      listeAutresDonnees: false,
      listeAilleurs: false,
      separateurASaPlace: false,
      encoreLa: false,
    })
  })
})
