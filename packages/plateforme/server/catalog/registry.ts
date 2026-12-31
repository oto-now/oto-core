// Catalogue des fonctions derrière `call` (H80, H81) : activation, contrat servi par
// `read` (E03-S03), exemples cités par la description de `call` (H25). Sans lui, `find` n'a aucune
// fonction à trouver ni `read` de contrat à servir. Fonctions pures sur un tableau passé en
// argument : les tests passent leurs fonctions, la route passe `catalogFunctions()`. Le classement des
// fonctions pour une demande vit à part (`ranking.ts`).
//
// Repris de la maquette (`mcp-test/src/proto/functions/registry.ts` l. 13-59) : contrat, forme du nom.
// Retiré : le catalogue en dur (sources : E07-S01, E04-S01, E08-S05), la recherche par mots de `find` et `context` (→ `ranking.ts`) ;
// `searchFunctions` ne sert plus que l'index des fonctions de l'hôte.
import { normalizeTitle } from "../../schemas"
import { commentAdd, commentDelete, commentEdit, commentList, commentMarkRead, commentResolve } from "../comments/functions"
import { isKeylessConnector } from "../connectors/keyless"
import { fileKeep } from "../files/keep-function"
import { jobRead } from "../jobs/read-function"
import { memberFunctions } from "../member-functions"
import { teamFromFolderFunction } from "../team-from-folder-function"
import { teamFromFolderOpen } from "../team-from-folder-setting"
import { citationCitedBy } from "../nodes/cited-by"
import { nodeDescribe } from "../nodes/describe"
import { nodeDiscardDraft } from "../nodes/discard"
import { nodeMove } from "../nodes/move-function"
import { nodePublicLink } from "../nodes/public-link-function"
import { nodeAccess, nodeShareFunction } from "../nodes/share-functions"
import { nodeTrash } from "../nodes/trash"
import { nodeWriteMany } from "../nodes/write-many"
import { privateApiRead, privateApiSave } from "../private-connectors/functions"
import { tableAggregate } from "../tables/aggregate"
import { tableClaim } from "../tables/claim"
import { tableDeleteRows } from "../tables/delete-rows"
import { tableImport } from "../tables/import"
import { tableRelease } from "../tables/release"
import { tableRows } from "../tables/rows"
import { tableSchema } from "../tables/schema"
import { tableWrite } from "../tables/write"
import { teamSharesFunction } from "../team-shares"
import { nodeExportTree, nodeImportTree } from "../transfer/functions"
import { nodeCheck, nodeTree } from "../transfer/inspect"
import { nodeCount } from "../transfer/tally"
import { argumentsJsonSchema } from "./arguments"
import { declaredConnector, declaredConnectors, type ConnectorScope } from "./connector-source"
import type { CatalogFunction } from "./define"
import { erpFunctions } from "./erp-source"
import { simulatedFunctions } from "./simulated-source"
import { hostSurface } from "./surface-source"
import { connectorConnect } from "./connector-connect"
import { uploadLink } from "./upload-link"

/** Le connecteur natif du paquet (H80) : toujours actif et sans compte, même avant ses fonctions (E07-S01). */
export const NATIVE_CONNECTOR = "table"

/**
 * Catalogue de la V1 (H80) : lecture des tableaux (E07-S01), écriture et file
 * de travail (E07-S02), import d'un CSV (E10-S01), suppression de lignes, abandon d'un brouillon et
 * corbeille (E11-S02, connecteur natif `node`) ; ERP (E08-S05) s'y ajoute ; le dépôt par lien (E10-S02 lot f, connecteur
 * `upload`, ADR-018) ; déplacement et écriture par lot (E11-S18, connecteur `node`) ; l'état d'un lot de nœuds par identifiant (`node.describe`, connecteur `node`) ; export et import d'une arborescence d'un MCP Oto à un autre (connecteur `node`) ; partage d'un nœud et lien public (1.4.13, connecteur `node`) ; garder un fichier sur une page (étape 3 du chantier « fichier », connecteur `file`) ; relever un travail en tâche de fond (fonctions longues, connecteur `job`) ; les commentaires d'une page (connecteur `comment`) ; les pages qui citent une source (connecteur `citation`) ; les membres et les équipes (connecteurs `member` et `team`) ; l'adresse de la connexion d'un connecteur (`connector.connect`) ; les fonctions des connecteurs
 * décrits que l'hôte déclare (`registerConnectors`).
 */
export function catalogFunctions(): CatalogFunction[] {
  return [...packageFunctions(), ...hostFunctions()]
}

