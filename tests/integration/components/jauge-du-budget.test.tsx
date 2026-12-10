// La jauge du budget sur la page d'un Contexte (décidé par JB le 20/10/2026, une phrase sans barre depuis le 21/10) : ce que
// l'assistant reçoit sur le budget, au-delà ce qui arrive, et le poids du Contexte ; l'état par une icône, dit au lecteur
// d'écran ; rien sans le poids entier.
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { JaugeDuBudget } from "../../../packages/plateforme/ui/contexte/jauge-du-budget"

type Apercu = Parameters<typeof JaugeDuBudget>[0]["apercu"]

const apercu = (total: number, poids: number | null, budget = 35_000): Apercu => ({
  text: "",
  budget,
  blocks: [],
  whole: { total, blocks: [{ name: "code", chars: 3_000 }, ...(poids === null ? [] : [{ name: "ventes/contexte", chars: poids }])] },
})

/** La phrase de la jauge, les espaces du format français (fines insécables) lus comme des espaces. */
const phrase = () => (screen.getByText(/^(Votre assistant lit|Le contexte de votre assistant)/).textContent ?? "").replace(/\s/g, " ")

afterEach(cleanup)

describe("JaugeDuBudget", () => {
  // #270 : la part de la place disponible, arrondie à l'unité, jamais un nombre de caractères ; au-delà du plafond, aucun pourcentage du total.
  it("should say in one sentence the share of the room taken, and this Contexte's, without any count of characters", () => {
    const cas: [total: number, poids: number | null][] = [
      [7_350, 700],
      [7_350, null],
      [7_350, 64],
      [41_000, 3_150],
      [41_000, null],
    ]
    const verdicts = cas.map(([total, poids]) => {
      render(<JaugeDuBudget apercu={apercu(total, poids)} cheminCourant="ventes/contexte" />)
      const lu = { phrase: phrase(), etat: screen.getByText(/^(Tout tient|Le plafond est dépassé)\.$/).textContent }
      cleanup()
      return lu
    })
    const DEPASSE = "Le contexte de votre assistant dépasse la place disponible : la fin est coupée, il peut la lire à la demande."
    expect(verdicts).toEqual([
      { phrase: "Votre assistant lit tout son contexte : il occupe 21 % de la place disponible, dont 2 % pour cette page.", etat: "Tout tient." },
      { phrase: "Votre assistant lit tout son contexte : il occupe 21 % de la place disponible. Cette page n'en fait pas encore partie.", etat: "Tout tient." },
      { phrase: "Votre assistant lit tout son contexte : il occupe 21 % de la place disponible, dont moins de 1 % pour cette page.", etat: "Tout tient." },
      { phrase: `${DEPASSE} Cette page en occupe 9 %.`, etat: "Le plafond est dépassé." },
      { phrase: `${DEPASSE} Cette page n'en fait pas encore partie.`, etat: "Le plafond est dépassé." },
    ])
  })

  it("should give its state to screen readers only, and show nothing without the whole weights", () => {
    render(<JaugeDuBudget apercu={apercu(7_350, 700)} cheminCourant="ventes/contexte" />)
    expect(screen.getByText("Tout tient.")).toHaveClass("oto-sr-only")
    expect(screen.queryByRole("meter")).toBeNull()
    cleanup()
    const { container } = render(<JaugeDuBudget apercu={{ ...apercu(3_000, null), whole: undefined }} cheminCourant="ventes/contexte" />)
    expect(container).toBeEmptyDOMElement()
  })
})
