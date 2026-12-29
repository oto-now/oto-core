"use client"

// Porté d'oto-frontend (src/components/coque/rail-application.tsx) : LE RAIL, la seule coque (ADR-008
// point 7). Ses zones, dans l'ordre : l'organisation (le chemin de l'accueil), Rechercher (⌘K), une section
// par espace (le Contexte en tête, puis l'arbre), puis le pied (« Connecteurs », puis la personne et son menu). Toute ligne
// navigue par le lien de l'hôte (`ContexteDeLHote`), jamais par une ancre qui rechargerait le document ;
// la ligne courante se calcule ici, sur l'adresse que l'hôte donne. Changé : les données viennent de la
// page de l'hôte (`DonneesDuRail`), lues sous le jeton de la session, au lieu de TanStack Query ; un
// échec de lecture se dit dans le rail avec son message et « Réessayer » (la relecture de la page), et
// l'écran reste ouvert. Retiré : Agents, compteurs, premier jour, squelette (les données
// arrivent avec la page). Ajouté (fiche D90 B) : sous 768 px, le bouton « Menu » ouvre le rail en tiroir,
// qu'oto-frontend laissait sans déclencheur ; son bouton est le `.oto-rail-toggle` du design system.
// E11-S20 : l'arbre servi est l'état de départ, remplacé par les relectures du rail (`useArbreDuRail`), comme les
// équipes et celles de la personne, relues avec lui. #221 : la ligne
// « Accueil » part, le bloc de l'organisation y mène ; « Rechercher » suit ce bloc, hors de la zone qui défile ; le pied
// porte « Connecteurs » (revenu le 03/12/2026, décidé par JB), puis la personne et son menu, où sont descendus les écrans
// de l'organisation. 28/12/2026 (décidé par JB) : « Rechercher » se réduit à une loupe sur la ligne de l'organisation ; les
// favoris de la personne ouvrent les sections, et un dossier peut s'y afficher seul.
import { useCallback, useId, useRef, useState } from "react"
import { List } from "@phosphor-icons/react/dist/csr/List"
import { ErreurDeLecture } from "../components/erreur-de-lecture"
import { AnimatedIcon } from "../ds/react/icon"
import { Rail, RailScroll } from "../ds/react/layout"
import { IconButton } from "../ds/react/primitives"
import { useHote } from "../hote/navigation"
import { EntrepriseDuRail } from "./entreprise-du-rail"
import { RAIL } from "./libelles"
import { PiedDuRail } from "./pied-du-rail"
import { useLigneCouranteEnVue } from "./ligne-courante-en-vue"
import { useAdresseCourante } from "./noeud-ouvert"
import { PoigneeDuRail } from "./poignee-du-rail"
import { RechercheDuRail } from "./recherche-du-rail"
import { SectionsDuRail } from "./sections-du-rail"
import type { AdressesDuRail, DonneesDuRail } from "./types"
import { useArbreDuRail } from "./use-arbre-du-rail"

type ArbreProps = Pick<DonneesDuRail, "arbre" | "equipes" | "handle" | "administre" | "equipesDeLaPersonne"> & { prefixe: string; enPanne: boolean }

/**
 * L'arbre en sections, ou l'échec de sa lecture (sans équipes, les sections ne se rangent pas) : le
 * message fourni, puis « Réessayer », qui relit la page (`ErreurDeLecture` sans lien), et avec elle l'arbre du
 * rail (E11-S20) ; une relecture réussie à la navigation remplace aussi l'échec.
 * `enPanne` : les relectures échouent depuis trois essais ; l'arbre montré reste, une ligne le dit sans alerte (AC-6),
 * dans une région de statut montée vide (`accessibility-patterns.md § Régions dynamiques`), hors de la mise en page
 * tant qu'elle l'est (le titre de groupe du rail réduit est un filet).
 */