/** Les connecteurs de l'instance seule, sans connecteur privé : la vue de qui ne nomme aucune organisation. */
export const instanceScope: ConnectorScope = { declared: declaredConnector, catalog: catalogFunctions, secretOrigin: () => null }

/** Les fonctions que l'hôte inscrit lui-même : celles de l'ERP et celles de ses connecteurs décrits ; dans les essais du paquet, celles d'un connecteur simulé aussi. */
function hostFunctions(): CatalogFunction[] {
  return [...erpFunctions(), ...simulatedFunctions(), ...declaredConnectors().flatMap((connector) => connector.functions)]
}

/** Les fonctions que le paquet apporte : celles qu'une déclaration d'hôte (`registerHostSurface`) nomme une à une. */
export function packageFunctions(): CatalogFunction[] {
  return [
    tableSchema,
    tableRows,
    tableAggregate,
    tableWrite,
    tableClaim,
    tableRelease,
    tableImport,
    tableDeleteRows,
    nodeDiscardDraft,
    nodeTrash,
    nodeMove,
    nodeDescribe,
    nodeWriteMany,
    nodeExportTree,
    nodeImportTree,
    nodeTree,
    nodeCheck,
    nodeCount,
    nodeAccess,
    nodeShareFunction,
    nodePublicLink,
    uploadLink,
    connectorConnect,
    fileKeep,
    jobRead,
    commentList,
    commentAdd,
    commentEdit,
    commentDelete,
    commentResolve,
    commentMarkRead,
    citationCitedBy,
    teamSharesFunction,
    // Les membres et les équipes d'une organisation, sous le jeton de la personne qui agit.
    ...memberFunctions,
    teamFromFolderFunction,
    // La rédaction d'un connecteur privé, servie à l'équipe plateforme seule (`staffOnly`).
    privateApiRead,
    privateApiSave,
  ]
}

/**
 * Le catalogue que voit l'assistant : sans les fonctions réservées au serveur de l'hôte (`serverOnly`), que seul
 * `callFunction` court. Toute porte qui sert un assistant (`find`, `read`, `call`, exemples de `call`, procédures) lit
 * celui-ci ; les écrans et l'activation lisent `catalogFunctions()`. Quand l'hôte a déclaré sa surface
 * (`registerHostSurface`), une fonction du paquet qu'il n'a pas nommée n'y est pas : elle n'est ni trouvée, ni décrite,
 * ni exécutée, ni citée en suite. Sans les fonctions de l'équipe plateforme (`staffFunctions`), que seul le catalogue
 * d'une personne porte (`org-catalog.ts`).
 */
export function assistantFunctions(): CatalogFunction[] {
  return [...servedPackageFunctions(), ...hostFunctions()].filter((fn) => fn.serverOnly !== true && fn.staffOnly !== true)
}

/** Les fonctions servies à l'équipe plateforme seule (`staffOnly`), selon la surface de l'hôte comme les autres. */
export function staffFunctions(): CatalogFunction[] {
  return servedPackageFunctions().filter((fn) => fn.staffOnly === true)
}

/** Les fonctions du paquet que la surface de l'hôte (`registerHostSurface`) sert, toutes sans elle ; `team.from_folder` seulement si l'instance l'ouvre. */
function servedPackageFunctions(): CatalogFunction[] {
  const surface = hostSurface()
  const open = packageFunctions().filter((fn) => fn !== teamFromFolderFunction || teamFromFolderOpen())
  return surface ? open.filter((fn) => surface.functions.includes(fn.name)) : open
}

/**
 * Les noms des fonctions servies à un assistant : la description d'un tableau (`read`, `table.schema`) ne cite
 * `table.write`, `table.claim` ou `table.release` que s'ils y sont (E07-S01, N15), celle d'un outil ne cite que
 * celles-là.
 */
export function catalogNames(): ReadonlySet<string> {
  return new Set(assistantFunctions().map((fn) => fn.name))
}

export function findFunction(functions: readonly CatalogFunction[], name: string): CatalogFunction | null {
  const wanted = name.trim()
  return functions.find((fn) => fn.name === wanted) ?? null
}

/**
 * Le suffixe de l'espace de noms où un connecteur décrit sert ses fonctions qui engagent ou détruisent (`act`) :
 * `<connecteur>_act.<fonction>` (`outils-mcp.md` § Lire et engager).
 */
export const ACT_SUFFIX = "_act"

