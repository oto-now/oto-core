import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { simulerLesDialogues } from "../../helpers/dialogue"
import { CommandPalette, type Command } from "../../../packages/plateforme/ui/ds/react/command-palette"
import { useRovingFocus } from "../../../packages/plateforme/ui/ds/react/hooks"

// La palette de ⌘K seule : le parcours aux flèches traverse les rubriques dans l'ordre affiché, une seule option active à la
// fois, celle que le champ désigne ; rouverte, elle repart d'une saisie vide. Son ouverture et sa recherche dans
// l'application : `rail-application.test.tsx`. Et le parcours aux flèches seul (`useRovingFocus`), que les menus partagent.

beforeAll(simulerLesDialogues)
afterEach(cleanup)

const actives = () => screen.getAllByRole("option").filter((option) => option.getAttribute("aria-selected") === "true")

describe("CommandPalette", () => {
  it("should walk the options across the groups in the order shown, the field naming the only active one, and launch it", () => {
    const lancees: string[] = []
    const commande = (id: string, group?: string): Command => ({ id, label: id, group, onSelect: () => lancees.push(id) })
    // Une rubrique de deux, une commande sans rubrique, puis une rubrique revenue : quatre morceaux, un seul parcours.
    const commandes = [commande("Alpha", "Pages"), commande("Bravo", "Pages"), commande("Charlie"), commande("Delta", "Aller à"), commande("Echo", "Pages")]
    render(<CommandPalette open onClose={vi.fn()} commands={commandes} />)
    const champ = screen.getByRole("combobox")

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

  it("should start again from an empty typing when reopened, tell the caller, and highlight the first command", () => {
    const surSaisie = vi.fn()
    const palette = (open: boolean) => (
      <CommandPalette
        open={open}
        onClose={vi.fn()}
        onQueryChange={surSaisie}
        commands={[
          { id: "a", label: "Alpha" },
          { id: "b", label: "Bravo" },
        ]}
      />
    )
    // Montée fermée, comme dans le rail : la première ouverture surligne déjà la première commande.
    const { rerender } = render(palette(false))
    expect(surSaisie).not.toHaveBeenCalled()
    rerender(palette(true))
    expect(surSaisie.mock.calls).toEqual([[""]])
    expect(actives().map((option) => option.textContent)).toEqual(["Alpha"])

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "bra" } })
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Bravo"])
    rerender(palette(false))
    rerender(palette(true))
    expect(screen.getByRole("combobox")).toHaveValue("")
    expect(surSaisie.mock.calls).toEqual([[""], ["bra"], [""]])
    expect(actives().map((option) => option.textContent)).toEqual(["Alpha"])
  })
})

describe("useRovingFocus", () => {
  const monter = (count: number, open = true) => renderHook((props: { count: number; open: boolean }) => useRovingFocus(props.count, { open: props.open }), { initialProps: { count, open } })

  it("should highlight nothing again once closed, and the last line left when the list shrinks", () => {
    const { result, rerender } = monter(4)
    expect(result.current.index).toBe(-1)
    act(() => result.current.setIndex(3))
    rerender({ count: 2, open: true })
    expect(result.current.index).toBe(1)
    rerender({ count: 0, open: true })
    expect(result.current.index).toBe(-1)

    rerender({ count: 4, open: true })
    act(() => result.current.setIndex(2))
    rerender({ count: 4, open: false })
    expect(result.current.index).toBe(-1)
    rerender({ count: 4, open: true })
    expect(result.current.index).toBe(-1)
  })

  it("should keep a line set while closed, for the opening that follows", () => {
    const { result, rerender } = monter(4, false)
    act(() => result.current.setIndex(0))
    rerender({ count: 4, open: true })
    expect(result.current.index).toBe(0)
  })
})
