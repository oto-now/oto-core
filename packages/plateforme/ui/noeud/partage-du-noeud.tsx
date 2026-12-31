"use client"

// « Partager » (E05-S10, partie b, AC-b5), le panneau qu'ouvre « Partager · <espace> » de l'en-tête d'un
// nœud, à la façon de Notion : un champ pour ajouter une personne ou une équipe, la liste de ceux qui ont
// un accès propre, chacun avec son niveau dans un menu (« Accès complet », « Peut modifier », « Peut
// lire », « Retirer »), puis l'accès général (toute l'organisation, ADR-014). Les niveaux et les services ne
// changent pas (E05-S03) : ajouter ou changer part à `POST /api/platform/rules` (`setNodeRuleSchema`),
// retirer à `DELETE rules/<id>` ; le service décide (N6 : l'accès complet ne s'accorde que par un
// administrateur). Le mot « règle » ne s'écrit plus à l'écran. Sans lui, « Partager » ouvrait le tableau
// des règles d'E05-S03.
//
// Repris de `equipes/regles-du-noeud.tsx` et `ajout-de-regle.tsx` : les requêtes, la relecture, le focus
// replié quand la relecture emporte le contrôle (`replierLeFocusSur`). Changé : un champ qui cherche au lieu
// d'une liste, un menu natif par ligne (un `DropdownMenu` monté hors du popover le refermerait au clic,
// HN-E05S10b-4), l'accès par défaut « Peut lire » (HN-E05S10b-5).
//
// Partie d : l'accès général se change (`AccesParDefaut`, AC-b13, ADR-014) et « Partager sur le web » suit, pour
// qui a l'accès complet (`PartageSurLeWeb`, AC-d1, ADR-013) ; leurs annonces et leurs refus passent par les
// régions de ce panneau.
//
// #219, de haut en bas : « Accès par défaut » (toute l'organisation), un filet, « Partager avec » (le champ, l'équipe
// propriétaire et ses membres repliés sous son nom, puis les ajoutés), un filet, « Publier sur le web ». Deux intertitres
// petits et gris en casse de phrase (D4), les niveaux en petites pastilles de couleur (D7, `partage-visuel.tsx`).
//
// 2026-12-15 (décidé par JB) : sur une page d'équipe, les invités de l'équipe (`droits-d-acces.md` § Les invités d'une
// équipe), une personne ou une autre équipe qui lit tout le dossier sans en être membre, ont leur ligne héritée, à la
// suite des ajoutés : « Peut lire · invité de Ventes », lue seulement (le niveau se règle sur le dossier, ou par un accès
// propre ajouté ici). Un invité qui a aussi un accès propre à la page garde sa ligne, qui dit « Lit aussi toute l'équipe
// Ventes ». Toute l'organisation reste dans « Accès par défaut », qui montre déjà le niveau qu'elle hérite.
//
// 2026-12-18 (décidé par JB) : ajouter une équipe à un contenu de son propre Privé pose d'abord « Passer dans
// <équipe> ? » (`passage-au-partage.tsx`) ; « Partager depuis mon Privé » garde le partage d'avant.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ACCESS_LEVEL_NAMES, setNodeRuleSchema, type AccessLevelName, type NodeRulesView } from "../../schemas"
import { appelerPlateforme } from "../api/client"
import { messageDErreur, type MessagesDuGeste } from "../api/messages"
import { replierLeFocusSur } from "../components/focus"
import { Alert, Avatar, Button } from "../ds/react/primitives"
import type { SelectOption } from "../ds/react/select"
import type { SujetsDeRegle } from "../equipes/types"
import { useRafraichir } from "../hote/rafraichir"
import { PartageSurLeWeb } from "../public/partage-sur-le-web"
import { AccesParDefaut, LigneDeLEquipe } from "./acces-general"
import { ChampDAjoutDAcces, nomDuCandidat, type Candidat } from "./champ-d-ajout-d-acces"
import { NIVEAUX_D_ACCES, PARTAGE } from "./libelles"
import { MembresDeLEquipe, useNiveauxDesMembres, type NiveauxDesMembres } from "./niveau-d-un-membre"
import { ChoixDuNiveau, EtiquetteDeLigne, MarqueDuSujet, NiveauLu, optionDuNiveau, SectionDuPartage } from "./partage-visuel"
import { usePassageAuPartage, type PassageAuPartage } from "./passage-au-partage"

