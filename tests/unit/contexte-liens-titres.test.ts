// @vitest-environment node
// Décidé par JB le 14/12/2026, après mesure : le corps d'un Contexte ne sert plus la liste « Linked pages: » ; un lien nu vers
// une page y porte le titre de sa cible, une seule source, le texte ; la liste des enfants reste, à 20 lignes. Fonctions pures.
import { describe, expect, it } from "vitest"
import { contextBody, titledLinks } from "../../packages/plateforme/server/context/blocks/contexts"

const TITRES = new Map([
  ["support/faq", "FAQ support"],
  ["ventes/grille", "Grille | tarifs [2026]"],
])
const titre = (chemin: string) => TITRES.get(chemin)

describe("titled bare links in a served Contexte", () => {
  it("should give a bare link the title of its target, and leave labelled, keyed and unknown links as written", () => {
    expect(titledLinks("Voir [[support/faq]] et [[support/faq|la FAQ]].", titre)).toBe("Voir [[support/faq|FAQ support]] et [[support/faq|la FAQ]].")
    expect(titledLinks("Ligne [[support/faq#Q-1]], absente [[support/absente]].", titre)).toBe("Ligne [[support/faq#Q-1]], absente [[support/absente]].")
  })

  it("should keep a title from closing the link or splitting a table cell", () => {
    expect(titledLinks("Prix : [[ventes/grille]].", titre)).toBe("Prix : [[ventes/grille|Grille tarifs [2026]].")
    expect(titledLinks("| Tarifs | [[support/faq]] |", titre)).toBe(`| Tarifs | [[support/faq${String.fromCharCode(92)}|FAQ support]] |`)
  })

  it("should leave links in code as written", () => {
    const code = ["Avant [[support/faq]].", "```", "[[support/faq]]", "```", "En ligne `[[support/faq]]` après."].join("\n")
    expect(titledLinks(code, titre)).toBe(["Avant [[support/faq|FAQ support]].", "```", "[[support/faq]]", "```", "En ligne `[[support/faq]]` après."].join("\n"))
  })
})

describe("body of a Contexte", () => {
  const enfant = (rang: number) => ({ path: `contexte/c${String(rang).padStart(2, "0")}`, title: `Page ${rang}`, summary: `Résumé ${rang}. Suite.` })

  it("should serve its text then its children, no linked pages list, and an empty list without its title", () => {
    expect(contextBody({ markdown: "Voir [[support/faq|FAQ support]].", children: [enfant(1)] })).toEqual({
      text: "Voir [[support/faq|FAQ support]].\n\nPages, tables and procedures here:\n- contexte/c01 — Page 1 — Résumé 1.",
      listsCut: false,
    })
    expect(contextBody({ markdown: "Texte seul.", children: [] })).toEqual({ text: "Texte seul.", listsCut: false })
  })

  it("should stop its children at 20 lines and say the list is cut", () => {
    const body = contextBody({ markdown: "", children: Array.from({ length: 21 }, (_, rang) => enfant(rang)) })
    expect(body.text.split("\n")).toHaveLength(21)
    expect(body.listsCut).toBe(true)
  })
})
