"use client"

// Ce qu'un déplacement change pour qui voit le contenu (E05-S10, partie b2, AC-b7) : l'aperçu du service
// (`GET /api/platform/nodes/impact`, `moveImpact` : chaque membre, son niveau avant et après, et le
// propriétaire), lu avant l'envoi ; sans changement, le déplacement part sans question ; sinon un
// `ConfirmDialog` nomme ceux qui gagnent, perdent ou changent d'accès, avec les mots de « Partager ». Sans
// lui, la confirmation ne voyait que l'espace du chemin (HN-E05S10b-9) : une page rangée sous une page aux
// accès propres, dans le même espace, partait sans rien dire.
// Le passage dans l'espace de la destination (décidé par JB le 17/12/2026) : vers le dossier d'une équipe ou de Tout le
// monde dont le contenu n'a pas l'espace, l'aperçu le propose (`impact.pass`) ; la question devient « Passer dans … ? »,
// qui dit qui le verra et ses sous-pages qui le suivent, avec trois choix : passer, le laisser dans son espace, annuler.
import { ACCESS_LEVEL_NAMES, moveImpactQuerySchema, type AccessChange, type MoveImpact, type MoveSpace, type SpacePass } from "../../schemas"
import { appelerPlateforme } from "../api/client"
import { messageDErreur } from "../api/messages"
import { ConfirmDialog } from "../ds/react/confirm-dialog"
import { Button } from "../ds/react/primitives"
import type { RefusDuDeplacement } from "../noeud/deplacement-du-noeud"
import { CHANGEMENT_D_ESPACE, NIVEAUX_D_ACCES } from "../noeud/libelles"
import { DEPLACEMENT_RAIL } from "./libelles"

/**
 * L'aperçu d'un déplacement, ou son refus dit ; `disparu` : le nœud ou sa destination ne sont plus visibles
 * (`not_found`), le rail se relit.
 */
export async function lireLImpact(chemin: string, nouveauChemin: string): Promise<{ impact: MoveImpact } | RefusDuDeplacement> {
  const requete = moveImpactQuerySchema.safeParse({ path: chemin, new_path: nouveauChemin })
  if (!requete.success) return { message: messageDErreur({ code: "invalid_arguments", statut: 400 }), disparu: false }
  const parametres = new URLSearchParams(requete.data)
  const reponse = await appelerPlateforme<MoveImpact>({ methode: "GET", ressource: `nodes/impact?${parametres}` })
  if (!reponse.erreur) return { impact: reponse.data }
  return { message: messageDErreur(reponse.erreur, DEPLACEMENT_RAIL.refusDeLImpact), disparu: reponse.erreur.code === "not_found" }
}

/** « Ada, Léo et 3 autres » : les membres listés (20 au plus), puis ceux que le total ajoute. */
function noms(membres: readonly AccessChange[], total: number, decrire: (membre: AccessChange) => string): string {
  const reste = total - membres.length
  const liste = membres.map(decrire).join(", ")
  return reste > 0 ? DEPLACEMENT_RAIL.etAutres(liste, reste) : liste
}

const niveau = (valeur: AccessChange["before"]) => NIVEAUX_D_ACCES[ACCESS_LEVEL_NAMES[valeur]]

const passage = ({ before, after }: AccessChange) => `${niveau(before)} → ${niveau(after)}`

/** Un accès gagné ou perdu sur des contenus rangés dessous, le niveau du contenu lui-même restant ou changeant autrement. */
const dessous = (membre: AccessChange) => `${membre.name} (${membre.before === membre.after ? "" : `${passage(membre)} ; `}${DEPLACEMENT_RAIL.dessous})`

/** Qui gagne, perd ou change d'accès, une phrase chacun ; aucune quand personne ne change. Sert aussi « Transformer en équipe… ». */
export function phrasesDesAcces({ gained, lost, changed, totals }: Pick<MoveImpact, "gained" | "lost" | "changed" | "totals">): string[] {
  const gagne = (membre: AccessChange) => (membre.before === 0 && membre.after > 0 ? `${membre.name} (${niveau(membre.after)})` : dessous(membre))
  const perd = (membre: AccessChange) => (membre.before > 0 && membre.after === 0 ? membre.name : dessous(membre))
  const change = (membre: AccessChange) => (membre.before === membre.after ? dessous(membre) : `${membre.name} (${passage(membre)})`)
  return [
    ...(totals.gained > 0 ? [DEPLACEMENT_RAIL.gagnent(noms(gained, totals.gained, gagne))] : []),
    ...(totals.lost > 0 ? [DEPLACEMENT_RAIL.perdent(noms(lost, totals.lost, perd))] : []),
    ...(totals.changed > 0 ? [DEPLACEMENT_RAIL.changent(noms(changed, totals.changed, change))] : []),
  ]
}

