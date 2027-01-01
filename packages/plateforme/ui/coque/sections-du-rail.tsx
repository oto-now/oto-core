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
// 28/12/2026 (décidé par JB) : les favoris de la personne ouvrent les sections, et un contenu qui en a d'autres dessous
// peut s'afficher seul (`dossier-seul.tsx`), les sections et les favoris cachés.
import { useId, useMemo } from "react"
import type { TreeNode } from "../../schemas"
import { ARBRE_VIDE, PERSO, sectionsDeLArbre, titresParChemin } from "../arbre/depuis-l-arbre"
import type { NoeudDArbre, SectionCle } from "../arbre/types"
import { Alert } from "../ds/react/primitives"
import { RailSection } from "../ds/react/rail"
import type { MenuItem } from "../ds/react/overlays"
import { RailTree, type RailTreeNode } from "../ds/react/rail-tree"
import { useHote } from "../hote/navigation"
import { ARBRE_TRONQUE } from "../noeud/libelles"
import { LigneDuRail, versArbreDuRail } from "./arbre-du-rail"
import { useArbreAvecLesCreations, useMenuDeCreation, type CibleDeCreation, type MenuDeCreation } from "./creation-dans-le-rail"
import { GlisserDansLeRail, useDeplacementDansLeRail } from "./deplacement-dans-le-rail"
import { BarreDuDossier, useDossierSeul } from "./dossier-seul"
import { useAnnonceDesFavoris, useFavoris, useGesteDeFavori } from "./favoris"
import { FavorisDuRail, itemsDuFavori } from "./favoris-du-rail"
import { aplatir } from "./freres"
import { useGestesDuRail } from "./gestes-du-rail"
import { DeposerSurLeRail } from "./fichier-lache"
import { DOSSIER_SEUL, SECTIONS_INVITEES } from "./libelles"
import { useLigneCouranteEnVue } from "./ligne-courante-en-vue"
import { lignesDesSections, type LigneDeLArbre } from "./lignes"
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

/** Où se trouve la ligne de cette adresse : le pli de sa section et les lignes au-dessus d'elle ; hors de l'arbre montré, ni l'un ni les autres. */
function lieuDeLAdresse(sections: readonly SectionCle[], prefixe: string, adresse: string): { pli: string | null; ancetres: string[] } {
  const dessus = (noeuds: readonly NoeudDArbre[]): string[] | null => {
    for (const noeud of noeuds) {
      if (`${prefixe}${noeud.chemin}` === adresse) return []
      const dessous = dessus(noeud.enfants ?? [])
      if (dessous) return [noeud.chemin, ...dessous]
    }
    return null
  }
  for (const section of sections) {
    const ancetres = dessus(section.noeuds)
    if (ancetres) return { pli: cleDuPliDe(section), ancetres }
  }
  return { pli: null, ancetres: [] }
}

/** Le « + » et le « ⋯ » de chaque ligne, les mêmes dans une section et dans un dossier affiché seul. */
type MenusDesLignes = {
  addItems: (ligne: RailTreeNode) => MenuItem[] | undefined
  moreItems: (ligne: RailTreeNode) => MenuItem[] | undefined
}

type SectionProps = {
  section: SectionCle
  handle: string | null
  prefixe: string
  plis: RailFolds
  creation: MenuDeCreation
  menus: MenusDesLignes
  depliage: DepliageDuRail
  /** La personne administre l'organisation : le « ⋯ » d'une équipe propose aussi de la supprimer, Tout le monde a le sien. */
  administre: boolean
}

function SectionDuRail({ section, handle, prefixe, plis, creation, menus, depliage, administre }: SectionProps) {
  const chemin = useAdresseCourante(prefixe)
  const idDeLArbre = useId()
  const cleDuPli = cleDuPliDe(section)
  const replie = plis.isFolded(cleDuPli)
  const racine = racineDe(section, handle)
  // Rien ne se crée à la racine d'une équipe dont on n'est pas membre : pas de « + » de section ; ceux des lignes restent.
  const alaRacine: CibleDeCreation | null = racine === null || section.invite ? null : { nom: section.titre, parent: racine }
  const itemsDeLaRacine = alaRacine === null ? undefined : creation.itemsPour(alaRacine)
  const lignes = versArbreDuRail(section.noeuds, { prefixe, chemin, section: section.titre, depliage })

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
      <RailTree as={LigneDuRail} id={idDeLArbre} hidden={replie} aria-label={section.titre} nodes={lignes} {...menus} />
    </>
  )
}

