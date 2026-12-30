"use client"

// Le nom, l'adresse et la façon de se connecter que propose le document, à relire (deuxième étape de « Connecteur
// personnalisé »). Rien de secret ne se saisit ici : seulement où et comment une clé sera envoyée. Changer de façon de se
// connecter repart d'une forme vide ; ce qui s'en déduit (les champs de la clé, qui la porte) est posé par le service. Sans
// ce module, une erreur du document sur l'adresse ou la clé ne se corrigerait pas.
import type { Dispatch } from "react"
import type { PrivateConnectorDraft } from "../../../../schemas"
import { Field, Input } from "../../../ds/react/forms"
import { Select } from "../../../ds/react/select"
import { demandeLesConditions, type Brouillon, type GesteDuBrouillon } from "./brouillon"
import { ConditionsDuService } from "./conditions-du-service"
import { erreurDe } from "./problemes"

type Auth = PrivateConnectorDraft["auth"]

/** Les façons de se connecter, chacune sous sa forme de départ. */
const FACONS: readonly { auth: Auth & { kind: string }; label: string }[] = [
  { label: "Une clé d'API", auth: { kind: "api_key", in: "header", name: "X-Api-Key", key: "token" } },
  { label: "Un jeton (Bearer)", auth: { kind: "bearer", token: "token" } },
  { label: "Un identifiant et un mot de passe", auth: { kind: "basic", username: "username", password: "password" } },
  { label: "Une application, sans personne (OAuth, client_credentials)", auth: { kind: "oauth2_client_credentials", token_url: "", token_request: "form", client_auth: "body", client_id: "client_id", client_secret: "client_secret" } },
  { label: "Chacun avec son compte (OAuth)", auth: { kind: "oauth2_user", authorize_url: "", token_url: "", client_auth: "body", refresh: "refresh_token", rotates: false } },
  { label: "Aucune : l'outil est ouvert", auth: { kind: "none" } },
]

const texte = (valeur: unknown): string => (typeof valeur === "string" ? valeur : "")
const objet = (valeur: unknown): Auth => (typeof valeur === "object" && valeur !== null && !Array.isArray(valeur) ? { ...valeur } : {})
const mots = (valeur: string): string[] => valeur.split(/\s+/).filter(Boolean)

type ChampsProps = { auth: Auth; changer: (auth: Auth) => void; erreur: (place: RegExp) => string | undefined }

function ChampsDeLaCle({ auth, changer, erreur }: ChampsProps) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Où la clé est envoyée">
        <Select options={[{ value: "header", label: "Dans un en-tête" }, { value: "query", label: "Dans l'adresse" }]} value={texte(auth.in)} onChange={(evenement) => changer({ ...auth, in: evenement.target.value })} />
      </Field>
      <Field label="Nom de l'en-tête ou du paramètre" error={erreur(/^connector\.auth\.name/)}>
        <Input autoComplete="off" spellCheck={false} value={texte(auth.name)} onChange={(evenement) => changer({ ...auth, name: evenement.target.value })} />
      </Field>
    </div>
  )
}

type AdresseProps = ChampsProps & { champ: "token_url" | "authorize_url"; label: string }

function Adresse({ champ, label, auth, changer, erreur }: AdresseProps) {
  return (
    <Field label={label} error={erreur(new RegExp(`^connector\\.auth\\.${champ}`))}>
      <Input type="url" autoComplete="off" spellCheck={false} value={texte(auth[champ])} onChange={(evenement) => changer({ ...auth, [champ]: evenement.target.value.trim() })} />
    </Field>
  )
}

/** Où lire le nom du compte connecté ; un connecteur qui le lit par une de ses fonctions garde ce réglage. */
function Identite({ auth, changer, erreur }: ChampsProps) {
  const identite = objet(auth.identity)
  if ("function" in identite) return null
  const poser = (champ: "url" | "path", valeur: string) => changer({ ...auth, identity: { scopes: auth.scopes ?? [], ...identite, [champ]: valeur.trim() } })
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Adresse qui dit qui est connecté" error={erreur(/^connector\.auth\.identity/)}>
        <Input type="url" autoComplete="off" spellCheck={false} value={texte(identite.url)} onChange={(evenement) => poser("url", evenement.target.value)} />
      </Field>
      <Field label="Champ de sa réponse à afficher" hint="Par exemple : email">
        <Input autoComplete="off" spellCheck={false} value={texte(identite.path)} onChange={(evenement) => poser("path", evenement.target.value)} />
      </Field>
    </div>
  )
}

