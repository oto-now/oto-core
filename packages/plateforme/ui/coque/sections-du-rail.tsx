"use client"

// Porté d'oto-frontend (src/components/coque/rail-application.tsx, `SectionDuRail`) : une section par
// espace — son titre, son pli retenu par ce navigateur, son « + » —, puis son arbre, le Contexte en
// tête, chaque ligne avec son « ⋯ » et son « + » ; une seule création et un seul dialogue par geste
// pour toutes les lignes. Exporté seul pour une barre latérale d'ERP (ADR-008 point 7,
// AC-a8) : il navigue par le lien de l'hôte (`ContexteDeLHote`) et écrit par l'API du paquet.
// Changé : les sections sont celles de `sectionsDeLArbre` (P39) ; le « + » de Privé crée une page, un
// tableau ou une procédure, comme ailleurs (E05-S11, AC-34) ; le titre d'une section n'ouvre aucune page de
// section : il la plie, comme son chevron (E05-S13, AC-12). E05-S10 (partie b) : les
// branches ouvertes sont tenues ici, pour toutes les sections (AC-b2) ; une ligne se glisse-dépose sur une
// autre, ou « Déplacer » de son « ⋯ » (AC-b7). Retiré : sections de partages reçus, badges d'exécutions.
// E10-S01 : le « ⋯ » d'une ligne télécharge son contenu (`.md` ou `.csv` selon son genre), un Contexte compris, qui
// n'a que ce geste (AC-a5, AC-b6) ; un fichier lâché sur une ligne ouvre l'import sous elle (AC-a3, AC-b1).
import { useEffect, useId, useMemo } from "react"
import type { NodeKind, TreeNode } from "../../schemas"
import { ARBRE_VIDE, PERSO, sectionsDeLArbre, titresParChemin } from "../arbre/depuis-l-arbre"
import type { NoeudDArbre, SectionCle } from "../arbre/types"
import { Alert } from "../ds/react/primitives"
import { RailSection } from "../ds/react/rail"
import { RailTree, type RailTreeNode } from "../ds/react/rail-tree"
import { ARBRE_TRONQUE } from "../noeud/libelles"
import { LigneDuRail, versArbreDuRail } from "./arbre-du-rail"
import { useArbreAvecLesCreations, useMenuDeCreation, type CibleDeCreation, type MenuDeCreation } from "./creation-dans-le-rail"
import { GlisserDansLeRail, useDeplacementDansLeRail, type DeplacementDansLeRail } from "./deplacement-dans-le-rail"
import { aplatir } from "./freres"
import { useGestesDuRail, type GestesDuRail } from "./gestes-du-rail"
import { DeposerSurLeRail } from "./import-de-fichier"
import { SECTIONS_INVITEES } from "./libelles"
import { MenuDeLEquipe } from "./menu-de-l-equipe"
import { MenuDeToutLeMonde } from "./menu-de-tout-le-monde"
import { useAdresseCourante } from "./noeud-ouvert"
import type { EquipeDuRail } from "./types"
import { DeplierAuClic, useDepliageDuRail, type DepliageDuRail } from "./use-depliage-du-rail"
import { useRailFolds, type RailFolds } from "./use-rail-folds"

/** Où se range ce qu'on crée à la racine d'une section : le haut de l'arbre, le dossier de l'équipe, l'espace de la personne. */
function racineDe(section: SectionCle, handle: string | null): string | null {
  if (section.cle !== PERSO) return section.dossier ?? section.cle
  return handle === null ? null : `${PERSO}/${handle}`
}

/**
 * Le « ⋯ » d'une section : une équipe a le sien (ses personnes, et sa suppression pour qui administre) ; Tout le monde, ses
 * droits, pour qui administre seulement (28/10) ; Perso, aucun.
 */
function menuDeLaSection(section: SectionCle, administre: boolean, prefixe: string) {
  if (section.cle === "") return administre ? <MenuDeToutLeMonde nom={section.titre} /> : undefined
  // Les partages d'une équipe : pour qui administre, et pour ses membres quand l'hôte dit les équipes de la personne.
  return section.cle === PERSO ? undefined : <MenuDeLEquipe slug={section.cle} nom={section.titre} administre={administre} prefixe={prefixe} partages={administre || section.invite === false} />
}

/** La clé du pli d'une section dans ce navigateur : sa clé, « org » pour Tout le monde (dont la clé est vide). */
const cleDuPliDe = (section: SectionCle) => section.cle || "org"

