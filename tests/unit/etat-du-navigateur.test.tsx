// L'état que seul le navigateur connaît (`useEtatDuNavigateur`) : la valeur servie au premier rendu et à l'hydratation, puis
// la valeur lue une seule fois ; et le pli gardé d'un bloc (`usePliGarde`), qui suit l'`id` du bloc sur place.
import { renderToString } from "react-dom/server"
import { act, cleanup, render, renderHook, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useEtatDuNavigateur } from "../../packages/plateforme/ui/components/etat-du-navigateur"
import { usePliGarde } from "../../packages/plateforme/ui/noeud/plis-gardes"

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe("useEtatDuNavigateur", () => {
  it("should hydrate the served value, then show the one read, once", () => {
    const lire = vi.fn(() => "lue")
    const rendus: string[] = []
    function Ecran() {
      const [valeur] = useEtatDuNavigateur(lire, "servie")
      rendus.push(valeur)
      return <p>{valeur}</p>
    }
    const container = document.createElement("div")
    document.body.append(container)
    container.innerHTML = renderToString(<Ecran />)
    expect(container).toHaveTextContent("servie")
    expect(lire).not.toHaveBeenCalled()

    const ecart = vi.fn()
    const { rerender } = render(<Ecran />, { container, hydrate: true, onRecoverableError: ecart })
    rerender(<Ecran />)
    expect(screen.getByText("lue")).toBeInTheDocument()
    expect(rendus.slice(0, 3)).toEqual(["servie", "servie", "lue"])
    expect(lire).toHaveBeenCalledTimes(1)
    expect(ecart).not.toHaveBeenCalled()
  })

  it("should change from the value read, and keep the same function to change it", () => {
    const { result, rerender } = renderHook(() => useEtatDuNavigateur(() => 3, 0))
    const [, changer] = result.current
    act(() => changer((avant) => avant + 1))
    expect(result.current[0]).toBe(4)
    rerender()
    expect(result.current[1]).toBe(changer)
  })
})

describe("usePliGarde", () => {
  const monter = (id: string | undefined, defaut: boolean) => renderHook((props: { id: string | undefined }) => usePliGarde(props.id, defaut), { initialProps: { id } })

  it("should keep the state shown when the block gets its id, and store the next gesture under it", () => {
    const { result, rerender } = monter(undefined, true)
    act(() => result.current[1](false))
    expect(window.localStorage.getItem("oto-plis")).toBeNull()
    rerender({ id: "a" })
    expect(result.current[0]).toBe(false)
    act(() => result.current[1](true))
    expect(result.current[0]).toBe(true)
    expect(window.localStorage.getItem("oto-plis")).toBe("a=1")
  })

  it("should take the state kept for another block put in its place, and leave the state shown without one", () => {
    window.localStorage.setItem("oto-plis", "a=1\nb=0")
    const { result, rerender } = monter("a", false)
    expect(result.current[0]).toBe(true)
    rerender({ id: "b" })
    expect(result.current[0]).toBe(false)
    rerender({ id: "a" })
    expect(result.current[0]).toBe(true)
    rerender({ id: "c" })
    expect(result.current[0]).toBe(true)
  })
})
