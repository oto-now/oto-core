import { describe, expect, it } from "vitest"
import { parseCsv } from "../../packages/plateforme/schemas"
import { planDuCsv } from "../../packages/plateforme/ui/coque/envoi-d-import"

// Le plan d'un CSV importé à l'écran dans un tableau nouveau : les libellés viennent d'`inferTable` (la règle est
// testée dans `schemas/csv.test.ts`) ; l'écran les garde quand la personne change un type.

const lu = (texte: string) => {
  const table = parseCsv(texte, ";")
  if ("unclosedQuote" in table) throw new Error("unclosed quote")
  return table
}

describe("planDuCsv — labels of a new table", () => {
  it("should keep the label of a column whose type is chosen, list or other, and give none to the generated key", () => {
    const texte = ["Statut;Nom;Code", "fait;Café;12", "fait;Café;12"].join("\n")
    const plan = planDuCsv(lu(texte), { tableau: null, choix: { types: { statut: "enum", code: "date" } } })
    expect([plan.key, plan.cleGeneree, plan.entete?.columns]).toEqual([
      "ligne",
      true,
      [
        { name: "ligne", type: "text" },
        { name: "statut", label: "Statut", type: "enum", options: ["fait"] },
        { name: "nom", label: "Nom", type: "text" },
        { name: "code", label: "Code", type: "date" },
      ],
    ])
  })
})