/** Le nom `<espace>_act.<fonction>` d'un nom simple `<espace>.<fonction>` ; `null` pour un nom d'une autre forme. */
export function actName(name: string): string | null {
  const [space, fn, ...rest] = name.split(".")
  return space && fn && rest.length === 0 ? `${space}${ACT_SUFFIX}.${fn}` : null
}

/** Le nom qu'un assistant appelle d'une fonction déclarée : `<espace>_act.<fonction>` pour celle qui engage ou détruit. */
export function servedName(fn: { name: string; act: boolean }): string {
  return fn.act ? (actName(fn.name) ?? fn.name) : fn.name
}

/**
 * Les fonctions du paquet que `read` exécute (`outils-mcp.md` § Lire et engager) : une liste fermée de lectures sans
 * effet ni coût. Hors de la liste, de classe `read` pourtant : `node.export_tree`, qui écrit un fichier et rend une
 * adresse signée sur tout un sous-arbre, et `job.read`, qui fait le ménage des travaux de l'auteur avant de lire le sien.
 * Une fonction native ajoutée n'y entre que nommée ici.
 */
export const NATIVE_READ_RUNS: ReadonlySet<string> = new Set([
  "citation.cited_by",
  "comment.list",
  "connector.connect",
  "member.list",
  "node.access",
  "node.check",
  "node.count",
  "node.describe",
  "node.tree",
  "private_api.read",
  "table.aggregate",
  "table.rows",
  "table.schema",
  "team.shares",
])

/**
 * Une fonction que `read` exécute (`outils-mcp.md` § Lire et engager), toujours de classe `read` et servie hors de
 * l'espace `<connecteur>_act` : une fonction du paquet de la liste fermée (`NATIVE_READ_RUNS`) ; une fonction d'un
 * connecteur décrit marquée `free_read` par sa description (gratuite et sans effet, contrôlé par la fabrique) ; une
 * fonction de l'hôte, dont la classe suffit (le profil de son API impose une lecture en `GET`). Toute autre ne court que
 * par `call`.
 */
export function runsByRead(fn: CatalogFunction): boolean {
  if (fn.class !== "read" || (fn.name.split(".")[0] ?? "").endsWith(ACT_SUFFIX)) return false
  if (fn.origin === "paquet") return NATIVE_READ_RUNS.has(fn.name)
  if (fn.origin === "connecteur") return fn.freeRead === true
  return true
}

/**
 * Une fonction dont l'appel est un geste, journalisé avant de partir (`journal-started.ts`) : elle écrit, envoie ou
 * détruit par sa classe ou son espace `<connecteur>_act`, ou, native, n'est pas dans la liste fermée des lectures sans effet.
 */
export function isGesture(fn: CatalogFunction): boolean {
  if (fn.class !== "read" || (fn.name.split(".")[0] ?? "").endsWith(ACT_SUFFIX)) return true
  return fn.origin === "paquet" && !NATIVE_READ_RUNS.has(fn.name)
}

/** Nom de fonction (`table.rows`) plutôt que chemin de nœud (`ventes/relance_devis`). */
export function looksLikeFunction(path: string): boolean {
  return /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(path.trim())
}

/** Native et ERP : toujours actives ; fonction de connecteur : seulement s'il est activé (H81). */
export function isActive(fn: CatalogFunction, activeConnectors: ReadonlySet<string>): boolean {
  return fn.origin !== "connecteur" || activeConnectors.has(fn.connector)
}

/**
 * Une fonction qui ne s'appelle que par un compte : celle d'un connecteur, sauf un connecteur sans clé (`auth: none`,
 * `isKeylessConnector`, ou ce que porte la fonction d'un connecteur privé) ; les fonctions du paquet et de l'ERP
 * s'appellent sans compte. Le classement des propositions met devant celles que la personne peut appeler
 * (`rankFunctions`, `usable`).
 */
export function needsAccount(fn: CatalogFunction): boolean {
  return fn.origin === "connecteur" && !(fn.privateConnector ? fn.privateConnector.keyless : isKeylessConnector(fn.connector))
}

/** Mots de 3 lettres au moins, sans casse ni accent (`normalizeTitle`, comme les noms d'équipes et de comptes). */
function words(text: string): string[] {
  return normalizeTitle(text)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2)
}

/** Un mot de 3 lettres se compare entier ; un mot plus long, par préfixe dans les deux sens. */
function matches(wanted: string, found: string): boolean {
  return found === wanted || (wanted.length > 3 && (found.startsWith(wanted) || wanted.startsWith(found)))
}

