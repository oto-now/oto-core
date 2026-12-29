"use client"

// Partager un contenu de son Privé avec toute une équipe (décidé par JB le 18/12/2026) : « Partager » propose d'abord
// « Passer dans <équipe> ? », sur le modèle de la question du passage d'un déplacement (`QuestionDuPassage`,
// `coque/impact-du-deplacement.tsx`), avec ses mots (`DEPLACEMENT_RAIL`). Passer, c'est déplacer le contenu dans le
// dossier de l'équipe avec `space: "destination"` : l'aperçu (`GET nodes/impact`, `pass`) dit qui le verra et ses
// sous-pages qui le suivent, ou pourquoi il ne peut pas passer ; le geste part par `POST nodes/move`, puis la nouvelle
// adresse s'ouvre. Rien n'est interdit : « Partager depuis mon Privé » pose la règle comme avant, et le contenu reste au
// nom de sa personne, avec ce que d'autres y créent. Sans elle, un dossier travaillé par toute une équipe restait sans
// question au nom d'une seule personne.
import { useState } from "react"
import { dossierDeLEquipe } from "../arbre/depuis-l-arbre"
import type { EquipeDeLArbre } from "../arbre/types"
import type { NodeRulesView, SpacePass } from "../../schemas"
import { lireLImpact } from "../coque/impact-du-deplacement"
import { DEPLACEMENT_RAIL } from "../coque/libelles"
import { ConfirmDialog } from "../ds/react/confirm-dialog"
import { Button } from "../ds/react/primitives"
import { useHote } from "../hote/navigation"
import { useRafraichir } from "../hote/rafraichir"
import { cheminSous, envoyerLeDeplacement } from "./deplacement-du-noeud"
import { CHANGEMENT_D_ESPACE, PARTAGE } from "./libelles"

/** Ce qu'il faut pour proposer le passage : les équipes du rail (leur dossier, par leur slug) et le préfixe des pages. */
export type PassageAuPartage = { equipes: readonly EquipeDeLArbre[]; prefixe: string }

/** Une question posée : l'équipe, le chemin proposé dans son dossier, et ce que l'aperçu en dit. */
type Question = { equipe: string; nouveauChemin: string; pass: SpacePass; partager: () => Promise<boolean> }

/**
 * La question et son état. `proposer` rend `true` quand la question est posée (le partage attend la réponse), `false`
 * quand il n'y a rien à proposer : pas une équipe, pas le Privé de qui regarde, une équipe sans dossier connu, un aperçu
 * illisible ou sans passage, ou un espace où la personne n'écrit pas.
 */
export function usePassageAuPartage(noeud: NodeRulesView, moi: string | null, passage: PassageAuPartage | undefined) {
  const { naviguer } = useHote()
  const rafraichir = useRafraichir()
  const [question, setQuestion] = useState<Question | null>(null)
  const [enCours, setEnCours] = useState(false)
  const [refus, setRefus] = useState<string | null>(null)

  async function proposer(candidat: { kind: "team" | "user"; nom: string }, partager: () => Promise<boolean>): Promise<boolean> {
    if (!passage || candidat.kind !== "team" || noeud.owner.kind !== "user" || moi === null || noeud.owner.userId !== moi) return false
    const equipe = passage.equipes.find((une) => une.name === candidat.nom)
    if (!equipe) return false
    const nouveauChemin = cheminSous(dossierDeLEquipe(equipe), noeud.path)
    const lu = await lireLImpact(noeud.path, nouveauChemin)
    const pass = "impact" in lu ? lu.impact.pass : null
    if (!pass || pass.blocked === "destination") return false
    setRefus(null)
    setQuestion({ equipe: equipe.name, nouveauChemin, pass, partager })
    return true
  }

  async function passer() {
    if (!question || !passage) return
    setEnCours(true)
    const issue = await envoyerLeDeplacement(noeud.path, question.nouveauChemin, "destination")
    setEnCours(false)
    if ("message" in issue) return setRefus(issue.message)
    setQuestion(null)
    naviguer(`${passage.prefixe}${issue.chemin}`)
    rafraichir()
  }

  async function partagerSansPasser() {
    if (!question) return
    setEnCours(true)
    await question.partager()
    setEnCours(false)
    setQuestion(null)
  }

  const dialogue = question && (
    <QuestionDuPartage question={question} enCours={enCours} refus={refus} passer={() => void passer()} partager={() => void partagerSansPasser()} renoncer={() => setQuestion(null)} />
  )
  return { proposer, dialogue }
}

type QuestionProps = { question: Question; enCours: boolean; refus: string | null; passer: () => void; partager: () => void; renoncer: () => void }

/** « Passer dans <équipe> ? » : qui le verra et ce qui suit, ou pourquoi il ne peut pas passer ; puis ce que garde le partage. */
function QuestionDuPartage({ question, enCours, refus, passer, partager, renoncer }: QuestionProps) {
  const { equipe, pass } = question
  const pied = (
    <>
      <Button variant="secondary" onClick={renoncer}>
        {DEPLACEMENT_RAIL.annuler}
      </Button>
      <Button variant="secondary" onClick={partager} disabled={enCours}>
        {PARTAGE.partagerSansPasser}
      </Button>
      <Button variant="primary" onClick={passer} disabled={enCours || pass.blocked !== null} aria-busy={enCours}>
        {DEPLACEMENT_RAIL.passerDans(equipe)}
      </Button>
    </>
  )
  return (
    <ConfirmDialog open title={DEPLACEMENT_RAIL.passer(equipe)} onCancel={renoncer} footer={pied}>
      {pass.blocked === null && <p>{CHANGEMENT_D_ESPACE.apercu(pass.viewers, pass.heirs)}</p>}
      {pass.blocked === "owner" && <p>{DEPLACEMENT_RAIL.passageRefuse.owner}</p>}
      {pass.blocked === "heirs" && <p>{DEPLACEMENT_RAIL.passageRefuse.heirs}</p>}
      <p>{PARTAGE.sansPasser(equipe)}</p>
      {refus && <p role="alert">{refus}</p>}
    </ConfirmDialog>
  )
}
