import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { simulerLesDialogues } from "../../helpers/dialogue"
import { CommandPalette, type Command } from "../../../packages/plateforme/ui/ds/react/command-palette"

// La palette de ⌘K seule : le parcours aux flèches traverse les rubriques dans l'ordre affiché, une seule option active à la
// fois, celle que le champ désigne. Son ouverture et sa recherche dans l'application : `rail-application.test.tsx`.

beforeAll(simulerLesDialogues)
afterEach(cleanup)

describe("CommandPalette", () => {
  it("should walk the options across the groups in the order shown, the field naming the only active one, and launch it", () => {
    const lancees: string[] = []
    const commande = (id: string, group?: string): Command => ({ id, label: id, group, onSelect: () => lancees.push(id) })
    // Une rubrique de deux, une commande sans rubrique, puis une rubrique revenue : quatre morceaux, un seul parcours.
    const commandes = [commande("Alpha", "Pages"), commande("Bravo", "Pages"), commande("Charlie"), commande("Delta", "Aller à"), commande("Echo", "Pages")]
    render(<CommandPalette open onClose={vi.fn()} commands={commandes} />)
    const champ = screen.getByRole("combobox")
    const actives = () => screen.getAllByRole("option").filter((option) => option.getAttribute("aria-selected") === "true")

    expect(screen.getAllByRole("group").map((groupe) => within(groupe).getAllByRole("option").map((option) => option.textContent))).toEqual([["Alpha", "Bravo"], ["Delta"], ["Echo"]])
    const parcours: (string | null)[] = []
    for (let pas = 0; pas < 5; pas += 1) {
      fireEvent.keyDown(champ, { key: "ArrowDown" })
      expect(actives().map((option) => option.id)).toEqual([champ.getAttribute("aria-activedescendant")])
      parcours.push(actives()[0].textContent)
    }
    expect(parcours).toEqual(["Bravo", "Charlie", "Delta", "Echo", "Alpha"])

    fireEvent.mouseEnter(screen.getByRole("option", { name: "Delta" }))
    expect(actives().map((option) => option.textContent)).toEqual(["Delta"])
    fireEvent.keyDown(champ, { key: "Enter" })
    expect(lancees).toEqual(["Delta"])
  })
})
