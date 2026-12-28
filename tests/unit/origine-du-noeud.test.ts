import { describe, expect, it } from "vitest"
import { dateLisible } from "../../packages/plateforme/ui/format/dates"
import { metaDuNoeud, origineDuNoeud } from "../../packages/plateforme/ui/noeud/libelles"

// L'origine d'un contenu repris, sous son titre : « D'origine », jamais mêlée à « Modifiée … », qui dit le geste fait ici.

const origin = { createdAt: "2025-03-03T08:00:00+00:00", createdBy: "Inès Valmont", updatedAt: "2025-04-02T16:30:00+00:00", updatedBy: null, takenAt: "2026-12-28T10:00:00+00:00" }

describe("origineDuNoeud", () => {
  it("should say the original dates and names, agreeing with the kind", () => {
    expect(origineDuNoeud({ kind: "page", origin }, dateLisible)).toEqual({ origine: "créée le 3 mars 2025 par Inès Valmont, modifiée le 2 avril 2025", reprise: "28 décembre 2026" })
    expect(origineDuNoeud({ kind: "table", origin: { ...origin, createdAt: null, updatedAt: null } }, dateLisible)?.origine).toBe("créé par Inès Valmont")
  })

  it("should say nothing for a content born here", () => {
    expect(origineDuNoeud({ kind: "page" }, dateLisible)).toBeNull()
  })

  it("should follow the last change made here, on the line under the title", () => {
    expect(metaDuNoeud({ kind: "page" }, "Modifiée il y a 2 heures par Ada", "Ventes", "créée le 3 mars 2025")).toBe("Modifiée il y a 2 heures par Ada · D'origine : créée le 3 mars 2025 · Ventes")
  })
})
