"use client"

// La recherche et le filtre des invitations au-dessus du tableau des personnes (E05-S09, partie d1). Porté
// d'oto-frontend (le `ListTools` de `members-table.tsx`) : la recherche est soumise (Entrée), jamais à la frappe, et
// son champ, non contrôlé, se remonte quand l'adresse change (`key`). Changé : le filtre et la recherche s'écrivent
// dans l'adresse de l'hôte (`useHote().naviguer`), l'écran les applique à la liste entière lue par la page ; les
// tuiles de comptes d'oto-frontend sont retirées (le compte est déjà dans l'en-tête et l'onglet) : les invitations
// en attente deviennent une puce de filtre, montrée s'il y en a (ou si leur filtre est posé, pour en sortir), et la
// recherche ne paraît qu'au-delà de `SEUIL_DE_RECHERCHE` lignes, ou quand une recherche est posée.
import { MagnifyingGlass } from "@phosphor-icons/react/dist/csr/MagnifyingGlass"
import { AnimatedIcon } from "../ds/react/icon"
import { ListTools } from "../ds/react/list-tools"
import { useHote } from "../hote/navigation"
import { PERSONNES } from "./libelles"

/** Au-delà de ce nombre de lignes, une liste ne se parcourt plus d'un coup d'œil : la recherche paraît. */
export const SEUIL_DE_RECHERCHE = 8

type OutilsDesPersonnesProps = {
  /** Les lignes du tableau sans recherche ni filtre (membres et invitations lues). */
  lignes: number
  /** `null` : les invitations n'ont pas été lues, leur filtre ne se rend pas. */
  invitations: number | null
  filtre: "invitations" | undefined
  q: string
  /** L'adresse de la liste avec et sans le filtre ; celle de la recherche, sans `q`, en chemin et paramètres (le formulaire y ajoute `q`). */
  adresses: { tous: string; invitations: string; recherche: { chemin: string; parametres: [string, string][] } }
}

/** L'adresse de la recherche : les paramètres de l'onglet, puis `q` quand il n'est pas vide. */
function adresseDeRecherche({ chemin, parametres }: OutilsDesPersonnesProps["adresses"]["recherche"], q: string): string {
  const requete = new URLSearchParams(parametres.filter(([cle]) => cle !== "q"))
  if (q) requete.set("q", q)
  const texte = requete.toString()
  return texte ? `${chemin}?${texte}` : chemin
}

/** La puce « Invitations en attente · N » : un bouton à bascule (`aria-pressed`), dessiné en étiquette du design system. */
function PuceDesInvitations({ nombre, posee, onBasculer }: { nombre: number; posee: boolean; onBasculer: () => void }) {
  return (
    <button type="button" className="oto-tag focus-visible:ring-2 focus-visible:ring-ink" data-interactive="" aria-pressed={posee} onClick={onBasculer}>
      <span className="oto-tag-label">{PERSONNES.invitationsEnAttente(nombre)}</span>
    </button>
  )
}

export function OutilsDesPersonnes({ lignes, invitations, filtre, q, adresses }: OutilsDesPersonnesProps) {
  const { naviguer } = useHote()
  const posee = filtre === "invitations"
  const avecPuce = invitations !== null && (invitations > 0 || posee)
  const avecRecherche = lignes > SEUIL_DE_RECHERCHE || q !== ""
  const puce = avecPuce ? <PuceDesInvitations nombre={invitations} posee={posee} onBasculer={() => naviguer(posee ? adresses.tous : adresses.invitations)} /> : null
  if (avecRecherche) {
    return (
      <ListTools
        key={q}
        label={PERSONNES.chercher}
        placeholder={PERSONNES.chercher}
        defaultValue={q}
        icon={<AnimatedIcon as={MagnifyingGlass} anim="magnify" size="xs" />}
        onSearch={(valeur) => naviguer(adresseDeRecherche(adresses.recherche, valeur))}
      >
        {puce}
      </ListTools>
    )
  }
  return puce && <div className="flex items-center gap-2">{puce}</div>
}