/** Le pli de la section qui porte la ligne de cette adresse, celle que le rail marque courante ; `null` hors de l'arbre. */
function pliDeLAdresse(sections: readonly SectionCle[], prefixe: string, adresse: string): string | null {
  const porte = (noeuds: readonly NoeudDArbre[]): boolean => noeuds.some((noeud) => `${prefixe}${noeud.chemin}` === adresse || porte(noeud.enfants ?? []))
  const section = sections.find((une) => porte(une.noeuds))
  return section ? cleDuPliDe(section) : null
}

type SectionProps = {
  section: SectionCle
  handle: string | null
  prefixe: string
  plis: RailFolds
  creation: MenuDeCreation
  gestes: GestesDuRail
  depliage: DepliageDuRail
  deplacement: DeplacementDansLeRail
  /** Le genre de chaque nœud visible, par chemin : son téléchargement (E10-S01). */
  genres: ReadonlyMap<string, NodeKind>
  /** La personne administre l'organisation : le « ⋯ » d'une équipe propose aussi de la supprimer, Tout le monde a le sien. */
  administre: boolean
}

function SectionDuRail({ section, handle, prefixe, plis, creation, gestes, depliage, deplacement, genres, administre }: SectionProps) {
  const chemin = useAdresseCourante(prefixe)
  const idDeLArbre = useId()
  const cleDuPli = cleDuPliDe(section)
  const replie = plis.isFolded(cleDuPli)
  const racine = racineDe(section, handle)
  // Rien ne se crée à la racine d'une équipe dont on n'est pas membre : pas de « + » de section ; ceux des lignes restent.
  const alaRacine: CibleDeCreation | null = racine === null || section.invite ? null : { nom: section.titre, parent: racine }
  const itemsDeLaRacine = alaRacine === null ? undefined : creation.itemsPour(alaRacine)
  const lignes = versArbreDuRail(section.noeuds, { prefixe, chemin, section: section.titre, depliage })

  // Chaque ligne crée sous elle, Contexte compris (fiche D110 a) ; le titre de la section, à la racine de l'espace.
  const addItems = (ligne: RailTreeNode) => creation.itemsPour({ nom: ligne.label, parent: ligne.id, sousUneProcedure: genres.get(ligne.id) === "procedure" })
  // Le « ⋯ » d'une ligne qui se déplace (AC-b8) : « Déplacer », « Monter », « Descendre » (AC-b7, AC-b9), puis
  // « Dupliquer », le téléchargement et « Supprimer » (AC-b10, AC-b11, E10-S01). Plus de « Renommer » : le titre
  // s'écrit dans la page (AC-a1). Un Contexte n'a que « Télécharger en .md » (HN-E10S01-24) ; une ligne sans genre
  // connu, aucun « ⋯ ».
  const moreItems = (ligne: RailTreeNode) => {
    const cible = { chemin: ligne.id, nom: ligne.label, genre: genres.get(ligne.id) }
    if (!deplacement.arbre.mobile(ligne.id)) return cible.genre === undefined ? undefined : gestes.exportPour(cible)
    return [...deplacement.itemsPour(cible), ...gestes.itemsPour(cible)]
  }

  return (
    <>
      <RailSection
        label={section.titre}
        expanded={!replie}
        onToggle={() => plis.toggle(cleDuPli)}
        controls={idDeLArbre}
        addItems={itemsDeLaRacine}
        end={menuDeLaSection(section, administre, prefixe)}
        title={section.invite ? SECTIONS_INVITEES.invite(section.titre) : undefined}
      />
      {section.invite && <p className="oto-sr-only">{SECTIONS_INVITEES.invite(section.titre)}</p>}
      {/* La liste porte le nom de sa section, comme le navigateur d'arbre qu'elle remplace. */}
      <RailTree as={LigneDuRail} id={idDeLArbre} hidden={replie} aria-label={section.titre} nodes={lignes} addItems={addItems} moreItems={moreItems} />
    </>
  )
}

type ListeProps = Omit<SectionProps, "section" | "plis" | "creation" | "gestes" | "depliage" | "deplacement" | "genres"> & {
  sections: SectionCle[]
  arbre: TreeNode[]
  equipes: EquipeDuRail[]
  /** Un nœud créé, montré avant la relecture de l'arbre (AC-c2). */
  montrer: (noeud: TreeNode) => void
}