function ArbreDuRail({ arbre, equipes, handle, prefixe, enPanne, administre, equipesDeLaPersonne }: ArbreProps) {
  if (arbre.error !== undefined) return <ErreurDeLecture titre={RAIL.arbreEnPanne} message={arbre.error} />
  if (equipes.error !== undefined) return <ErreurDeLecture titre={RAIL.arbreEnPanne} message={equipes.error} />
  return (
    <>
      <SectionsDuRail arbre={arbre.data.tree} equipes={equipes.data} handle={handle} prefixe={prefixe} tronque={arbre.data.truncated} favoris={arbre.data.favorites} administre={administre} equipesDeLaPersonne={equipesDeLaPersonne} />
      <p role="status" className={enPanne ? "oto-rail-group" : "oto-sr-only"}>
        {enPanne ? RAIL.arbreNonActualise : ""}
      </p>
    </>
  )
}

/** Une couche posée sur le tiroir (menu, palette, dialogue) : Échap et le clic hors d'elle la ferment d'abord. */
const COUCHE_AU_DESSUS = '[role="menu"], dialog[open]'

/**
 * Le tiroir du rail sous 768 px : « Menu » l'ouvre ; Échap, le voile ou un clic hors du rail le ferment et
 * rendent le focus au bouton. Un menu du rail est monté hors de lui (portail) : sans la garde, le clic sur
 * l'une de ses lignes fermait le tiroir sous lui. Une navigation le referme, la page choisie se montre.
 */
function useTiroirDuRail(chemin: string) {
  const [ouvert, setOuvert] = useState(false)
  const [cheminVu, setCheminVu] = useState(chemin)
  const bouton = useRef<HTMLButtonElement>(null)
  if (cheminVu !== chemin) {
    setCheminVu(chemin)
    setOuvert(false)
  }
  const fermer = useCallback(() => {
    if (document.querySelector(COUCHE_AU_DESSUS)) return
    setOuvert(false)
    bouton.current?.focus()
  }, [])
  return { ouvert, ouvrir: () => setOuvert(true), fermer, bouton }
}

export type RailApplicationProps = DonneesDuRail & { adresses: AdressesDuRail }

export function RailApplication({ entreprise, arbre: servi, equipes: equipesServies, handle, compte, email, administre, adresses, organisations, equipesDeLaPersonne: siennesServies }: RailApplicationProps) {
  const { chemin } = useHote()
  const tiroir = useTiroirDuRail(chemin)
  const { arbre, equipes, equipesDeLaPersonne, enPanne } = useArbreDuRail({ arbre: servi, equipes: equipesServies, equipesDeLaPersonne: siennesServies }, chemin)
  const idDuRail = useId()
  // À l'adresse que le rail marque courante : sous un ancien chemin, la ligne n'est connue qu'une fois le chemin actuel annoncé.
  useLigneCouranteEnVue(idDuRail, useAdresseCourante(adresses.pages))
  const lu = arbre.error === undefined && equipes.error === undefined ? { tree: arbre.data.tree, equipes: equipes.data } : null
  return (
    <>
      {/* Hors du rail, première rangée du bureau ; le design system ne l'affiche que sous 1 024 px. */}
      <IconButton ref={tiroir.bouton} label={RAIL.menu} className="oto-rail-toggle" aria-expanded={tiroir.ouvert} aria-controls={idDuRail} onClick={tiroir.ouvrir}>
        <AnimatedIcon as={List} size="sm" />
      </IconButton>
      <Rail id={idDuRail} open={tiroir.ouvert} onClose={tiroir.fermer}>
        <EntrepriseDuRail entreprise={entreprise} adresses={adresses} organisations={organisations} recherche={<RechercheDuRail compact arbre={lu} handle={handle} adresses={adresses} administre={administre} />} />
        <RailScroll>
          <ArbreDuRail arbre={arbre} equipes={equipes} handle={handle} prefixe={adresses.pages} enPanne={enPanne} administre={administre} equipesDeLaPersonne={equipesDeLaPersonne} />
        </RailScroll>
        <PiedDuRail compte={compte} email={email} handle={handle} entreprise={entreprise} adresses={adresses} administre={administre} />
        <PoigneeDuRail />
      </Rail>
    </>
  )
}
