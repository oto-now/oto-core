// Le brouillon d'un connecteur personnalisé tel que la personne le relit : ce que le document propose, ses choix, et les
// problèmes à leur place. Sans ce module, chaque étape du parcours garderait sa part et l'envoi les recollerait. Pur : le
// service juge ce qui est envoyé, l'écran n'en écarte rien.
import type { ConnectorProblem, PrivateConnectorDraft, PrivateConnectorProposal, ProposedFunction } from "../../../../schemas"

/** Une fonction à relire ; `exemple` : le JSON de son exemple, tel que saisi. */
export type FonctionDuBrouillon = {
  /** Son rang dans la proposition : son identité, son nom pouvant changer. */
  rang: number
  proposee: ProposedFunction
  cochee: boolean
  nom: string
  description: string
  classe: string
  exemple: string
  problemes: ConnectorProblem[]
}

type Auth = PrivateConnectorDraft["auth"]

export type Brouillon = {
  espace: string
  libelle: string
  adresse: string
  api: string
  auth: Auth
  /** Les conditions du service ; absentes : rien n'est encore dit. */
  conditions: PrivateConnectorDraft["terms"]
  /** L'application demande un accord avant de brancher un compte. */
  conditionsDemandees: boolean
  base: number | null
  fonctions: FonctionDuBrouillon[]
  /** Les problèmes du connecteur, hors de ses fonctions. */
  problemes: ConnectorProblem[]
  ecartees: PrivateConnectorProposal["skipped"]
  ecarteesEnTout: number
  /** Comment une liste s'écrit dans l'adresse, d'après le document. */
  listes: PrivateConnectorDraft["query_arrays"]
  /** La personne y a changé quelque chose : relire le document le perdrait. */
  retouche: boolean
}

type ChampDuConnecteur = "espace" | "libelle" | "adresse"
type ChampDeLaFonction = "nom" | "description" | "classe" | "exemple"

export type GesteDuBrouillon =
  | { geste: "proposer"; proposition: PrivateConnectorProposal }
  | { geste: "connecteur"; champ: ChampDuConnecteur; valeur: string }
  | { geste: "auth"; auth: Auth }
  | { geste: "conditions"; conditions: PrivateConnectorDraft["terms"] }
  | { geste: "cocher"; rangs: readonly number[]; cochee: boolean }
  | { geste: "fonction"; rang: number; champ: ChampDeLaFonction; valeur: string }
  | { geste: "problemes"; problemes: readonly ConnectorProblem[] }

const texte = (valeur: unknown): string => (typeof valeur === "string" ? valeur : "")

function exempleDe(definition: Record<string, unknown>): string {
  const exemple: unknown = Array.isArray(definition.examples) ? definition.examples[0] : undefined
  return typeof exemple === "object" && exemple !== null && "input" in exemple ? JSON.stringify(exemple.input, null, 2) : ""
}

function depuisLaProposition({ draft, termsAsked, base, problems, functions, skipped, skippedTotal }: PrivateConnectorProposal): Brouillon {
  return {
    espace: draft.namespace,
    libelle: draft.label,
    adresse: draft.base_url,
    api: draft.api_version,
    auth: draft.auth,
    conditions: draft.terms,
    conditionsDemandees: termsAsked,
    base,
    fonctions: functions.map((proposee, rang) => ({
      rang,
      proposee,
      cochee: proposee.checked,
      nom: texte(proposee.definition.name),
      description: texte(proposee.definition.description),
      classe: texte(proposee.definition.class),
      exemple: exempleDe(proposee.definition),
      problemes: proposee.problems,
    })),
    problemes: problems,
    ecartees: skipped,
    ecarteesEnTout: skippedTotal,
    listes: draft.query_arrays,
    retouche: false,
  }
}

/** Les places du connecteur qu'un champ corrige : leur problème part dès qu'on y touche, le prochain contrôle le redira. */
const PLACES: Readonly<Record<ChampDuConnecteur, RegExp>> = {
  espace: /^connector\.name(?:space)?$/,
  libelle: /^connector\.label$/,
  adresse: /^connector\.base_url$/,
}
const sansLaPlace = (problemes: readonly ConnectorProblem[], place: RegExp) => problemes.filter(({ path }) => !place.test(path))

/** `functions.<i>.…` : `i` compte les seules fonctions envoyées. */
const DANS_UNE_FONCTION = /^functions\.(\d+)(?:\.(.*))?$/

