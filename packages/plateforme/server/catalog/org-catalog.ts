// Le catalogue d'une organisation (`fonctions-d-un-hote.md` § Source par organisation) : celui de l'instance
// (`assistantFunctions`), puis les fonctions de l'API de l'hôte de l'organisation (`host-api/`), qui y entrent comme des
// fonctions de l'ERP, puis celles de ses connecteurs privés (`private-connectors/served.ts`), d'origine connecteur, vues
// de ses membres seuls (`connecteurs-prives-exposition.md` § Exposition). Lu par les portes qui servent un assistant dans une
// organisation : `read` d'une fonction, `call` et le contrôle d'une procédure, entier ; `find`, `read functions` et
// `context`, filtré par la liste de la personne (`visibleOrgFunctions`, § Visibilité par personne). Module à part : le
// registre reste synchrone et sans base.
import { PREFIX } from "@otomata_tech/connectors/custom-api"
import { loadOpenConnectors } from "../connectors/activations"
import { openedFunctions } from "../connectors/openings"
import type { PlatformDb } from "../db"
import { functionCatalog } from "../find"
import { hostCatalogLines, visibleHostFunctions } from "../host-api/index-view"
import { hostApiFunctions } from "../host-api/service"
import { hostVisibility, type HostViewer, type HostVisibility } from "../host-api/visibility"
import type { Identity } from "../identity"
import { oidcMode } from "../issuer"
import { namedConnector, privateCatalogFunctions, servedPrivateConnectors } from "../private-connectors/served"
import type { ToolOutput } from "../tool-output"
import { contractNames } from "./contracts"
import type { CatalogFunction } from "./define"
import { assistantFunctions, isActive, staffFunctions } from "./registry"

/**
 * Le catalogue de l'instance pour une personne : ses fonctions réservées à l'équipe plateforme n'y sont que pour elle, et
 * celles d'un connecteur « sur ouverture », que s'il est ouvert à son organisation.
 */
function instanceFunctions(db: PlatformDb, identity: Identity): Promise<CatalogFunction[]> {
  return openedFunctions(db, identity.org.id, identity.isStaff ? [...assistantFunctions(), ...staffFunctions()] : assistantFunctions())
}

/**
 * Ce que voit l'assistant dans l'organisation de `identity` : l'instance, puis l'API de son hôte, puis ses connecteurs
 * privés. Sans émetteur OIDC, une instance n'a aucune API d'hôte (l'échange de jeton en exige un, le rafraîchissement
 * refuse le document) : elle n'est pas lue. Avec `names`, le catalogue où chercher ces seuls noms.
 */
export async function orgAssistantFunctions(db: PlatformDb, identity: Identity, names?: readonly string[]): Promise<CatalogFunction[]> {
  const own = await instanceFunctions(db, identity)
  const served = oidcMode() ? [...own, ...(await hostApiFunctions(db, identity))] : own
  // Pour des noms donnés (`call`, `read`, une procédure) : une fonction privée est servie sous le préfixe réservé, d'autres
  // noms ne les lisent pas.
  if (names !== undefined && !names.some((name) => name.trim().toLowerCase().startsWith(PREFIX))) return served
  return [...served, ...privateCatalogFunctions(await servedPrivateConnectors(db, identity), served)]
}

/**
 * Le catalogue que la personne voit : celui de l'instance et des connecteurs privés de l'organisation (`instance`), les
 * fonctions de l'hôte de sa liste, et cette visibilité (`visibility`), dont l'index dit la raison quand la liste est
 * indisponible.
 */
export type VisibleOrgFunctions = { instance: CatalogFunction[]; host: CatalogFunction[]; visibility: HostVisibility }

/**
 * Ce que l'index montre à la personne (`find`, `read functions`, `context`) : l'instance et les connecteurs privés de
 * l'organisation, puis les seules fonctions de l'hôte que sa liste (`/me/functions`) nomme ; une liste indisponible n'en
 * montre aucune. Les fonctions de l'hôte ne se lisent que pour cette liste, ou, liste indisponible, pour écarter une
 * fonction privée qui prendrait un de leurs noms quand un connecteur privé est servi. Le routage seul : `call` lit
 * `orgAssistantFunctions`, et l'hôte décide.
 */
export async function visibleOrgFunctions(db: PlatformDb, identity: Identity, viewer: HostViewer): Promise<VisibleOrgFunctions> {
  const [visibility, served] = await Promise.all([hostVisibility(db, identity, viewer), servedPrivateConnectors(db, identity)])
  const readHost = visibility.kind === "visible" || (visibility.kind === "unavailable" && served.length > 0)
  const hostFunctions = readHost ? await hostApiFunctions(db, identity) : []
  const host = visibility.kind === "visible" ? visibleHostFunctions(hostFunctions, visibility) : []
  const instance = await instanceFunctions(db, identity)
  return { instance: [...instance, ...privateCatalogFunctions(served, [...instance, ...hostFunctions])], host, visibility }
}

/**
 * `read functions` : les fonctions actives de l'instance, puis celles de l'hôte que la liste de la personne nomme, par
 * famille (`fonctions-d-un-hote-index.md` § Visibilité par personne) ; une liste indisponible dit sa raison. `section` : un
 * connecteur (un connecteur privé par sa clé ou par son espace déclaré, `namedConnector`), ou l'API de l'hôte par son
 * nom, quand la liste entière dépasse 45 000 caractères (`functionCatalog`).
 */
export async function readFunctionCatalog(db: PlatformDb, identity: Identity, viewer: HostViewer, section?: string): Promise<ToolOutput> {
  const [{ instance, host, visibility }, active] = await Promise.all([visibleOrgFunctions(db, identity, viewer), loadOpenConnectors(db, identity.org.id)])
  const prefix = identity.org.prefix
  // Un connecteur privé se lit aussi par son espace déclaré ; un nom que sert l'API de l'hôte reste le sien.
  const wanted = section?.trim().toLowerCase()
  const named = wanted ? (await namedConnector(db, identity, wanted, [...new Set(host.map((fn) => fn.connector))])).connector : section
  return functionCatalog(instance.filter((fn) => isActive(fn, active)), contractNames(), prefix, { host: { functions: host, lines: hostCatalogLines(visibility, prefix) }, section: named })
}
