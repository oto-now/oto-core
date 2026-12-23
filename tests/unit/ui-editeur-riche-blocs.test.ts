import { EditorState } from "@tiptap/pm/state"
import { describe, expect, it } from "vitest"
import { blocDuNoeud, documentDesBlocs, operationsDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/document"
import { avecSaSection, changerDeForme, deplacer, deplacerDUnRang, dupliquer, markdownDes, supprimer } from "../../packages/plateforme/ui/noeud/editeur-riche/gestes-des-blocs"
import { schemaDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/schema"

// Les gestes sur des blocs entiers de l'éditeur riche (étape 5), sans vue : la section d'un titre, déplacer (un groupe
// épars se regroupe), dupliquer, supprimer, changer de forme, et ce que chacun envoie ; la copie d'un groupe en markdown.

const schema = schemaDuDocument()
const idDe = (rang: number) => `00000000-0000-4000-8000-${String(rang).padStart(12, "0")}`
const SERVIS = [
  { type: "heading", text: "Un", data: { level: 1 } },
  { type: "paragraph", text: "a", data: {} },
  { type: "heading", text: "Deux", data: { level: 2 } },
  { type: "paragraph", text: "b", data: {} },
  { type: "heading", text: "Trois", data: { level: 1 } },
  { type: "paragraph", text: "c", data: {} },
].map((bloc, rang) => ({ ...bloc, id: idDe(rang), ref: idDe(rang).slice(-8), revision: 1, key: null }))
const etat = EditorState.create({ doc: documentDesBlocs(SERVIS, schema) })
const textes = (doc: EditorState["doc"]) => Array.from({ length: doc.childCount }, (_, rang) => doc.child(rang).textContent)

describe("gestes-des-blocs", () => {
  it("should take a heading with its section, down to the next heading of the same or a higher level", () => {
    expect([avecSaSection(etat.doc, 0), avecSaSection(etat.doc, 2), avecSaSection(etat.doc, 1)]).toEqual([[0, 1, 2, 3], [2, 3], [1]])
  })

  it("should move a block, a section and a scattered group in one transaction that sends moves only", () => {
    const monte = deplacerDUnRang(etat, 4, -1)
    const groupe = deplacer(etat, [1, 5], 0)
    expect({
      section: textes(monte?.doc ?? etat.doc),
      groupe: textes(groupe?.doc ?? etat.doc),
      envoi: operationsDuDocument(groupe?.doc ?? etat.doc, SERVIS).operations.map((operation) => operation.op),
      immobile: deplacer(etat, [1], 1),
    }).toEqual({ section: ["Un", "a", "Deux", "Trois", "c", "b"], groupe: ["a", "c", "Un", "Deux", "b", "Trois"], envoi: ["move_block", "move_block"], immobile: null })
  })

  it("should duplicate without identity, delete a group, keep a Texte in an emptied page, and change a form keeping the id", () => {
    const copie = dupliquer(etat, 1).doc
    const vide = supprimer(etat, [0, 1, 2, 3, 4, 5]).doc
    const forme = changerDeForme(etat, 1, "citation").doc
    expect({
      copie: [textes(copie).slice(0, 3), copie.child(2).attrs.id],
      vide: [vide.childCount, vide.child(0).type.name],
      forme: blocDuNoeud(forme.child(1)),
    }).toEqual({ copie: [["Un", "a", "a"], null], vide: [1, "paragraph"], forme: { id: idDe(1), ref: idDe(1).slice(-8), revision: 1, key: null, type: "callout", text: "a", data: {} } })
  })

  it("should copy a group in the markdown that read serves", () => {
    expect(markdownDes(etat.doc, [3, 0])).toBe("## Un\n\nb")
  })
})
