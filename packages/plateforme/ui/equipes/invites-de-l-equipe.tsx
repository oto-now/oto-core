"use client"

// Les invités d'une équipe dans « Les personnes de … » (décidé par JB le 2026-12-15, `droits-d-acces.md` § Les invités
// d'une équipe) : qui lit ou modifie toutes ses pages par un partage sur son dossier sans en être membre, une personne,
// une autre équipe ou toute l'organisation. Lus avec le niveau des membres sur le dossier (`useNiveauxDesMembres`,
// `GET rules?path=<slug>`, `teamGuests`), relus après chaque geste ; la section n'existe pas sans invité. Qui compose
// (un administrateur, un responsable de cette équipe) change le niveau d'un invité (`POST rules`, ou `POST nodes/access`
// pour toute l'organisation), rend membre une personne invitée (`POST teams/<id>/guests/<userId>`) ou lui retire l'accès
// (`DELETE rules/<id>`, ou l'accès général restreint), ces deux gestes après une question. Le menu est la liste de
// niveaux du panneau, ses gestes en fin de liste : un `DropdownMenu` monté hors du dialogue natif le refermerait.
// Sans elle, une personne qui lisait toute l'équipe par un partage sur son dossier n'apparaissait nulle part ici.
import { useState } from "react"
import { generalAccessSchema, setNodeRuleSchema, type AccessLevelName, type NodeRulesView, type TeamView } from "../../schemas"
import type { SelectOption } from "../ds/react/select"
import { ConfirmDialog } from "../ds/react/confirm-dialog"
import { Avatar, Button } from "../ds/react/primitives"
import { Row, RowList } from "../ds/react/row-list"
import { NIVEAUX_D_ACCES } from "../noeud/libelles"
import type { NiveauxDesMembres } from "../noeud/niveau-d-un-membre"
import { ChoixDuNiveau, MarqueDuSujet, NiveauLu, optionDuNiveau } from "../noeud/partage-visuel"
import { INVITES } from "./libelles"
import { useRepliDuFocus } from "./repli-du-focus"

export type Invite = NonNullable<NodeRulesView["teamGuests"]>["guests"][number]

/** Les valeurs des deux gestes du menu d'un invité : aucun niveau ne s'écrit ainsi. */
const MEMBRE = "rendre-membre"
const RETIRER = "retirer-l-acces"

type Envoi = { methode: "POST" | "DELETE"; ressource: string; corps?: unknown }

/** Le geste qui donne `niveau` à un invité sur le dossier : sa règle, ou l'accès général pour toute l'organisation. */
function envoiDuNiveau(chemin: string, invite: Invite, niveau: AccessLevelName): Envoi | null {
  if (invite.kind === "organisation") {
    const corps = generalAccessSchema.safeParse({ path: chemin, access: "organisation", level: niveau })
    return corps.success ? { methode: "POST", ressource: "nodes/access", corps: corps.data } : null
  }
  const corps = setNodeRuleSchema.safeParse({ path: chemin, subject: { kind: invite.kind === "person" ? "user" : "team", id: invite.id }, level: niveau })
  return corps.success ? { methode: "POST", ressource: "rules", corps: corps.data } : null
}

/** Le geste qui retire l'accès d'un invité à toute l'équipe : sa règle sur le dossier, jamais celles des pages. */
function envoiDuRetrait(chemin: string, invite: Invite): Envoi | null {
  if (invite.kind !== "organisation") return { methode: "DELETE", ressource: `rules/${invite.ruleId}` }
  const corps = generalAccessSchema.safeParse({ path: chemin, access: "restricted" })
  return corps.success ? { methode: "POST", ressource: "nodes/access", corps: corps.data } : null
}

/** Le nom d'un invité sur sa ligne : la personne ou l'équipe, « Toute l'organisation ». */
const nomDe = (invite: Invite) => (invite.kind === "organisation" ? INVITES.organisation : invite.name)

/** Le menu d'un invité : « Peut lire », « Peut modifier » (l'accès complet par un administrateur, ou s'il l'a déjà), puis les gestes. */
function optionsDe(invite: Invite, gestionAccordable: boolean): SelectOption[] {
  const niveaux: AccessLevelName[] = invite.level === "manage" || gestionAccordable ? ["read", "write", "manage"] : ["read", "write"]
  const membre: SelectOption[] = invite.kind === "person" ? [{ value: MEMBRE, label: INVITES.rendreMembre }] : []
  return [...niveaux.map(optionDuNiveau), ...membre, { value: RETIRER, label: INVITES.retirer }]
}

type Question = { geste: "membre" | "retrait"; invite: Invite }

type LigneProps = { chemin: string; invite: Invite; gere: boolean; gestionAccordable: boolean; niveaux: NiveauxDesMembres; demander: (question: Question) => void }

