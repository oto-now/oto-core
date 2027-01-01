// Ce qu'il faut faire, où et dans quel ordre, pour qu'un connecteur où chacun connecte son compte serve : l'application chez
// l'outil, son identifiant et son secret ici, puis chaque compte. Dit à la fin de « Connecteur personnalisé » et sur l'îlot de
// l'application, où l'on arrive parfois sans avoir vu le début. Sans ce module, les deux le diraient autrement.
import { ValeurCopiable } from "../../connexion/valeur-copiable"
import { Alert } from "../../ds/react/primitives"

/** Où se saisissent l'identifiant et le secret : juste au-dessous (îlot, ou fiche d'ajout), par le bouton de la fenêtre, ou plus tard sur l'écran. */
export type OuSaisir = "ici" | "fiche" | "bouton" | "ecran"

type EtapesDeLApplicationProps = {
  /** Le nom de l'outil. */
  outil: string
  /** L'adresse de retour ; nulle sans adresse publique réglée : aucune n'est inventée. */
  adresse: string | null
  ou: OuSaisir
  /** Ce qui se saisit ici avec l'identifiant et le secret : l'adresse de connexion de l'organisation. */
  avec?: string
}

const SUITE: Readonly<Record<OuSaisir, string>> = {
  ici: "",
  fiche: "",
  bouton: " « Passer à l'application OAuth », ci-dessous, y mène ; l'adresse de retour y est rappelée.",
  ecran: " Un administrateur de l'organisation le fait, dans le cadre « Application OAuth » de cet outil.",
}

export function EtapesDeLApplication({ outil, adresse, ou, avec }: EtapesDeLApplicationProps) {
  return (
    <ol aria-label={`Connecter ${outil}, dans l'ordre`} className="flex list-decimal flex-col gap-3 pl-5 text-sm text-ink">
      <li>
        <div className="flex flex-col gap-1">
          <p>
            <strong>{`Chez ${outil}, créez une application OAuth.`}</strong> Cela se fait dans ses réglages, souvent sous « Développeurs » ou « API ». Déclarez-y cette adresse de retour :
          </p>
          {adresse === null ? (
            <Alert tone="review" title={`L'adresse publique de cette organisation n'est pas réglée : l'adresse de retour à déclarer chez ${outil} n'est pas connue. Demandez à qui gère l'application.`} />
          ) : (
            <ValeurCopiable valeur={adresse} cible={`l'adresse de retour de ${outil}`} />
          )}
        </div>
      </li>
      <li>
        <strong>{ou === "ici" || ou === "fiche" ? `Ici, saisissez ${avec ? `${avec}, ` : ""}son identifiant et son secret.` : "Sur l'écran Connecteurs, saisissez son identifiant et son secret."}</strong>
        {` ${outil} vous les donne une fois l'application créée.${SUITE[ou]}`}
      </li>
      <li>
        {ou === "fiche" ? (
          <>
            <strong>Connectez ensuite votre compte</strong>, dans cette même fenêtre ; chacun fait de même avec le sien.
          </>
        ) : (
          <>
            <strong>Chacun connecte ensuite son compte</strong> par « Ajouter un connecteur ».
          </>
        )}
      </li>
    </ol>
  )
}