function ListeDesSections({ sections, arbre, equipes, handle, prefixe, montrer, administre }: ListeProps) {
  const chemin = useAdresseCourante(prefixe)
  const plis = useRailFolds()
  // La section de la page ouverte se déplie à chaque navigation, d'où qu'elle vienne (adresse ouverte, rechargement,
  // lien, retour arrière), comme ses ancêtres (`useDepliageDuRail`) : repliée, la ligne courante ne se voyait pas.
  // Repliée à la main ensuite, elle le reste jusqu'à la navigation suivante : l'effet ne suit que l'adresse et sa section.
  const pliCourant = pliDeLAdresse(sections, prefixe, chemin)
  const { unfold } = plis
  useEffect(() => {
    if (pliCourant !== null) unfold(pliCourant)
  }, [pliCourant, chemin, unfold])
  // Les chemins visibles, qu'une création n'essaie pas (AC-b3) ; relus avec l'arbre seulement.
  const pris = useMemo(() => new Set(titresParChemin(arbre).keys()), [arbre])
  const creation = useMenuDeCreation(prefixe, pris, montrer)
  const depliage = useDepliageDuRail(chemin, prefixe)
  const deplacement = useDeplacementDansLeRail({ arbre, equipes, prefixe, ouverts: depliage.ouverts })
  const gestes = useGestesDuRail({ prefixe, sousContenus: deplacement.arbre.sousContenus, precedente: deplacement.arbre.precedente })
  const genres = useMemo(() => new Map(aplatir(arbre).map((noeud) => [noeud.path, noeud.kind])), [arbre])
  const titres = useMemo(() => titresParChemin(arbre), [arbre])
  const deposer = (chemin: string, fichier: File) => creation.deposer({ nom: titres.get(chemin) ?? chemin, parent: chemin }, fichier)
  const idDesInvitees = useId()
  const invitees = sections.filter((section) => section.invite)
  const rendre = (section: SectionCle) => (
    <SectionDuRail
      key={cleDuPliDe(section)}
      section={section}
      handle={handle}
      prefixe={prefixe}
      plis={plis}
      creation={creation}
      gestes={gestes}
      depliage={depliage}
      deplacement={deplacement}
      genres={genres}
      administre={administre}
    />
  )
  return (
    <DeplierAuClic.Provider value={depliage.deplier}>
      <DeposerSurLeRail.Provider value={deposer}>
        <GlisserDansLeRail.Provider value={deplacement.glisser}>
          {sections.filter((section) => !section.invite).map(rendre)}
          {invitees.length > 0 && (
            // Un groupe nommé par son intertitre : ni pli, ni « + », ni survol ; il coiffe les sections, il n'en est pas une.
            <div role="group" aria-labelledby={idDesInvitees}>
              <p id={idDesInvitees} className="oto-rail-group">
                {SECTIONS_INVITEES.titre}
              </p>
              {invitees.map(rendre)}
            </div>
          )}
        </GlisserDansLeRail.Provider>
      </DeposerSurLeRail.Provider>
      {creation.retour}
      {gestes.retour}
      {deplacement.retour}
    </DeplierAuClic.Provider>
  )
}

export type SectionsDuRailProps = {
  /** L'arbre visible (`visibleTree`), les équipes (`listTeams`) et le `handle` de la personne (son profil). */
  arbre: TreeNode[]
  equipes: EquipeDuRail[]
  handle: string | null
  /** Le préfixe des pages de l'hôte (« /n/ ») : l'adresse d'un nœud est ce préfixe suivi de son chemin. */
  prefixe: string
  /** L'arbre coupé à 5 000 nœuds (`visibleTree`), dit sous les sections. */
  tronque?: boolean
  /** `isOrgAdmin` de l'identité : le « ⋯ » d'une équipe propose de la supprimer, Tout le monde règle ses droits ; absent, non. */
  administre?: boolean
  /** Les slugs des équipes de la personne : les autres équipes, après « Privé », sous « Partagé avec vous » ; absents, le rail d'avant. */
  equipesDeLaPersonne?: string[]
}

/** Les sections de l'arbre : Tout le monde, une par équipe, Perso ; chacune ouverte par son Contexte. */
export function SectionsDuRail({ arbre: servi, equipes, handle, prefixe, tronque = false, administre = false, equipesDeLaPersonne }: SectionsDuRailProps) {
  const { montre: arbre, ajouter } = useArbreAvecLesCreations(servi)
  const sections = sectionsDeLArbre(arbre, equipes, handle, equipesDeLaPersonne)
  // Un rail muet se lit comme un chargement sans fin (`first-team.tsx` d'oto-frontend) : une ligne le dit,
  // dans la classe des titres, qui lit les jetons du rail et s'efface quand il se réduit.
  if (sections.length === 0) return <p className="oto-rail-group">{ARBRE_VIDE}</p>
  return (
    <>
      <ListeDesSections sections={sections} arbre={arbre} equipes={equipes} handle={handle} prefixe={prefixe} montrer={ajouter} administre={administre} />
      {tronque && <Alert tone="review">{ARBRE_TRONQUE}</Alert>}
    </>
  )
}