function avecLesProblemes(brouillon: Brouillon, problemes: readonly ConnectorProblem[]): Brouillon {
  const rangs = brouillon.fonctions.filter(({ cochee }) => cochee).map(({ rang }) => rang)
  const places = new Map<number, ConnectorProblem[]>()
  const autres: ConnectorProblem[] = []
  for (const probleme of problemes) {
    const lu = DANS_UNE_FONCTION.exec(probleme.path)
    const rang = lu ? rangs[Number(lu[1])] : undefined
    if (rang === undefined) autres.push(probleme)
    else places.set(rang, [...(places.get(rang) ?? []), { ...probleme, path: lu?.[2] ?? "" }])
  }
  return { ...brouillon, problemes: autres, fonctions: brouillon.fonctions.map((fonction) => (fonction.cochee ? { ...fonction, problemes: places.get(fonction.rang) ?? [] } : fonction)) }
}

export function brouillonSuivant(precedent: Brouillon | null, geste: GesteDuBrouillon): Brouillon | null {
  if (geste.geste === "proposer") return depuisLaProposition(geste.proposition)
  if (!precedent) return null
  const brouillon = geste.geste === "problemes" ? precedent : { ...precedent, retouche: true }
  switch (geste.geste) {
    case "connecteur":
      return { ...brouillon, [geste.champ]: geste.valeur, problemes: sansLaPlace(brouillon.problemes, PLACES[geste.champ]) }
    case "auth":
      return { ...brouillon, auth: geste.auth, problemes: sansLaPlace(brouillon.problemes, /^connector\.auth/) }
    case "conditions":
      return { ...brouillon, conditions: geste.conditions, problemes: sansLaPlace(brouillon.problemes, /^connector\.terms/) }
    case "cocher":
      return { ...brouillon, problemes: sansLaPlace(brouillon.problemes, /^functions$/), fonctions: brouillon.fonctions.map((fonction) => (geste.rangs.includes(fonction.rang) ? { ...fonction, cochee: geste.cochee } : fonction)) }
    case "fonction":
      return { ...brouillon, fonctions: brouillon.fonctions.map((fonction) => (fonction.rang === geste.rang ? { ...fonction, [geste.champ]: geste.valeur, problemes: [] } : fonction)) }
    case "problemes":
      return avecLesProblemes(brouillon, geste.problemes)
  }
}

/** Les conditions du service ne se demandent que si un compte s'y branche, sous un accord de l'application. */
export const demandeLesConditions = ({ conditionsDemandees, auth }: Pick<Brouillon, "conditionsDemandees" | "auth">): boolean => conditionsDemandees && auth.kind !== "none"

/** Une fonction telle qu'elle part ; son exemple d'origine tant que la personne n'y a pas touché, `null` s'il est illisible. */
function definitionDe({ proposee, nom, description, classe, exemple }: FonctionDuBrouillon): Record<string, unknown> | null {
  const definition = { ...proposee.definition, name: nom.trim(), description: description.trim(), class: classe }
  if (exemple === exempleDe(proposee.definition)) return definition
  if (exemple.trim() === "") return { ...definition, examples: [] }
  try {
    const input: unknown = JSON.parse(exemple)
    if (typeof input !== "object" || input === null || Array.isArray(input)) return null
    return { ...definition, examples: [{ title: "Example", input }] }
  } catch {
    return null
  }
}

/** Ce qui part au contrôle, ou ce qui l'empêche : aucune fonction cochée, un exemple que le navigateur ne sait pas lire. */
export function envoiDuBrouillon(brouillon: Brouillon): { envoi: { draft: PrivateConnectorDraft; base: number | null } } | { problemes: ConnectorProblem[] } {
  const definitions = brouillon.fonctions.filter(({ cochee }) => cochee).map(definitionDe)
  if (definitions.length === 0) return { problemes: [{ code: "aucune_fonction", path: "functions", message: "" }] }
  const illisibles = definitions.flatMap((definition, i): ConnectorProblem[] => (definition === null ? [{ code: "exemple_illisible", path: `functions.${i}.examples`, message: "" }] : []))
  if (illisibles.length > 0) return { problemes: illisibles }
  return {
    envoi: {
      draft: { namespace: brouillon.espace.trim(), label: brouillon.libelle, base_url: brouillon.adresse, api_version: brouillon.api, auth: brouillon.auth, terms: demandeLesConditions(brouillon) ? brouillon.conditions : undefined, query_arrays: brouillon.listes, functions: definitions.filter((definition) => definition !== null) },
      base: brouillon.base,
    },
  }
}

/** Combien de points restent à corriger parmi ce qui serait envoyé. */
export const nombreDeProblemes = (brouillon: Brouillon): number => brouillon.problemes.length + brouillon.fonctions.reduce((nombre, { cochee, problemes }) => nombre + (cochee ? problemes.length : 0), 0)