/** Une ligne : la personne, l'équipe (« · équipe ») ou l'organisation, puis son niveau, dans un menu pour qui compose. */
function LigneDInvite({ chemin, invite, gere, gestionAccordable, niveaux, demander }: LigneProps) {
  // Le choix se montre tout de suite ; la relecture ou un refus le ramènent au niveau servi.
  const [choisi, setChoisi] = useState<string>(invite.level)
  const [servi, setServi] = useState(invite.level)
  if (servi !== invite.level) {
    setServi(invite.level)
    setChoisi(invite.level)
  }
  const nom = nomDe(invite)

  async function changer(valeur: string) {
    if (valeur === MEMBRE) return demander({ geste: "membre", invite })
    if (valeur === RETIRER) return demander({ geste: "retrait", invite })
    const niveau = (["read", "write", "manage"] as const).find((un) => un === valeur)
    const envoi = niveau ? envoiDuNiveau(chemin, invite, niveau) : null
    if (!niveau || !envoi) return
    setChoisi(niveau)
    if (!(await niveaux.envoyer(envoi, INVITES.change(nom, NIVEAUX_D_ACCES[niveau])))) setChoisi(invite.level)
  }

  return (
    <Row
      lead={invite.kind === "person" ? <Avatar name={invite.name} size="sm" aria-hidden="true" /> : <MarqueDuSujet portee={invite.kind === "team" ? "equipe" : "all"} />}
      end={
        gere ? (
          <ChoixDuNiveau
            valeur={choisi}
            servi={invite.level}
            aria-label={INVITES.accesDe(nom)}
            options={optionsDe(invite, gestionAccordable)}
            onChange={(evenement) => void changer(evenement.target.value)}
            disabled={niveaux.enCours}
          />
        ) : (
          <NiveauLu niveau={invite.level} />
        )
      }
    >
      <span className="ms-2 flex min-w-0 flex-1 items-center gap-2">
        <span className="truncate">{nom}</span>
        {invite.kind === "team" && <span className="oto-caption">· {INVITES.equipe}</span>}
      </span>
    </Row>
  )
}

type InvitesProps = {
  equipe: TeamView
  niveaux: NiveauxDesMembres
  /** Un administrateur ou un responsable de cette équipe : le menu de chaque invité. */
  compose: boolean
  /** L'accès complet ne s'accorde que par un administrateur (N6). */
  gestionAccordable: boolean
  enCours: boolean
  /** Rendre membre une personne invitée (`POST teams/<id>/guests/<userId>`), par le geste du dialogue. */
  rendreMembre: (invite: Invite) => void
  /** L'ancre du dialogue, où le focus se replie quand la ligne qui l'avait part. */
  ancre: string
}

/** « Invités · n » : rien tant que le dossier n'est pas lu, ni sans invité. */
export function InvitesDeLEquipe({ equipe, niveaux, compose, gestionAccordable, enCours, rendreMembre, ancre }: InvitesProps) {
  const [question, setQuestion] = useState<Question | null>(null)
  const vue = niveaux.lecture.etat === "pret" ? niveaux.lecture.vue : null
  const invites = vue?.teamGuests?.guests ?? []
  // La relecture remplace `teamGuests` : c'est là que la ligne retirée part, et le focus avec elle.
  const apresUnRetrait = useRepliDuFocus(ancre, vue?.teamGuests ?? null)
  if (!vue || invites.length === 0) return null
  const gere = compose && vue.viewerLevel >= 3

  const retirer = (invite: Invite) => {
    setQuestion(null)
    const envoi = envoiDuRetrait(vue.path, invite)
    if (!envoi) return
    apresUnRetrait()
    void niveaux.envoyer(envoi, INVITES.retrait.fait(INVITES.sujet(invite), equipe.name))
  }
  const admettre = (invite: Invite) => {
    setQuestion(null)
    rendreMembre(invite)
  }

  return (
    <section aria-labelledby={`${ancre}-invites`} className="flex flex-col gap-2">
      <h3 id={`${ancre}-invites`} className="oto-caption">
        {INVITES.titre(invites.length)}
      </h3>
      <p className="oto-caption">{INVITES.explication(equipe.name)}</p>
      <RowList className="flex flex-col gap-1" aria-label={INVITES.liste(equipe.name)}>
        {invites.map((invite) => (
          <LigneDInvite key={`${invite.kind}:${invite.id}`} chemin={vue.path} invite={invite} gere={gere} gestionAccordable={gestionAccordable} niveaux={niveaux} demander={setQuestion} />
        ))}
      </RowList>
      {question?.geste === "membre" && (
        <ConfirmDialog
          open
          onCancel={() => setQuestion(null)}
          title={INVITES.membre.titre(question.invite.name, equipe.name)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setQuestion(null)}>
                {INVITES.membre.annuler}
              </Button>
              <Button variant="primary" onClick={() => admettre(question.invite)} disabled={enCours} aria-busy={enCours}>
                {INVITES.membre.geste}
              </Button>
            </>
          }
        >
          <p>{INVITES.membre.texte(NIVEAUX_D_ACCES[question.invite.level])}</p>
        </ConfirmDialog>
      )}
      {question?.geste === "retrait" && (
        <ConfirmDialog
          open
          onCancel={() => setQuestion(null)}
          title={INVITES.retrait.titre(INVITES.sujet(question.invite), equipe.name)}
          cancelLabel={INVITES.retrait.garder}
          confirmLabel={INVITES.retrait.geste}
          onConfirm={() => retirer(question.invite)}
        >
          <p>{INVITES.retrait.texte}</p>
        </ConfirmDialog>
      )}
    </section>
  )
}