/**
 * L'ancre du panneau : l'intertitre « Partager avec », qui reçoit le focus quand la relecture emporte le contrôle
 * qui l'avait (une ligne retirée, son propre accès complet perdu). Une valeur fixe : une page ne monte
 * qu'un panneau.
 */
const ANCRE = "partage-du-noeud"

/** La valeur de « Retirer » dans le menu d'une ligne : aucun niveau ne s'écrit ainsi. */
const RETIRER = "retirer"

type Regle = NodeRulesView["rules"][number]

type TeamGuests = NonNullable<NodeRulesView["teamGuests"]>
type InviteLu = TeamGuests["guests"][number]

/** La clé d'un sujet de règle, celle d'une ligne d'accès comme celle d'un invité (une personne est `user`). */
const cleDuSujet = (kind: "user" | "team", id: string) => `${kind}:${id}`
const cleDeLInvite = (invite: InviteLu) => cleDuSujet(invite.kind === "person" ? "user" : "team", invite.id)

type Envoi = { methode: "POST" | "DELETE"; ressource: string; corps?: unknown }

type ProposerLePassage = ReturnType<typeof usePassageAuPartage>["proposer"]

/**
 * L'envoi d'un geste : la réponse lue, l'annonce ou le refus posé (dit par `refus`, les phrases propres au
 * geste, avant la table commune), la page relue ; `true` s'il a abouti.
 */
type Envoyer = (envoi: Envoi, annonce: string, refus?: MessagesDuGeste) => Promise<boolean>

/**
 * Le focus d'un contrôle que la relecture peut emporter (`accessibility-patterns.md § Après une action`) : à
 * son départ après un succès, il va à l'ancre ; un départ sans succès ne le déplace pas.
 */
function useRepliApresSucces<T extends HTMLElement>() {
  const geste = useRef<T>(null)
  const apresUnSuccesRef = useRef(false)
  useLayoutEffect(() => {
    const element = geste.current
    // L'objet de la ref, stable, et non sa valeur : le départ lit le succès tel qu'il est à ce moment.
    const succes = apresUnSuccesRef
    return () => {
      if (!succes.current) return
      replierLeFocusSur(ANCRE, element)
      // L'ancre peut naître dans le même rendu que ce départ : le focus l'y rejoint ensuite (M13a).
      queueMicrotask(() => replierLeFocusSur(ANCRE, null))
    }
  }, [])
  return { geste, apresUnSuccesRef }
}

/**
 * « Ajouter une personne ou une équipe » : le champ commun, qui pose ici la règle d'un nœud, en lecture. `proposer` : une
 * équipe ajoutée à un contenu de son Privé reçoit d'abord la question du passage (`passage-au-partage.tsx`), qui partage
 * ensuite, ou non ; le champ garde alors son texte.
 */
function AjoutDAcces({ chemin, candidats, envoyer, enCours, proposer }: { chemin: string; candidats: Candidat[]; envoyer: Envoyer; enCours: boolean; proposer: ProposerLePassage }) {
  const { geste, apresUnSuccesRef } = useRepliApresSucces<HTMLInputElement>()

  async function ajouter(candidat: Candidat) {
    const corps = setNodeRuleSchema.safeParse({ path: chemin, subject: { kind: candidat.kind, id: candidat.id }, level: "read" })
    if (!corps.success) return false
    const partager = async () => {
      apresUnSuccesRef.current = false
      const abouti = await envoyer({ methode: "POST", ressource: "rules", corps: corps.data }, PARTAGE.ajoute(nomDuCandidat(candidat)))
      apresUnSuccesRef.current = abouti
      return abouti
    }
    if (await proposer(candidat, partager)) return false
    return partager()
  }

  return <ChampDAjoutDAcces ref={geste} candidats={candidats} ajouter={ajouter} enCours={enCours} />
}

/** Les niveaux du menu d'une ligne : ceux que la personne peut accorder, et toujours celui de la ligne. */
function optionsDeNiveau(niveaux: readonly AccessLevelName[], courant: AccessLevelName): SelectOption[] {
  const proposes = ACCESS_LEVEL_NAMES.filter((niveau) => niveau === courant || niveaux.includes(niveau)).reverse()
  return [...proposes.map(optionDuNiveau), { value: RETIRER, label: PARTAGE.retirer }]
}

