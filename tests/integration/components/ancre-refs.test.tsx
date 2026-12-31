import { useRef } from "react"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Popover } from "../../../packages/plateforme/ui/ds/react/popover"

// L'ancre des flottants (`Anchor`, sous `Tooltip`, `Popover`, `DropdownMenu`) fusionne sa ref et ses gestionnaires avec
// ceux du déclencheur : l'écran qui tient la ref de son bouton (« ⋯ », « Liens ») la garde, et son propre geste se joue.

afterEach(cleanup)

describe("Anchor trigger", () => {
  it("should keep the ref, the handler and the attributes of the trigger, on the same node from one render to the next", () => {
    const clic = vi.fn()
    const tenu: { objet: HTMLElement | null; fonction: HTMLElement | null } = { objet: null, fonction: null }
    function Ecran({ parFonction }: { parFonction: boolean }) {
      const bouton = useRef<HTMLButtonElement>(null)
      return (
        <>
          <Popover
            trigger={
              <button type="button" className="a-moi" onClick={clic} ref={parFonction ? (noeud) => void (tenu.fonction = noeud) : bouton}>
                Ouvrir
              </button>
            }
          >
            Contenu
          </Popover>
          <button type="button" onClick={() => (tenu.objet = bouton.current)}>
            Lire
          </button>
        </>
      )
    }
    const { rerender } = render(<Ecran parFonction={false} />)
    const bouton = screen.getByRole("button", { name: "Ouvrir" })
    expect(bouton).toHaveClass("a-moi")
    fireEvent.click(screen.getByRole("button", { name: "Lire" }))
    expect(tenu.objet).toBe(bouton)
    fireEvent.click(bouton)
    expect(clic).toHaveBeenCalledOnce()
    expect(bouton).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("Contenu")).toBeInTheDocument()
    rerender(<Ecran parFonction />)
    expect(screen.getByRole("button", { name: "Ouvrir" })).toBe(bouton)
    expect(tenu.fonction).toBe(bouton)
  })
})
