import type { Mark, Node as Noeud } from "@tiptap/pm/model"
import { describe, expect, it } from "vitest"
import { lienSeRelit } from "../../packages/plateforme/ui/noeud/editeur-riche/ecriture"
import { schemaDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/schema"

// Le refus d'un lien qui ne se relirait pas tel quel à sa place (HN-E11S06-9), dans la bulle d'un lien de l'éditeur
// riche : le bloc écrit puis relu garde-t-il ce lien, à sa place, avec son texte et sa cible ? Sinon l'écriture sûre le
// changerait (texte perdu, ou lien rendu en texte), et la bulle refuse au lieu d'écrire.

const schema = schemaDuDocument()
const t = (texte: string, ...marques: Mark[]) => schema.text(texte, marques)
const lien = (href: string, forme = "markdown") => schema.marks.lien.create({ href, forme })
const page = (chemin: string, libelle = "") => schema.nodes.lienDePage.create({ chemin, reference: null, libelle })
const document = (...contenu: Noeud[]) => schema.nodes.doc.create(null, schema.nodes.paragraph.create(null, contenu))

/** Le lien de `de` à `a` dans le texte du paragraphe (places du texte, un atome comptant pour un). */
const seRelit = (doc: Noeud, de: number, a: number) => lienSeRelit(doc, de + 1, a + 1)

describe("lienSeRelit", () => {
  it("should accept a link that reads back as it shows, at its place", () => {
    expect({
      web: seRelit(document(t("voir "), t("le site", lien("https://x.fr")), t(" puis")), 5, 12),
      nue: seRelit(document(t("https://x.fr", lien("https://x.fr", "nu")), t("abc")), 0, 12),
      page: seRelit(document(t("voir "), page("rh/conges", "les congés")), 5, 6),
      pageSansLibelle: seRelit(document(page("rh/conges")), 0, 1),
    }).toEqual({ web: true, nue: true, page: true, pageSansLibelle: true })
  })

  it("should refuse a link whose text a later backtick would turn into code", () => {
    expect({
      web: seRelit(document(t("a`b", lien("https://x.fr")), t(" et `c`")), 0, 3),
      page: seRelit(document(page("rh/conges", "a`b"), t(" et `c`")), 0, 1),
    }).toEqual({ web: false, page: false })
  })

  it("should refuse a range that is not a whole link", () => {
    expect(seRelit(document(t("voir "), t("le site", lien("https://x.fr"))), 5, 9)).toBe(false)
  })
})