/**
 * Recherche lexicale (nom, connecteur, description) : score = part des mots de la requête trouvés ; à score égal, par
 * nom. `hits` : le nombre de mots trouvés. Seul lecteur : les fonctions de l'hôte proches de la demande dans leur index
 * (`host-api/index-view.ts`) ; `context` et `find` classent par `rankFunctions` (`ranking.ts`).
 */
export function searchFunctions(
  functions: readonly CatalogFunction[],
  query: string,
  limit: number,
): { fn: CatalogFunction; score: number; hits: number }[] {
  const wanted = [...new Set(words(query))]
  if (wanted.length === 0) return []
  return functions
    .map((fn) => {
      const haystack = words(`${fn.name} ${fn.connector} ${fn.description}`)
      const hits = wanted.filter((word) => haystack.some((found) => matches(word, found)))
      return { fn, score: hits.length / wanted.length, hits: hits.length }
    })
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || a.fn.name.localeCompare(b.fn.name))
    .slice(0, limit)
}

/**
 * La description d'un connecteur déclaré (`ConnectorDefinition.description`, ou celle que porte la fonction d'un
 * connecteur privé), ce que l'outil est et quand s'en servir ; `null` pour une fonction d'une autre origine ou d'un
 * connecteur qui n'en déclare pas.
 */
export function connectorDescription(fn: CatalogFunction): string | null {
  if (fn.origin !== "connecteur") return null
  return fn.privateConnector ? fn.privateConnector.description : (declaredConnector(fn.connector)?.definition.description ?? null)
}

/**
 * Contrat servi par `read` (path = nom de la fonction) : ce qu'il faut pour appeler juste, et, pour une fonction d'un
 * connecteur qui la déclare, la description du connecteur, après celle de la fonction.
 */
export function describeFunction(fn: CatalogFunction, prefix: string): { text: string; data: Record<string, unknown> } {
  // Rendu des entrées des outils (`mcp/schemas.ts`), sans la clé `$schema`, mais côté entrée : ce que le
  // modèle écrit et que `call` valide, un champ à défaut facultatif (E08-S05, NH8 ; identique pour le paquet) ; le
  // JSON Schema d'un connecteur décrit tel quel.
  const schema = argumentsJsonSchema(fn.schema)
  const text = [
    `Function ${fn.name} (connector ${fn.connector}, origin ${fn.origin}, class ${fn.class}${fn.class === "sensitive" ? ": two-step confirmation" : ""})`,
    fn.description,
    ...about(fn),
    "Arguments (JSON Schema):",
    JSON.stringify(schema),
    "Examples:",
    ...fn.examples.map((args) => `${prefix}_call {"function": "${fn.name}", "arguments": ${JSON.stringify(args)}}`),
    "Possible refusals:",
    ...fn.refusals.map((refusal) => `- ${refusal}`),
  ].join("\n")
  const data = {
    function: fn.name,
    connector: fn.connector,
    class: fn.class,
    origin: fn.origin,
    arguments_schema: schema,
    examples: fn.examples,
  }
  return { text, data }
}

/** La ligne de la description du connecteur d'une fonction, dans son contrat ; rien sans elle. */
function about(fn: CatalogFunction): string[] {
  const description = connectorDescription(fn)
  return description === null ? [] : [`About the connector ${fn.connector}: ${description}`]
}

/** Au plus deux connecteurs cités, puis `table.rows` : trois noms au plus (N15). */
const MAX_EXAMPLE_CONNECTORS = 2

/**
 * Exemples cités par la description de `call` (H25, N15) : parmi les fonctions actives, par
 * connecteur activé trié par nom, la première fonction non sensible par nom, pour deux connecteurs au
 * plus ; puis `table.rows` s'il est actif. Jamais une fonction sensible, ni une fonction de l'ERP, qui
 * se trouve par `find` (E08-S05, NH6) : la description reste celle de l'organisation sans ERP.
 */
export function callExamples(functions: readonly CatalogFunction[], activeConnectors: ReadonlySet<string>): string[] {
  const active = functions.filter((fn) => isActive(fn, activeConnectors))
  const connectors = [...new Set(active.filter((fn) => fn.origin === "connecteur").map((fn) => fn.connector))].sort()
  const examples: string[] = []
  for (const connector of connectors) {
    if (examples.length === MAX_EXAMPLE_CONNECTORS) break
    const first = active
      .filter((fn) => fn.connector === connector && fn.class !== "sensitive")
      .map((fn) => fn.name)
      .sort()[0]
    if (first) examples.push(first)
  }
  if (active.some((fn) => fn.name === "table.rows" && fn.class !== "sensitive")) examples.push("table.rows")
  return examples
}
