import { EditorState, TextSelection } from "@tiptap/pm/state"
import { describe, expect, it } from "vitest"
import { blocsDuTexteColle } from "../../packages/plateforme/ui/noeud/editeur-riche/collage"
import { blocDuNoeud, documentDesBlocs } from "../../packages/plateforme/ui/noeud/editeur-riche/document"
import { adresseDuMot } from "../../packages/plateforme/ui/noeud/editeur-riche/liens"
import { choisir, choixDeLaBarre, citer, saisieAuCurseur } from "../../packages/plateforme/ui/noeud/editeur-riche/saisies"
import { schemaDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/schema"

// Ce que la frappe et le collage donnent dans l'éditeur riche (étape 3), sans vue : un texte collé lu en blocs de markdown
// d'oto ; « / », « @ » et `[[` lus au curseur ; le choix d'un bloc, qui garde l'identité du Texte, et la citation.

const schema = schemaDuDocument()

describe("blocsDuTexteColle", () => {
  it("should read pasted text as oto blocks, separated by blank lines", () => {
    const texte = "# Grand\n### Petit\n\nUn **gras**\net la suite\n\n- un\n  - sous\n- deux\n\n1. premier\n\n- [ ] à faire\n- [x] fait\n\n> Citée\n\n```sql\nselect 1\n\n```"
    expect(blocsDuTexteColle(texte)).toEqual([
      { type: "paragraph", text: "# Grand\n### Petit", data: {}, key: null },
      { type: "paragraph", text: "Un **gras**\net la suite", data: {}, key: null },
      { type: "list", text: null, data: { items: [{ text: "un", children: { items: ["sous"] } }, "deux"] }, key: null },
      { type: "list", text: null, data: { items: ["premier"], ordered: true }, key: null },
      { type: "checklist", text: null, data: { items: [{ text: "à faire", checked: false }, { text: "fait", checked: true }] }, key: null },
      { type: "callout", text: "Citée", data: {}, key: null },
      { type: "code", text: "select 1\n", data: { language: "sql" }, key: null },
    ])
    expect(blocsDuTexteColle("## Seul")).toEqual([{ type: "heading", text: "Seul", data: { level: 2 }, key: null }])
  })
})

describe("the typed lists of the rich editor", () => {
  const SERVI = { id: "00000000-0000-4000-8000-000000000001", ref: "00000001", revision: 3, key: "cle" }
  /** Un document d'un Texte servi au texte donné, le curseur à sa fin. */
  const etatDe = (texte: string) => {
    const doc = documentDesBlocs([{ ...SERVI, type: "paragraph", text: texte, data: {} }], schema)
    const etat = EditorState.create({ doc })
    return etat.apply(etat.tr.setSelection(TextSelection.atEnd(doc)))
  }

  it("should open « / » only in a Texte that holds nothing else, and « @ » or [[ after a blank", () => {
    expect([etatDe("/moy"), etatDe("a /moy"), etatDe("Voir @cong"), etatDe("Voir[[rh/c"), etatDe("mail@x")].map(saisieAuCurseur)).toEqual([
      { genre: "bloc", de: 1, a: 5, requete: "moy" },
      null,
      { genre: "citation", de: 6, a: 11, requete: "cong" },
      { genre: "citation", de: 5, a: 11, requete: "rh/c" },
      null,
    ])
    expect(choixDeLaBarre("titre")).toEqual(["grandTitre", "moyenTitre", "petitTitre"])
  })

  it("should give the Texte of « / » the chosen form, identity kept, and replace « @… » by the page link", () => {
    const etat = etatDe("/moy")
    const titre = etat.apply(choisir(etat, saisieAuCurseur(etat)!, "moyenTitre"))
    const cite = etatDe("Voir @cong")
    const lien = cite.apply(citer(cite, saisieAuCurseur(cite)!, { path: "rh/conges", title: "Congés et absences" }))
    expect({ titre: blocDuNoeud(titre.doc.child(0)), lien: blocDuNoeud(lien.doc.child(0)).text }).toEqual({
      titre: { ...SERVI, type: "heading", text: "", data: { level: 2 } },
      lien: "Voir [[rh/conges|Congés et absences]]",
    })
  })
})

describe("adresseDuMot", () => {
  it("should link a web address or a known domain, never a file name nor a non-web scheme", () => {
    expect(["https://exemple.test/a.", "google.fr,", "www.exemple.com/x?y=1", "rapport.pdf", "v1.2", "javascript:alert(1)", "mail@x.fr"].map(adresseDuMot)).toEqual([
      { href: "https://exemple.test/a", forme: "nu", longueur: 22 },
      { href: "https://google.fr", forme: "markdown", longueur: 9 },
      { href: "https://www.exemple.com/x?y=1", forme: "markdown", longueur: 21 },
      null,
      null,
      null,
      null,
    ])
  })
})
