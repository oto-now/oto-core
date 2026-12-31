"use client"

// Les dialogues du menu d'une personne (E05-S03, AC6, AC9 ; portés par E05-S09 partie d1) : la confirmation
// qui DEMANDE, puis, à un refus, le dialogue qui CONSTATE ; jamais ouverts ensemble (la confirmation se ferme
// au clic, avant la réponse : deux `<dialog>` natifs superposés se disputeraient le focus). Portés
// d'oto-frontend (`remove-member-dialog.tsx`, `revoke-invitation-dialogs.tsx`) : la question nomme la
// personne, le geste destructeur n'est jamais le bouton par défaut ni celui qui a le focus ; « Garder
// l'invitation » face à « Annuler l'invitation », « Annuler » face à « Retirer » ; l'échec en
// `role="alert"`. Changé : le retrait dit ce que la personne perd dans la plateforme (l'organisation, ses équipes,
// ce qu'on lui partageait ; ses pages personnelles restent, invisibles), en mots de tous les jours, et la question
// d'un administrateur qui se retire lui-même ;
// la phrase d'un refus vient de `messageDErreur`. Retiré : l'effet hors d'Oto (fournisseurs, courriel),
// « Quitter l'entreprise… ».
import { ConfirmDialog } from "../ds/react/confirm-dialog"
import { Button } from "../ds/react/primitives"
import { Dialog } from "../ds/react/dialog"

/** L'effet immédiat des deux gestes qui bloquent l'équipe Oto, que l'écran des membres ne montre pas (`members_close_accesses`). */
const accesFerme = (nom: string) => `Si un accès de ${nom} est en cours, il se ferme aussi.`

type DialogueDeRetraitProps = {
  nom: string
  soi: boolean
  /** Une personne de l'équipe Oto, actuelle ou passée : la retirer bloque l'équipe. */
  bloque?: boolean
  nomOrganisation: string
  open: boolean
  onRenoncer: () => void
  onConfirmer: () => void
}

/** À la largeur d'un `Dialog` (`md`) : le geste nomme l'organisation, que les 400 px de `sm` ne tenaient pas à côté d'« Annuler ». */
export function DialogueDeRetrait({ nom, soi, bloque = false, nomOrganisation, open, onRenoncer, onConfirmer }: DialogueDeRetraitProps) {
  return (
    <ConfirmDialog
      open={open}
      size="md"
      onCancel={onRenoncer}
      title={soi ? `Vous retirer de ${nomOrganisation} ?` : `Retirer ${nom} ?`}
      confirmLabel={`Retirer de ${nomOrganisation}`}
      onConfirm={onConfirmer}
    >
      <div className="flex flex-col gap-2">
        {soi ? (
          <>
            <p>{`Vous n'aurez plus accès à ${nomOrganisation}, ni à vos équipes ni aux contenus qu'on vous partageait. Vos pages personnelles sont conservées, mais plus personne ne les voit.`}</p>
            <p>Pour revenir, il faudra qu&apos;un administrateur vous invite à nouveau.</p>
          </>
        ) : (
          <>
            <p>{`${nom} n'aura plus accès à ${nomOrganisation}, ni à ses équipes ni aux contenus qu'on lui partageait. Ses pages personnelles sont conservées, mais plus personne ne les voit.`}</p>
            <p>Pour revenir, il faudra l&apos;inviter à nouveau.</p>
            {bloque && (
              <>
                <p>{`${nom} est ou a été de l'équipe Oto : après ce retrait, l'équipe Oto ne pourra plus s'ouvrir d'accès depuis oto.now sans votre autorisation.`}</p>
                <p>{accesFerme(nom)}</p>
              </>
            )}
          </>
        )}
      </div>
    </ConfirmDialog>
  )
}

type DialogueDeRetrogradationProps = Pick<DialogueDeRetraitProps, "nom" | "nomOrganisation" | "open" | "onRenoncer" | "onConfirmer">

/** Ôter le rôle d'administrateur à une personne de l'équipe Oto, actuelle ou passée : cela bloque l'équipe, donc se confirme ; tout autre changement de rôle part sans question. */
export function DialogueDeRetrogradation({ nom, nomOrganisation, open, onRenoncer, onConfirmer }: DialogueDeRetrogradationProps) {
  return (
    <ConfirmDialog
      open={open}
      size="md"
      onCancel={onRenoncer}
      title={`Retirer à ${nom} le rôle d'administrateur ?`}
      confirmLabel="Retirer le rôle d'administrateur"
      onConfirm={onConfirmer}
    >
      <div className="flex flex-col gap-2">
        <p>{`${nom} restera membre de ${nomOrganisation}, sans les droits d'administrateur.`}</p>
        <p>{`${nom} est ou a été de l'équipe Oto : après ce changement, l'équipe Oto ne pourra plus s'ouvrir d'accès depuis oto.now sans votre autorisation.`}</p>
        <p>{accesFerme(nom)}</p>
      </div>
    </ConfirmDialog>
  )
}

type DialogueDAnnulationProps = { email: string; nomOrganisation: string; open: boolean; onRenoncer: () => void; onConfirmer: () => void }

export function DialogueDAnnulation({ email, nomOrganisation, open, onRenoncer, onConfirmer }: DialogueDAnnulationProps) {
  return (
    <ConfirmDialog
      open={open}
      onCancel={onRenoncer}
      title={`Annuler l'invitation de ${email} ?`}
      cancelLabel="Garder l'invitation"
      confirmLabel="Annuler l'invitation"
      onConfirm={onConfirmer}
    >
      <p>{`Cette invitation ne permettra plus de rejoindre ${nomOrganisation}. Pour que cette personne vienne, il faudra l'inviter à nouveau.`}</p>
    </ConfirmDialog>
  )
}

type DialogueDEchecProps = { titre: string; message: string; onFermer: () => void }

/** Ouvert par un refus, et par rien d'autre : un succès retire la ligne, il n'a rien à annoncer. */
export function DialogueDEchec({ titre, message, onFermer }: DialogueDEchecProps) {
  return (
    <Dialog
      open={message !== ""}
      onClose={onFermer}
      title={titre}
      size="sm"
      footer={
        <Button variant="secondary" onClick={onFermer}>
          Fermer
        </Button>
      }
    >
      {message && <div role="alert">{message}</div>}
    </Dialog>
  )
}