type ListeProps = Omit<SectionProps, "section" | "plis" | "creation" | "menus" | "depliage"> & {
  sections: SectionCle[]
  arbre: TreeNode[]
  equipes: EquipeDuRail[]
  /** Un nœud créé, montré avant la relecture de l'arbre (AC-c2). */
  montrer: (noeud: TreeNode) => void
  /** Les lignes des sections, et les favoris que sert l'arbre (absents : ni favoris, ni « Ajouter aux favoris »). */
  lignes: LigneDeLArbre[]
  favoris?: string[]
}

function ListeDesSections({ sections, arbre, equipes, handle, prefixe, montrer, administre, lignes, favoris: servis }: ListeProps) {
  const chemin = useAdresseCourante(prefixe)
  // L'adresse de l'hôte dit la navigation ; l'adresse courante, le chemin actuel de la page, qu'un renommage change sur place.
  const { chemin: page } = useHote()
  const lieu = useMemo(() => lieuDeLAdresse(sections, prefixe, chemin), [sections, prefixe, chemin])
  const plis = useRailFolds(page, lieu.pli)
  useLigneCouranteEnVue(chemin, lieu.pli !== null)
  // Les chemins visibles, qu'une création n'essaie pas (AC-b3) ; relus avec l'arbre seulement.
  const pris = useMemo(() => new Set(titresParChemin(arbre).keys()), [arbre])
  const depliage = useDepliageDuRail({ page, ancetres: lieu.ancetres, arbre, prefixe })
  const deplacement = useDeplacementDansLeRail({ arbre, equipes, prefixe, ouverts: depliage.ouverts })
  const gestes = useGestesDuRail({ prefixe, sousContenus: deplacement.arbre.sousContenus, precedente: deplacement.arbre.precedente })
  // Un import fait retire le message d'une copie : deux messages se recouvriraient.
  const creation = useMenuDeCreation(prefixe, pris, montrer, gestes.oublierLeMessage)
  const genres = useMemo(() => new Map(aplatir(arbre).map((noeud) => [noeud.path, noeud.kind])), [arbre])
  const titres = useMemo(() => titresParChemin(arbre), [arbre])
  const deposer = (chemin: string, fichier: File) => creation.deposer({ nom: titres.get(chemin) ?? chemin, parent: chemin }, fichier)
  const favoris = useFavoris()?.favoris ?? servis ?? []
  const geste = useGesteDeFavori()
  const garder = servis === undefined ? undefined : geste.garder
  const dossier = useDossierSeul(arbre, prefixe)
  const seule = lignes.find((ligne) => ligne.chemin === dossier.chemin)
  /** La section et les ancêtres d'une ligne dépliés, pour qu'elle puisse prendre le focus. */
  const deplierJusqua = (depuis: LigneDeLArbre) => {
    const { pli, ancetres } = lieuDeLAdresse(sections, prefixe, `${prefixe}${depuis.chemin}`)
    if (pli !== null) plis.unfold(pli)
    for (const ancetre of ancetres) depliage.basculer(ancetre, true)
  }
  /** Tout le rail, la ligne du dossier dépliée jusqu'à elle : elle reprend le focus. */
  const toutAfficher = (depuis: LigneDeLArbre) => {
    deplierJusqua(depuis)
    dossier.toutAfficher()
  }
  const favorisMontres = favoris.flatMap((garde) => lignes.find((ligne) => ligne.chemin === garde) ?? [])
  const retirer = (ligne: LigneDeLArbre) => {
    // Le dernier emporte la section : sa ligne de l'arbre prend le focus.
    if (favorisMontres.length === 1) deplierJusqua(ligne)
    void geste.garder({ chemin: ligne.chemin, nom: ligne.titre }, false)
  }
  const menus: MenusDesLignes = {
    // Chaque ligne crée sous elle, Contexte compris (fiche D110 a) ; le titre de la section, à la racine de l'espace.
    addItems: (ligne) => creation.itemsPour({ nom: ligne.label, parent: ligne.id, sousUneProcedure: genres.get(ligne.id) === "procedure" }),
    // Le « ⋯ » d'une ligne : ses favoris et « N'afficher que ce dossier », puis, si elle se déplace (AC-b8), « Déplacer »,
    // « Monter », « Descendre » (AC-b7, AC-b9), « Dupliquer », le téléchargement et « Supprimer » (AC-b10, AC-b11,
    // E10-S01). Plus de « Renommer » : le titre s'écrit dans la page (AC-a1). Un Contexte n'a, de ces gestes, que
    // « Télécharger en .md » (HN-E10S01-24) ; une ligne sans genre connu, aucun « ⋯ ».
    moreItems: (ligne) => {
      const cible = { chemin: ligne.id, nom: ligne.label, genre: genres.get(ligne.id) }
      const mobile = deplacement.arbre.mobile(ligne.id)
      if (!mobile && cible.genre === undefined) return undefined
      const enTete = itemsDuFavori({
        favori: favoris.includes(ligne.id),
        garder: garder && ((favori) => void garder(cible, favori)),
        isoler: ligne.children?.length ? () => dossier.isoler(ligne.id) : undefined,
      })
      const suite = mobile ? [...deplacement.itemsPour(cible), ...gestes.itemsPour(cible)] : gestes.exportPour(cible)
      return enTete.length > 0 ? [...enTete, { separator: true }, ...suite] : suite
    },
  }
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
      menus={menus}
      depliage={depliage}
      administre={administre}
    />
  )
  const toutesLesSections = (
    <>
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
    </>
  )
  return (
    <DeplierAuClic.Provider value={depliage.deplier}>
      {seule ? (
        <BarreDuDossier key={seule.chemin} ligne={seule} prefixe={prefixe} addItems={menus.addItems({ id: seule.chemin, label: seule.titre })} toutAfficher={() => toutAfficher(seule)} prendreLeFocus={dossier.parGeste} />
      ) : (
        <FavorisDuRail lignes={favorisMontres} prefixe={prefixe} retirer={retirer} isoler={dossier.isoler} />
      )}
      <DeposerSurLeRail.Provider value={deposer}>
        <GlisserDansLeRail.Provider value={deplacement.glisser}>
          {seule ? <RailTree as={LigneDuRail} aria-label={seule.titre} nodes={versArbreDuRail(seule.noeud.enfants ?? [], { prefixe, chemin, section: seule.section, depliage })} {...menus} /> : toutesLesSections}
        </GlisserDansLeRail.Provider>
      </DeposerSurLeRail.Provider>
      <p role="status" className="oto-sr-only">
        {seule && dossier.parGeste ? DOSSIER_SEUL.annonce(seule.titre) : geste.annonce}
      </p>
      {geste.refus && <Alert tone="fail">{geste.refus}</Alert>}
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
  /** Les chemins des favoris de la personne (`favorites` de `visibleTree`) ; absents, ni favoris ni « Ajouter aux favoris ». */
  favoris?: string[]
  /** `isOrgAdmin` de l'identité : le « ⋯ » d'une équipe propose de la supprimer, Tout le monde règle ses droits ; absent, non. */
  administre?: boolean
  /** Les slugs des équipes de la personne : les autres équipes, après « Privé », sous « Partagé avec vous » ; absents, le rail d'avant. */
  equipesDeLaPersonne?: string[]
}