type LigneProps = {
  chemin: string
  regle: Regle
  gere: boolean
  niveaux: readonly AccessLevelName[]
  moi: string | null
  envoyer: Envoyer
  enCours: boolean
  /** L'équipe dont ce sujet est invité, s'il l'est : sa ligne dit qu'il lit aussi toute l'équipe. */
  inviteDe?: string
}

/** Le geste d'un choix du menu d'une ligne : retirer, ou poser le niveau choisi ; `null` pour une valeur inconnue. */
function envoiDuChoix(chemin: string, regle: Regle, valeur: string): { envoi: Envoi; niveau: AccessLevelName | null } | null {
  if (valeur === RETIRER) return { envoi: { methode: "DELETE", ressource: `rules/${regle.id}` }, niveau: null }
  const corps = setNodeRuleSchema.safeParse({ path: chemin, subject: { kind: regle.subject.kind, id: regle.subject.id }, level: valeur })
  return corps.success ? { envoi: { methode: "POST", ressource: "rules", corps: corps.data }, niveau: corps.data.level } : null
}

/** Une ligne : l'équipe ou la personne, puis son niveau, dans un menu pour qui gère, en texte sinon. */
function LigneDAcces({ chemin, regle, gere, niveaux, moi, envoyer, enCours, inviteDe }: LigneProps) {
  const { geste, apresUnSuccesRef } = useRepliApresSucces<HTMLDivElement>()
  // Le choix se montre tout de suite ; la relecture ou un refus le ramènent au niveau servi.
  const [choisi, setChoisi] = useState<string>(regle.level)
  const [servi, setServi] = useState(regle.level)
  if (servi !== regle.level) {
    setServi(regle.level)
    setChoisi(regle.level)
  }
  const equipe = regle.subject.kind === "team"
  const nom = equipe ? PARTAGE.equipe(regle.subject.name) : regle.subject.name
  const vous = regle.subject.kind === "user" && regle.subject.id === moi

  async function changer(valeur: string) {
    const choix = envoiDuChoix(chemin, regle, valeur)
    if (!choix) return
    setChoisi(valeur)
    apresUnSuccesRef.current = false
    const annonce = choix.niveau === null ? PARTAGE.retire(nom) : PARTAGE.change(nom, NIVEAUX_D_ACCES[choix.niveau])
    if (await envoyer(choix.envoi, annonce)) {
      apresUnSuccesRef.current = true
      return
    }
    setChoisi(regle.level)
  }

  return (
    <li className="oto-pop-row">
      {equipe ? <MarqueDuSujet portee="equipe" /> : <Avatar name={regle.subject.name} size="md" self={vous} aria-hidden="true" />}
      <span className="oto-share-name">
        {nom}
        {vous && <EtiquetteDeLigne>{PARTAGE.vous}</EtiquetteDeLigne>}
        {inviteDe && <span className="oto-caption">{PARTAGE.litAussi(inviteDe)}</span>}
      </span>
      {gere ? (
        <ChoixDuNiveau ref={geste} valeur={choisi} servi={regle.level} aria-label={PARTAGE.accesDe(nom)} options={optionsDeNiveau(niveaux, regle.level)} onChange={(evenement) => void changer(evenement.target.value)} disabled={enCours} />
      ) : (
        <NiveauLu niveau={regle.level} />
      )}
    </li>
  )
}

/** Un invité de l'équipe propriétaire sans accès propre à la page : son niveau hérité du dossier, lu seulement. */
function LigneDInvite({ invite, equipe }: { invite: InviteLu; equipe: string }) {
  const nom = invite.kind === "team" ? PARTAGE.equipe(invite.name) : invite.name
  return (
    <li className="oto-pop-row">
      {invite.kind === "team" ? <MarqueDuSujet portee="equipe" /> : <Avatar name={invite.name} size="md" aria-hidden="true" />}
      <span className="oto-share-name">{nom}</span>
      <span className="flex items-center gap-1">
        <NiveauLu niveau={invite.here} />
        <span className="oto-caption">· {PARTAGE.inviteDe(equipe)}</span>
      </span>
    </li>
  )
}

type ListeProps = Omit<LigneProps, "regle" | "inviteDe"> & { regles: readonly Regle[]; equipe: ReactNode; invites: TeamGuests | null; herites: readonly InviteLu[] }