/** Les phrases de l'aperçu d'un déplacement ; le propriétaire seul, quand personne ne change. */
function phrasesDeLImpact(impact: MoveImpact): string[] {
  const phrases = phrasesDesAcces(impact)
  return phrases.length > 0 ? phrases : [DEPLACEMENT_RAIL.proprietaireSeul]
}

function PhrasesDeLImpact({ impact }: { impact: MoveImpact }) {
  return phrasesDeLImpact(impact).map((phrase) => <p key={phrase}>{phrase}</p>)
}

/** Un déplacement demandé, avec son aperçu : le nœud, son nom, ses sous-contenus, les espaces quitté et d'arrivée. */
export type DemandeConfirmee = { nom: string; sousContenus: number; impact: MoveImpact }

/** `confirmer` : le déplacement envoyé, le contenu gardant son espace (`keep`) ou prenant celui de sa destination. */
type ConfirmationProps = { demande: DemandeConfirmee; enCours: boolean; confirmer: (espace: MoveSpace) => void; renoncer: () => void }

const nomDeLEspace = (pass: SpacePass) => (pass.space === "all" ? DEPLACEMENT_RAIL.toutLeMonde : pass.name)

/**
 * La question du passage : qui le verra et ce qui suit, son refus s'il en a un, puis ce que change le déplacement sans passer.
 * À la largeur d'un `Dialog` (`md`, 520 px) : ses trois boutons, dont un qui nomme l'espace, ne tenaient pas dans les 400 px de `sm`.
 */
function QuestionDuPassage({ demande, pass, enCours, confirmer, renoncer }: Omit<ConfirmationProps, "confirmer"> & { pass: SpacePass; confirmer: (espace: MoveSpace) => void }) {
  const espace = nomDeLEspace(pass)
  const { impact } = demande
  const sansPasser = impact.totals.gained + impact.totals.lost + impact.totals.changed > 0
  const pied = (
    <>
      <Button variant="secondary" onClick={renoncer}>
        {DEPLACEMENT_RAIL.annuler}
      </Button>
      <Button variant="secondary" onClick={() => confirmer("keep")} disabled={enCours}>
        {impact.before.space === "private" ? DEPLACEMENT_RAIL.laisserPrivee : DEPLACEMENT_RAIL.garderSonEspace}
      </Button>
      <Button variant="primary" onClick={() => confirmer("destination")} disabled={enCours || pass.blocked !== null} aria-busy={enCours}>
        {DEPLACEMENT_RAIL.passerDans(espace)}
      </Button>
    </>
  )
  return (
    <ConfirmDialog open title={DEPLACEMENT_RAIL.passer(espace)} size="md" onCancel={renoncer} footer={pied}>
      {pass.blocked === null && <p>{CHANGEMENT_D_ESPACE.apercu(pass.viewers, pass.heirs)}</p>}
      {pass.blocked === "owner" && <p>{DEPLACEMENT_RAIL.passageRefuse.owner}</p>}
      {pass.blocked === "heirs" && <p>{DEPLACEMENT_RAIL.passageRefuse.heirs}</p>}
      {pass.blocked === "destination" && <p>{DEPLACEMENT_RAIL.passageRefuse.destination(espace)}</p>}
      {sansPasser && (
        <>
          <p>{DEPLACEMENT_RAIL.sansPasser}</p>
          <PhrasesDeLImpact impact={impact} />
        </>
      )}
    </ConfirmDialog>
  )
}

/**
 * La confirmation d'un déplacement (AC-b7) : le passage proposé quand l'aperçu en porte un ; sinon ce qui change, puis
 * « Déplacer » ou « Annuler ».
 */
export function ConfirmationDuDeplacement({ demande, enCours, confirmer, renoncer }: ConfirmationProps) {
  if (demande.impact.pass) return <QuestionDuPassage demande={demande} pass={demande.impact.pass} enCours={enCours} confirmer={confirmer} renoncer={renoncer} />
  return (
    <ConfirmDialog open title={DEPLACEMENT_RAIL.confirmer(demande.nom)} confirmLabel={DEPLACEMENT_RAIL.geste} onConfirm={() => confirmer("keep")} onCancel={renoncer} busy={enCours}>
      {/* L'espace est écrit sur le nœud (20261210074618) : un déplacement ne le change pas, la section du chemin n'est que l'adresse. */}
      <PhrasesDeLImpact impact={demande.impact} />
      {demande.sousContenus > 0 && <p>{DEPLACEMENT_RAIL.sousContenus(demande.sousContenus)}</p>}
    </ConfirmDialog>
  )
}
