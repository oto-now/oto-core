// La liste du champ « Ajouter une personne ou une équipe » ouverte sans saisie : bornée, et jamais vide sans le dire.
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ChampDAjoutDAcces, type Candidat } from "../../../packages/plateforme/ui/noeud/champ-d-ajout-d-acces"

afterEach(cleanup)

const personnes = (nombre: number): Candidat[] => Array.from({ length: nombre }, (_, rang) => ({ kind: "user", id: `p${rang}`, nom: `Personne ${rang}` }))

const ouvrir = (candidats: Candidat[]) => {
  render(<ChampDAjoutDAcces candidats={candidats} ajouter={vi.fn(async () => true)} enCours={false} />)
  const champ = screen.getByRole("combobox", { name: "Ajouter une personne ou une équipe" })
  fireEvent.click(champ)
  return champ
}

describe("ChampDAjoutDAcces, opened by a click", () => {
  it("should show twenty people at most and invite to type a name for the others", () => {
    const champ = ouvrir(personnes(21))
    expect(screen.getAllByRole("option")).toHaveLength(20)
    expect(screen.getByText("Tapez un nom pour trouver les autres.")).toBeInTheDocument()
    fireEvent.change(champ, { target: { value: "personne 20" } })
    expect(screen.getAllByRole("option")).toHaveLength(1)
    expect(screen.queryByText("Tapez un nom pour trouver les autres.")).toBeNull()
  })

  it("should show twenty people without the invitation when they are all there", () => {
    ouvrir(personnes(20))
    expect(screen.queryByText("Tapez un nom pour trouver les autres.")).toBeNull()
  })

  it("should say when nobody is left to add", () => {
    ouvrir([])
    expect(screen.getByText("Personne d'autre à ajouter.")).toBeInTheDocument()
  })
})