/** « Partager avec » : l'équipe propriétaire en tête, puis les ajoutés, puis les invités hérités ; rien quand il n'y a personne. */
function ListeDesAcces({ regles, equipe, invites, herites, ...ligne }: ListeProps) {
  if (regles.length === 0 && !equipe && herites.length === 0) return null
  const invitesPropres = new Set(invites?.guests.filter((invite) => invite.kind !== "organisation").map(cleDeLInvite) ?? [])
  return (
    <ul aria-labelledby={ANCRE} className="oto-share-list">
      {equipe}
      {regles.map((regle) => (
        <LigneDAcces key={regle.id} regle={regle} {...ligne} inviteDe={invites && invitesPropres.has(cleDuSujet(regle.subject.kind, regle.subject.id)) ? invites.team.name : undefined} />
      ))}
      {invites &&
        herites.map((invite) => (
          <LigneDInvite key={cleDeLInvite(invite)} invite={invite} equipe={invites.team.name} />
        ))}
    </ul>
  )
}

/** Une lecture des niveaux en échec, à la place de l'équipe : dite avec « Réessayer », qui la rejoue. */
function NiveauxIllisibles({ niveaux }: { niveaux: NiveauxDesMembres }) {
  if (niveaux.lecture.etat !== "erreur") return null
  return (
    <Alert
      tone="fail"
      title={PARTAGE.niveauxIllisibles(niveaux.lecture.message)}
      actions={
        <Button variant="secondary" size="sm" onClick={niveaux.relire}>
          {PARTAGE.reessayer}
        </Button>
      }
    />
  )
}

/** Les équipes puis les personnes qui n'ont pas encore d'accès propre. */
function candidatsDe(sujets: SujetsDeRegle, regles: readonly Regle[]): Candidat[] {
  const deja = new Set(regles.map((regle) => `${regle.subject.kind}:${regle.subject.id}`))
  const tous: Candidat[] = [...sujets.equipes.map((equipe) => ({ kind: "team" as const, ...equipe })), ...sujets.personnes.map((personne) => ({ kind: "user" as const, ...personne }))]
  return tous.filter((candidat) => !deja.has(`${candidat.kind}:${candidat.id}`))
}

export type PartageDuNoeudProps = {
  noeud: NodeRulesView
  sujets: SujetsDeRegle
  /** L'accès complet ne s'accorde que par un administrateur (N6) : sans lui, il n'est pas proposé. */
  gestionAccordable: boolean
  /** L'identifiant de qui regarde : sa ligne dit « (vous) ». */
  moi: string | null
  nomOrganisation: string
  /** Faux pour la racine (« Droits de Tout le monde… ») : elle ne se partage pas sur le web, le panneau n'en montre que les droits. */
  surLeWeb?: boolean
  /**
   * Les dossiers des équipes et le préfixe des pages : partager un contenu de son Privé avec une équipe propose d'abord
   * d'y passer (décidé par JB le 18/12/2026). Absent, l'équipe s'ajoute sans question.
   */
  passage?: PassageAuPartage
}

