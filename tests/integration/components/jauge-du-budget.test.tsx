// La jauge du budget sur la page d'un Contexte (décidé par JB le 20/10/2026, une phrase sans barre depuis le 21/10 ; textes du
// 14/12/2026) : le vrai pire cas d'une demande sur le budget, au-delà son excès, la part de ce Contexte ou qu'il arrive en
// résumé (jamais « coupé »), puis ce que reçoit l'assistant sans demande ; l'état par une icône, dit au lecteur d'écran ; rien
// sans le poids entier.
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { JaugeDuBudget } from "../../../packages/plateforme/ui/contexte/jauge-du-budget"

type Apercu = Parameters<typeof JaugeDuBudget>[0]["apercu"]

const CHEMIN = "ventes/contexte"

/** Un aperçu : `pire` le total du pire cas avec la part de la page (nulle : absente, `"resume"` : servie en résumé), `sans` celui sans demande. */
const apercu = (pire: number, page: number | null | "resume", sans = 7_000, budget = 35_000): Apercu => ({
  text: "",
  budget,
  blocks: [],
  whole: { total: sans, blocks: [{ name: "code", chars: 3_000 }] },
  worst: {
    total: pire,
    blocks: [{ name: "code", chars: 3_000 }, ...(typeof page === "number" ? [{ name: CHEMIN, chars: page }] : page === "resume" ? [{ name: CHEMIN, chars: 120 }] : [])],
    summarised: page === "resume" ? [CHEMIN] : [],
  },
})

/** Le texte visible de la jauge, les espaces du format français (fines insécables) lus comme des espaces. */
const lu = () => (screen.getByText(/^Pour une demande/).textContent ?? "").replace(/\s/g, " ")

afterEach(cleanup)

describe("JaugeDuBudget", () => {
  // #270 : la part de la place disponible, arrondie à l'unité, jamais un nombre de caractères ; au-delà du plafond, l'excès.
  it("should measure the worst case of a request first, then the total without a request, in shares of the room", () => {
    const cas: [pire: number, page: number | null | "resume"][] = [
      [7_350, 700],
      [7_350, null],
      [7_350, 64],
      [53_200, 3_150],
      [53_200, "resume"],
    ]
    const verdicts = cas.map(([pire, page]) => {
      render(<JaugeDuBudget apercu={apercu(pire, page)} cheminCourant={CHEMIN} />)
      const verdict = { texte: lu(), seconde: screen.getByText(/^Sans demande/).textContent?.replace(/\s/g, " "), etat: screen.getByText(/^(Tout tient|Le plafond est dépassé)\.$/).textContent }
      cleanup()
      return verdict
    })
    const TIENT = "Pour une demande, votre assistant IA (Claude, ChatGPT, Mistral…) reçoit au plus 21 % de la place disponible."
    const DEPASSE =
      "Pour une demande, votre assistant IA (Claude, ChatGPT, Mistral…) reçoit le contexte de l'organisation, le vôtre et les trois contextes d'équipe les plus proches en entier, les autres en résumé : au pire, cela dépasse la place disponible de 52 %. La fin ne lui arrive pas, il la lit à la demande."
    const SANS = "Sans demande (pire cas) : 20 % de la place disponible."
    expect(verdicts).toEqual([
      { texte: `${TIENT} Cette page en occupe 2 %.`, seconde: SANS, etat: "Tout tient." },
      { texte: `${TIENT} Cette page n'en fait pas encore partie.`, seconde: SANS, etat: "Tout tient." },
      { texte: `${TIENT} Cette page en occupe moins de 1 %.`, seconde: SANS, etat: "Tout tient." },
      { texte: `${DEPASSE} Cette page en occupe 9 %.`, seconde: SANS, etat: "Le plafond est dépassé." },
      { texte: `${DEPASSE} Cette page lui arrive en entier quand la demande la concerne, sinon en résumé.`, seconde: SANS, etat: "Le plafond est dépassé." },
    ])
    expect(verdicts.some(({ texte }) => /coup/.test(texte))).toBe(false)
  })

  it("should read the whole weights alone from a host without the worst case, without a second line", () => {
    render(<JaugeDuBudget apercu={{ ...apercu(0, null), worst: undefined, whole: { total: 7_350, blocks: [{ name: CHEMIN, chars: 700 }] } }} cheminCourant={CHEMIN} />)
    expect(lu()).toBe("Pour une demande, votre assistant IA (Claude, ChatGPT, Mistral…) reçoit au plus 21 % de la place disponible. Cette page en occupe 2 %.")
    expect(screen.queryByText(/^Sans demande/)).toBeNull()
  })

  it("should give its state to screen readers only, and show nothing without the whole weights", () => {
    render(<JaugeDuBudget apercu={apercu(7_350, 700)} cheminCourant={CHEMIN} />)
    expect(screen.getByText("Tout tient.")).toHaveClass("oto-sr-only")
    expect(screen.queryByRole("meter")).toBeNull()
    cleanup()
    const { container } = render(<JaugeDuBudget apercu={{ ...apercu(3_000, null), whole: undefined }} cheminCourant={CHEMIN} />)
    expect(container).toBeEmptyDOMElement()
  })
})
