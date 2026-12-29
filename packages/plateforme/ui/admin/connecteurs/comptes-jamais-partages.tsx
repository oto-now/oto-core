// Les comptes jamais partagés des autres (écran Connecteurs, `droits-d-acces.md` § Compte jamais partagé) : pour qui
// administre l'organisation, un îlot qui dit que le compte existe, à qui il est et dans quel état, avec « Débrancher »
// (`POST admin/accounts/<id>/disable`), après une question. Ni détail, ni clé, ni réglage, ni partage : l'administrateur
// ne lit ni n'appelle par ces comptes, et seule leur personne les reconnecte. Rendu par le serveur ; le geste est un îlot
// client. Sans ce module, l'administrateur ne les verrait que par l'API et le MCP d'administration.
import type { UnsharedAccountView } from "../../../schemas"
import { ActionPlateforme } from "../../components/action-plateforme"
import { Avatar } from "../../ds/react/primitives"
import { Row, RowList } from "../../ds/react/row-list"
import { pluriel } from "../../equipes/libelles"
import { dateLisible } from "../../format/dates"
import { Ilot } from "../ilot"
import { pasUneInterdiction } from "../textes"

const ANCRE = "comptes-jamais-partages"

const ETATS: Record<UnsharedAccountView["status"], { mot: string; point: "ok" | "fail" | undefined }> = {
  active: { mot: "Connecté", point: "ok" },
  error: { mot: "À reconnecter par sa personne", point: "fail" },
  disabled: { mot: "Débranché", point: undefined },
}

/** À qui est le compte ; un compte d'équipe ou d'organisation d'avant la marque ne sert plus à personne. */
function aQui({ kind, name }: UnsharedAccountView["owner"]): string {
  if (kind === "user") return name ?? "Une personne inconnue"
  return kind === "team" ? `Équipe ${name ?? "inconnue"}` : "Toute l'organisation"
}

function LigneDeCompte({ compte, outil }: { compte: UnsharedAccountView; outil: string }) {
  const { mot, point } = ETATS[compte.status]
  const qui = aQui(compte.owner)
  const date = dateLisible(compte.createdAt)
  return (
    <Row
      lead={<Avatar name={qui} size="sm" aria-hidden="true" />}
      end={
        compte.status !== "disabled" && (
          <ActionPlateforme
            libelle="Débrancher"
            nomAccessible={`Débrancher le compte ${outil} de ${qui}`}
            requete={{ methode: "POST", ressource: `admin/accounts/${encodeURIComponent(compte.id)}/disable`, corps: {} }}
            confirmation={{ question: `Débrancher le compte ${outil} de ${qui} ? Son assistant IA ne s'en servira plus. ${pasUneInterdiction(outil)}`, libelleConfirmer: "Débrancher" }}
            ancre={ANCRE}
            taille="sm"
          />
        )
      }
    >
      <span className="ms-2 flex min-w-0 flex-1 flex-col">
        <span className="truncate">{qui}</span>
        <span className="oto-caption">
          {outil}
          {date && ` · ajouté le ${date}`} · <span className="oto-etat" data-state={point}>{mot}</span>
        </span>
      </span>
    </Row>
  )
}

export function ComptesJamaisPartages({ comptes }: { comptes: readonly (UnsharedAccountView & { outil: string })[] }) {
  return (
    <Ilot id={ANCRE} titre="Comptes personnels des membres" compte={pluriel(comptes.length, "compte", "comptes")}>
      <div className="flex flex-col gap-3">
        <p className="oto-caption">Ces comptes ne se partagent pas : seule leur personne s&apos;en sert. Vous voyez qu&apos;ils existent et pouvez les débrancher, sans les lire ni vous en servir.</p>
        <RowList aria-label="Les comptes personnels des membres" className="flex flex-col gap-1">
          {comptes.map((compte) => (
            <LigneDeCompte key={compte.id} compte={compte} outil={compte.outil} />
          ))}
        </RowList>
      </div>
    </Ilot>
  )
}