export function PartageDuNoeud({ noeud, sujets, gestionAccordable, moi, nomOrganisation, surLeWeb = true, passage }: PartageDuNoeudProps) {
  const rafraichir = useRafraichir()
  const question = usePassageAuPartage(noeud, moi, passage)
  const [annonce, setAnnonce] = useState("")
  const [erreur, setErreur] = useState("")
  const [enCours, setEnCours] = useState(false)
  const gere = noeud.viewerLevel === 3
  // Les membres et le niveau de l'équipe, lus à l'ouverture du panneau et relus quand les règles servies, accès de
  // l'organisation compris, changent (1.4.12, 1.4.13) ; pour qui lit aussi : la ligne de l'équipe montre son niveau.
  const cle = [...noeud.rules.map((regle) => `${regle.id}:${regle.level}`), `org:${noeud.general?.level ?? ""}`].join(",")
  const lusDesMembres = useNiveauxDesMembres(noeud.path, cle)
  const vue = lusDesMembres.lecture.etat === "pret" ? lusDesMembres.lecture.vue : null
  const membres = (vue?.people ?? []).filter((membre) => membre.ruleId === null)
  // La règle de l'équipe propriétaire se règle sur sa ligne, en tête de « Partager avec », pas parmi les ajoutés.
  const ajoutes = noeud.rules.filter((regle) => !(regle.subject.kind === "team" && regle.subject.id === noeud.owner.teamId))
  // « Aucun accès » (1.4.12) : la personne ou l'équipe ne voit plus ce contenu ni ce qu'il range, à l'écran comme par le MCP ;
  // l'accès complet reste réservé à l'administrateur (N6).
  // Les invités de l'équipe propriétaire, sur ses pages, pas sur son dossier (leurs règles y sont les ajoutés) ; toute
  // l'organisation reste dans « Accès par défaut ». Hérités : ceux qui n'ont pas d'accès propre à la page et la lisent.
  const invites = vue?.teamGuests && vue.teamGuests.team.folder !== noeud.path ? vue.teamGuests : null
  const propres = new Set(noeud.rules.map((regle) => cleDuSujet(regle.subject.kind, regle.subject.id)))
  const herites = (invites?.guests ?? []).filter((invite) => invite.kind !== "organisation" && invite.here !== "none" && !propres.has(cleDeLInvite(invite)))
  const niveaux = gestionAccordable ? ACCESS_LEVEL_NAMES : ACCESS_LEVEL_NAMES.filter((niveau) => niveau !== "manage")

  const envoyer: Envoyer = async ({ methode, ressource, corps }, succes, refus) => {
    setErreur("")
    setAnnonce("")
    setEnCours(true)
    const reponse = await appelerPlateforme({ methode, ressource, corps })
    setEnCours(false)
    if (reponse.erreur) {
      setErreur(messageDErreur(reponse.erreur, refus))
      return false
    }
    setAnnonce(succes)
    rafraichir()
    return true
  }

  const equipeLue = vue ? (vue.team ?? null) : lusDesMembres.lecture.etat === "erreur" ? null : undefined
  const acces = { noeud, organisation: vue?.organisation ?? undefined, gere, gestionAccordable, envoyer, enCours }
  const ligneDeLEquipe =
    noeud.owner.kind === "team" ? (
      <LigneDeLEquipe
        {...acces}
        equipe={equipeLue}
        nombreDeMembres={membres.length}
        membres={<MembresDeLEquipe membres={membres} equipe={noeud.owner.teamName ?? ""} chemin={noeud.path} gere={gere} moi={moi} niveauDeLEquipe={vue?.team?.level} gestionAccordable={gestionAccordable} envoyer={envoyer} enCours={enCours} />}
      />
    ) : null
  const web = gere && surLeWeb
  // Pour qui lit seulement, sans équipe ni ajouté (Privé, Tout le monde), « Partager avec » n'aurait que son intertitre.
  const avec = gere || ligneDeLEquipe !== null || ajoutes.length > 0 || herites.length > 0 || lusDesMembres.lecture.etat === "erreur"

  return (
    <div className="oto-share-panel">
      <SectionDuPartage id={`${ANCRE}-defaut`} titre={PARTAGE.parDefaut}>
        <AccesParDefaut {...acces} nomOrganisation={nomOrganisation} />
      </SectionDuPartage>
      {avec && (
        <>
          <hr className="oto-separator" data-orientation="horizontal" />
          <SectionDuPartage id={ANCRE} titre={PARTAGE.partagerAvec}>
            {gere && <AjoutDAcces chemin={noeud.path} candidats={candidatsDe(sujets, noeud.rules)} envoyer={envoyer} enCours={enCours} proposer={question.proposer} />}
            {question.dialogue}
            <ListeDesAcces regles={ajoutes} equipe={ligneDeLEquipe} invites={invites} herites={herites} chemin={noeud.path} gere={gere} niveaux={niveaux} moi={moi} envoyer={envoyer} enCours={enCours} />
            <NiveauxIllisibles niveaux={lusDesMembres} />
          </SectionDuPartage>
        </>
      )}
      {/* Partie d (ADR-013) : réservé à l'accès complet, comme le service le décide (AC-d1), jamais sur une racine. */}
      {web && (
        <>
          <hr className="oto-separator" data-orientation="horizontal" />
          <PartageSurLeWeb chemin={noeud.path} annoncer={setAnnonce} signaler={setErreur} />
        </>
      )}
      {!gere && <p className="oto-caption">{PARTAGE.reserve}</p>}
      <div role="status" className="oto-caption">
        {annonce}
      </div>
      {erreur && (
        <p role="alert" className="oto-caption">
          {erreur}
        </p>
      )}
    </div>
  )
}
