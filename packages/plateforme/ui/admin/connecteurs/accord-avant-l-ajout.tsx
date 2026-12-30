// La fiche d'un outil dont la personne n'a pas encore accepté le texte de l'hôte (`agreement` du formulaire,
// `connecteurs-et-comptes.md` § Texte à accepter), dans « Ajouter un connecteur » : ce que l'assistant pourra faire, puis le
// lien vers la page de connexion, qui montre le texte et prend la clé ou part chez le tiers. Une fois le texte accepté, la
// fiche redevient la saisie habituelle.
import { Button } from "../../ds/react/primitives"
import type { OutilAAjouter } from "./catalogue-des-connecteurs"
import { FonctionsDuConnecteur } from "./fonctions-du-connecteur"
import { PiedDeLaFiche } from "./pied-de-la-fiche"

const ESPACES = [
  { proprietaire: "user", espace: "me", pour: "pour moi" },
  { proprietaire: "org", espace: "org", pour: "pour toute l'organisation" },
] as const

export function AccordAvantLAjout({ outil, annuler }: { outil: OutilAAjouter; annuler: () => void }) {
  const espaces = ESPACES.filter(({ proprietaire }) => outil.proprietaires.includes(proprietaire))
  const page = (espace: string | null) => {
    const parametres = new URLSearchParams({ ...(espace ? { space: espace } : {}), ...(outil.acces ? { access: outil.acces.nom } : {}) }).toString()
    return `/connect/${encodeURIComponent(outil.connecteur)}${parametres ? `?${parametres}` : ""}`
  }
  return (
    <>
      <FonctionsDuConnecteur titre="Ce que votre assistant IA pourra faire" fonctions={outil.fonctions} />
      <p className="oto-caption">{`Avant d'ajouter ${outil.libelle}, un texte est à lire et à accepter, une seule fois.`}</p>
      <PiedDeLaFiche>
        <Button type="button" variant="ghost" onClick={annuler}>
          Annuler
        </Button>
        {espaces.length > 1 ? (
          espaces.map(({ espace, pour }, rang) => (
            <a key={espace} href={page(espace)} className="oto-btn anim-host" data-variant={rang === 0 ? "primary" : "secondary"} data-size="md">
              {`Continuer ${pour}`}
            </a>
          ))
        ) : (
          <a href={page(espaces[0]?.espace ?? null)} className="oto-btn anim-host" data-variant="primary" data-size="md">
            Continuer
          </a>
        )}
      </PiedDeLaFiche>
    </>
  )
}
