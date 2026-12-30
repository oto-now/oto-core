"use client"

// Les versions d'un connecteur personnalisé, dans sa fiche, et le retour à l'une d'elles : un contrôle à blanc d'abord, son
// récapitulatif, puis l'accord. Un retour s'enregistre comme une version neuve ; il porte la version servie que la personne
// a sous les yeux, et le service le refuse si une autre l'a remplacée. Sans ce module, revenir en arrière demanderait
// l'assistant.
import { useState, type ReactNode } from "react"
import type { PrivateConnectorChanges, PrivateConnectorRestore, PrivateConnectorSheet, PrivateConnectorVerdict, PrivateConnectorWritten } from "../../../../schemas"
import { appelerPlateforme } from "../../../api/client"
import { messageDErreur } from "../../../api/messages"
import { Alert, Button } from "../../../ds/react/primitives"
import { dateLisible } from "../../../format/dates"
import { PiedDeLaFiche } from "../pied-de-la-fiche"
import { Section } from "../section-du-detail"
import type { Ecrit } from "./etape-branchement"
import { refusDeLEcriture } from "./phrases"
import { Problemes } from "./problemes"
import { Recapitulatif } from "./recapitulatif"

type Version = PrivateConnectorSheet["versions"][number]

/** « Version 3, servie · 30 décembre 2026 · reprend la version 1 ». */
function texteDeLaVersion({ version, savedAt, restoredFrom, purgedAt }: Version, servie: boolean): string {
  return [`Version ${version}${servie ? ", servie" : ""}`, dateLisible(savedAt), restoredFrom === null ? null : `reprend la version ${restoredFrom}`, purgedAt ? "effacée, elle ne peut plus être reprise" : null].filter(Boolean).join(" · ")
}

type LigneProps = { une: Version; servie: boolean; enCours: boolean; revenir: (version: number) => void }

function Ligne({ une, servie, enCours, revenir }: LigneProps) {
  return (
    <li className="flex min-h-11 flex-wrap items-center justify-between gap-2 text-sm text-ink">
      <span>{texteDeLaVersion(une, servie)}</span>
      {!servie && !une.purgedAt && (
        <Button type="button" size="sm" disabled={enCours} aria-label={`Revenir à la version ${une.version}`} onClick={() => revenir(une.version)}>
          Revenir à celle-ci
        </Button>
      )}
    </li>
  )
}

type Retour = { version: number; verdict: PrivateConnectorVerdict }

type ConfirmationProps = { retour: Retour; enCours: boolean; garder: () => void; confirmer: () => void }

function Confirmation({ retour: { version, verdict }, enCours, garder, confirmer }: ConfirmationProps) {
  return (
    <section aria-label={`Revenir à la version ${version}`} className="flex flex-col gap-4">
      <h3 className="oto-card-title text-ink">{verdict.changes ? `Revenir à la version ${version} ?` : `La version ${version} ne peut plus être servie telle quelle`}</h3>
      {verdict.changes ? <Recapitulatif changes={verdict.changes} /> : <Problemes problemes={verdict.problems} titre="Ce qui n'est plus admis" />}
      <PiedDeLaFiche>
        <Button type="button" autoFocus disabled={enCours} onClick={garder}>
          Garder la version servie
        </Button>
        {verdict.changes && (
          <Button type="button" variant="primary" loading={enCours} aria-busy={enCours} onClick={confirmer}>
            {`Revenir à la version ${version}`}
          </Button>
        )}
      </PiedDeLaFiche>
    </section>
  )
}

type VersionsProps = {
  fiche: PrivateConnectorSheet
  /** La fiche au-dessus des versions et ses boutons, que la confirmation d'un retour remplace. */
  children: ReactNode
  occuper: (occupe: boolean) => void
  repris: (ecrit: Ecrit, application: PrivateConnectorChanges["application"]) => void
}

export function Versions({ fiche, children, occuper, repris }: VersionsProps) {
  const { namespace, version: base, versions, removedAt } = fiche
  const [retour, setRetour] = useState<Retour | null>(null)
  const [enCours, setEnCours] = useState(false)
  const [refus, setRefus] = useState<string | null>(null)

  async function envoyer<T>(geste: "restore-check" | "restore", version: number): Promise<T | null> {
    if (enCours) return null
    setEnCours(true)
    occuper(true)
    setRefus(null)
    const corps = { version, base } satisfies PrivateConnectorRestore
    const reponse = await appelerPlateforme<T>({ methode: "POST", ressource: `admin/private-connectors/${encodeURIComponent(namespace)}/${geste}`, corps })
    setEnCours(false)
    occuper(false)
    if (!reponse.erreur) return reponse.data
    setRefus(messageDErreur(reponse.erreur, refusDeLEcriture(false)))
    return null
  }

  async function revenir(version: number) {
    const reponse = await envoyer<{ verdict: PrivateConnectorVerdict }>("restore-check", version)
    if (reponse) setRetour({ version, verdict: reponse.verdict })
  }

  async function confirmer({ version, verdict: { changes } }: Retour) {
    const application = changes?.application ?? null
    const reponse = await envoyer<{ written: PrivateConnectorWritten }>("restore", version)
    if (!reponse) return
    if (reponse.written.kind === "refused") return setRetour({ version, verdict: { problems: reponse.written.problems, changes: null } })
    repris(reponse.written, application)
  }

  const refusDit = <div role="alert">{refus && <Alert role="presentation" tone="fail" title={refus} />}</div>
  if (retour) {
    const garder = () => {
      setRefus(null)
      setRetour(null)
    }
    return (
      <div className="flex flex-col gap-3">
        {refusDit}
        <Confirmation retour={retour} enCours={enCours} garder={garder} confirmer={() => void confirmer(retour)} />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-5">
      {children}
      <Section titre="Versions">
        {refusDit}
        <Liste versions={versions} servie={removedAt === null ? base : null} enCours={enCours} revenir={(version) => void revenir(version)} />
      </Section>
    </div>
  )
}

function Liste({ versions, servie, enCours, revenir }: { versions: Version[]; servie: number | null; enCours: boolean; revenir: (version: number) => void }) {
  return (
    <ul className="flex flex-col gap-2">
      {versions.map((une) => (
        <Ligne key={une.version} une={une} servie={une.version === servie} enCours={enCours} revenir={revenir} />
      ))}
    </ul>
  )
}
