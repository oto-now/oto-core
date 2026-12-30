// Ce qu'un enregistrement ou un retour changerait, avant l'accord de la personne : les fonctions ajoutées, changées et
// retirées, où partira la clé, qui verra le connecteur, et les comptes à reconnecter. Lu par la troisième étape du parcours
// et par le retour à une version : sans lui, les deux diraient le même changement de deux façons.
import type { PrivateConnectorChanges, PrivateConnectorHost } from "../../../../schemas"
import { Alert } from "../../../ds/react/primitives"
import { compte, MODES, phraseDeLHote } from "./phrases"

const CHAMPS: Readonly<Record<string, string>> = {
  label: "le nom affiché",
  base_url: "l'adresse de l'outil",
  auth: "la façon de se connecter",
  terms: "les conditions d'utilisation",
  api_version: "la version de l'API",
}

/** `ecrivent` : les fonctions qui changent quelque chose dans l'outil, dites à côté de leur nom. */
function Noms({ titre, noms, ecrivent = [] }: { titre: string; noms: string[]; ecrivent?: string[] }) {
  if (noms.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <h4 className="font-semibold text-ink">{`${titre} · ${noms.length}`}</h4>
      <ul className="flex flex-col gap-0.5">
        {noms.map((nom) => (
          <li key={nom} className="text-ink">
            <span className="break-all font-mono">{nom}</span>
            {ecrivent.includes(nom) && <strong>{" · écrit"}</strong>}
          </li>
        ))}
      </ul>
    </div>
  )
}

const hotes = (liste: PrivateConnectorHost[]) => [...new Set(liste.map(({ host }) => host))].join(", ")

/** Ce qu'une nouvelle adresse ou une nouvelle façon de se connecter demande aux comptes déjà branchés. */
function phraseDeLOrigine({ from, to, accounts, modeChanged }: NonNullable<PrivateConnectorChanges["origin"]>): string {
  const change = modeChanged ? "La façon de se connecter change." : `L'adresse change : de ${hotes(from)} à ${hotes(to)}.`
  if (accounts === 0) return `${change} Aucun compte n'est touché.`
  return `${change} ${accounts > 1 ? `${accounts} comptes ne serviront plus tant qu'ils ne seront pas reconnectés.` : "Un compte ne servira plus tant qu'il ne sera pas reconnecté."}`
}

/** Les hôtes que la définition fait joindre, et ce que chacun reçoit. */
export function Destinations({ hosts, mode }: Pick<PrivateConnectorChanges, "hosts" | "mode">) {
  if (hosts.length === 0) return null
  const titre = mode === "key" ? "La clé partira vers" : mode === "consent" ? "Les adresses de la connexion" : "Les demandes partiront vers"
  return (
    <div>
      <dt className="font-semibold text-ink">{titre}</dt>
      {hosts.map((hote) => (
        <dd key={`${hote.role} ${hote.host}`} className="break-words">
          {phraseDeLHote(hote)}
        </dd>
      ))}
    </div>
  )
}

export function Recapitulatif({ changes }: { changes: PrivateConnectorChanges }) {
  const { added, changed, removed, connector, functions, reads, writes, mode, hosts, origin, tokenAddress, application } = changes
  const ecritures = functions - reads
  const champs = connector.map((champ) => CHAMPS[champ] ?? champ)
  const rien = added.length + changed.length + removed.length + connector.length === 0
  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="text-ink">{`${compte(functions, "fonction")} en tout, dont ${ecritures === 0 ? "aucune qui écrit" : `${ecritures} qui ${ecritures > 1 ? "écrivent" : "écrit"}`}.`}</p>
      {rien && <p className="text-ink">Rien ne change par rapport à la version servie.</p>}
      <Noms titre="Ajoutées" noms={added} ecrivent={writes} />
      <Noms titre="Changées" noms={changed} ecrivent={writes} />
      <Noms titre="Retirées : l'assistant ne pourra plus s'en servir" noms={removed} />
      {champs.length > 0 && <p className="text-ink">{`Change aussi : ${champs.join(", ")}.`}</p>}
      {origin && <Alert tone="review" title={phraseDeLOrigine(origin)} />}
      {tokenAddress && (
        <Alert tone="review" title="L'adresse du jeton change sur le même serveur.">
          {`De ${tokenAddress.from} à ${tokenAddress.to}. Rien n'est redemandé : le secret y partira aussitôt.`}
        </Alert>
      )}
      <dl className="flex flex-col gap-3">
        <Destinations hosts={hosts} mode={mode} />
        <div>
          <dt className="font-semibold text-ink">Qui le verra</dt>
          <dd>Votre organisation seulement. Tous ses membres peuvent lire sa définition : adresse, fonctions, descriptions et exemples.</dd>
        </div>
        <div>
          <dt className="font-semibold text-ink">Comment on s&apos;y connecte</dt>
          <dd>{MODES[mode]}</dd>
          {application === "stale" && <dd>L&apos;application OAuth sera à ressaisir : une de ses adresses change.</dd>}
        </div>
      </dl>
    </div>
  )
}