function ChampsDuConsentement(props: ChampsProps) {
  const { auth, changer } = props
  const scopes = Array.isArray(auth.scopes) ? auth.scopes.join(" ") : ""
  // Les droits demandés servent aussi à lire le nom du compte.
  const poser = (lus: string[]) => changer({ ...auth, scopes: lus, ...("url" in objet(auth.identity) ? { identity: { ...objet(auth.identity), scopes: lus } } : {}) })
  return (
    <>
      <Adresse {...props} champ="authorize_url" label="Page où chacun donne son accord" />
      <Adresse {...props} champ="token_url" label="Adresse du jeton" />
      <Field label="Droits demandés (scopes)" hint="Séparés par des espaces.">
        {/* Lus à la sortie du champ : un espace en cours de frappe ne s'efface pas. */}
        <Input key={scopes} autoComplete="off" spellCheck={false} defaultValue={scopes} onBlur={(evenement) => evenement.target.value !== scopes && poser(mots(evenement.target.value))} />
      </Field>
      <Identite {...props} />
    </>
  )
}

function ChampsDeLaFacon(props: ChampsProps) {
  switch (props.auth.kind) {
    case "api_key":
      return <ChampsDeLaCle {...props} />
    case "oauth2_client_credentials":
      return <Adresse {...props} champ="token_url" label="Adresse du jeton" />
    case "oauth2_user":
      return <ChampsDuConsentement {...props} />
    default:
      return null
  }
}

type ConnexionProposeeProps = { brouillon: Brouillon; agir: Dispatch<GesteDuBrouillon> }

export function ConnexionProposee({ brouillon, agir }: ConnexionProposeeProps) {
  const { libelle, espace, adresse, auth, base, problemes } = brouillon
  const erreur = (place: RegExp) => erreurDe(problemes, place)
  const changer = (nouvelle: Auth) => agir({ geste: "auth", auth: nouvelle })
  return (
    <section aria-labelledby="connexion-proposee" className="flex flex-col gap-4">
      <h4 id="connexion-proposee" className="oto-section-title">
        L&apos;outil et sa connexion
      </h4>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nom affiché" error={erreur(/^connector\.label$/)}>
          <Input autoComplete="off" value={libelle} onChange={(evenement) => agir({ geste: "connecteur", champ: "libelle", valeur: evenement.target.value })} />
        </Field>
        {/* Le nom technique d'un connecteur servi ne change pas : un autre nom en ferait un autre connecteur. */}
        <Field label="Nom technique" hint={base === null ? "Lu par l'assistant. Il ne se change plus ensuite." : "Il ne se change plus."} error={erreur(/^connector\.name(?:space)?$/)}>
          <Input autoComplete="off" spellCheck={false} readOnly={base !== null} value={espace} onChange={(evenement) => agir({ geste: "connecteur", champ: "espace", valeur: evenement.target.value })} />
        </Field>
      </div>
      <Field label="Adresse de l'outil" hint="C'est là que partiront les demandes, et la clé." error={erreur(/^connector\.base_url$/)}>
        <Input type="url" autoComplete="off" spellCheck={false} value={adresse} onChange={(evenement) => agir({ geste: "connecteur", champ: "adresse", valeur: evenement.target.value })} />
      </Field>
      <Field label="Façon de se connecter" hint="La clé ou le compte se donne plus tard, jamais ici." error={erreur(/^connector\.auth(?:\.kind)?$/)}>
        <Select options={FACONS.map((facon) => ({ value: facon.auth.kind, label: facon.label }))} value={texte(auth.kind)} onChange={(evenement) => changer(FACONS.find((facon) => facon.auth.kind === evenement.target.value)?.auth ?? auth)} />
      </Field>
      <ChampsDeLaFacon auth={auth} changer={changer} erreur={erreur} />
      {demandeLesConditions(brouillon) && <ConditionsDuService conditions={brouillon.conditions} changer={(conditions) => agir({ geste: "conditions", conditions })} erreur={erreur(/^connector\.terms/)} />}
    </section>
  )
}