/** Les sections de l'arbre : Tout le monde, une par équipe, Perso ; chacune ouverte par son Contexte. */
export function SectionsDuRail({ arbre: servi, equipes, handle, prefixe, tronque = false, administre = false, equipesDeLaPersonne, favoris }: SectionsDuRailProps) {
  const { montre: arbre, ajouter } = useArbreAvecLesCreations(servi)
  const sections = useMemo(() => sectionsDeLArbre(arbre, equipes, handle, equipesDeLaPersonne), [arbre, equipes, handle, equipesDeLaPersonne])
  const lignes = useMemo(() => lignesDesSections(sections), [sections])
  const chemins = useMemo(() => new Set(lignes.map((ligne) => ligne.chemin)), [lignes])
  useAnnonceDesFavoris(favoris, chemins)
  // Un rail muet se lit comme un chargement sans fin (`first-team.tsx` d'oto-frontend) : une ligne le dit,
  // dans la classe des titres, qui lit les jetons du rail et s'efface quand il se réduit.
  if (sections.length === 0) return <p className="oto-rail-group">{ARBRE_VIDE}</p>
  return (
    <>
      <ListeDesSections sections={sections} arbre={arbre} equipes={equipes} handle={handle} prefixe={prefixe} montrer={ajouter} administre={administre} lignes={lignes} favoris={favoris} />
      {tronque && <Alert tone="review">{ARBRE_TRONQUE}</Alert>}
    </>
  )
}
