// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { LimitState } from "@otomata_tech/oto_platform/schemas"
import type { Moi } from "@otomata_tech/oto_platform/ui"
import { rendreEnServerComponent } from "../../helpers/rendu-server-component"

// « Équipes & accès » rendu comme la page de l'hôte le rend : en Server Component, sous Flight, `Lien` étant le `Link`
// de Next (une référence client) et `hrefDOnglet` une fonction du serveur. Capacité atteinte ou dépassée (une limite
// abaissée sous l'existant ne retire rien), l'écran plantait en production (« An error occurred in the Server Components
// render ») : le bouton grisé de `LimiteAtteinte` posait une fonction (`onClick`) sur un `<button>` rendu au serveur.
// Le rendu de Testing Library, au navigateur, ne le voit pas (`ecran-equipes.test.tsx`).

const ADMIN: Moi = { userId: "u-admin", estAdmin: true, equipesDirigees: [] }
const RESPONSABLE: Moi = { userId: "u-lead", estAdmin: false, equipesDirigees: ["t-ventes"] }

/** Le module rendu : la page de l'hôte, ses données en mémoire. */
function page(onglet: "members" | "teams", moi: Moi, limite: LimitState) {
  const limites = { members: limite, teams: limite, connectors: null, hostSeats: {}, raiseUrl: "/billing" }
  return `
import { registerClientReference } from "react-server-dom-webpack/server"
import { EcranEquipes } from "@otomata_tech/oto_platform/ui"
const Link = registerClientReference(() => {}, "next/link", "default")
const hrefDOnglet = (onglet) => "/teams?tab=" + onglet
export default (
  <EcranEquipes
    onglet=${JSON.stringify(onglet)}
    nomOrganisation="Démo"
    moi={${JSON.stringify(moi)}}
    membres={{ data: [] }}
    invitations={{ data: [] }}
    optionsDInvitation={{ data: { roles: ["member"], teams: [{ id: "t-ventes", name: "Ventes" }], teamRequired: false } }}
    equipes={{ data: [] }}
    limites={${JSON.stringify(limites)}}
    Lien={Link}
    hrefDOnglet={hrefDOnglet}
    prefixeDesPages="/n/"
  />
)
`
}

describe("EcranEquipes rendered as a Server Component, at a limit", () => {
  // Atteinte et dépassée ; les deux onglets ; un administrateur, et un responsable d'équipe, qui invite sans administrer
  // (l'onglet des équipes ne lui montre aucun geste, donc aucune limite).
  it.each([
    { onglet: "members", qui: "an administrator", moi: ADMIN, limite: { max: 2, used: 2 }, attendu: "2 membres sur 2 inclus dans votre offre" },
    { onglet: "members", qui: "an administrator", moi: ADMIN, limite: { max: 2, used: 13 }, attendu: "13 membres sur 2 inclus dans votre offre" },
    { onglet: "members", qui: "a team lead", moi: RESPONSABLE, limite: { max: 2, used: 2 }, attendu: "adressez-vous à un administrateur" },
    { onglet: "members", qui: "a team lead", moi: RESPONSABLE, limite: { max: 2, used: 13 }, attendu: "adressez-vous à un administrateur" },
    { onglet: "teams", qui: "an administrator", moi: ADMIN, limite: { max: 1, used: 1 }, attendu: "1 équipe sur 1 incluse dans votre offre" },
    { onglet: "teams", qui: "an administrator", moi: ADMIN, limite: { max: 1, used: 4 }, attendu: "4 équipes sur 1 incluse dans votre offre" },
    { onglet: "teams", qui: "a team lead", moi: RESPONSABLE, limite: { max: 1, used: 4 }, attendu: "Équipes & accès" },
  ] as const)("should render the $onglet tab for $qui at $limite.used of $limite.max without error", async ({ onglet, moi, limite, attendu }) => {
    const { erreurs, flux } = await rendreEnServerComponent(page(onglet, moi, limite))
    expect(erreurs).toEqual([])
    expect(flux).toContain(attendu)
  })

  it("should render the open gestures under the limit, without error", async () => {
    const { erreurs } = await rendreEnServerComponent(page("members", ADMIN, { max: 2, used: 1 }))
    expect(erreurs).toEqual([])
  })
})

describe("Button rendered by a Server Component", () => {
  // Le bouton grisé posait sa fonction de blocage sur le `<button>` même sans `onClick` reçu : React refuse toute
  // fonction sur un élément du DOM rendu au serveur.
  it("should render disabled and loading without error", async () => {
    const { erreurs, flux } = await rendreEnServerComponent(`
import { Button } from "../../packages/plateforme/ui/ds/react/primitives"
export default <><Button disabled>Grisé</Button><Button loading>Envoi</Button></>
`)
    expect(erreurs).toEqual([])
    expect(flux).toContain("Grisé")
  })
})
