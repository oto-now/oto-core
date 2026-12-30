// La source des connecteurs décrits que l'hôte déclare (`registerConnectors`, `connectors/declaration.ts`) : leurs
// définitions et les fonctions qu'en tire le moteur, lues par le registre à chaque appel (`catalogFunctions`), et
// l'origine de retour commune de leurs consentements, lue par le consentement (`connectors/consent.ts`). Module à
// part, sans import à l'exécution, comme `erp-source.ts` : logée dans `declaration.ts`, qui lit le registre pour
// valider, elle ferait s'importer registre et déclaration.
import type { ConsentNotice } from "../../schemas/connectors"
import type { PreparedAuth } from "../connectors/auth"
import type { ConnectorDefinition, ConnectorView, HostCredentialReader, HostedLinkProvider, OAuthApplication } from "../connectors/definition"
import type { PreparedFunction } from "../connectors/engine"
import type { FilePicker } from "../connectors/file-picker"
import type { HostedTerms } from "../connectors/hosted-terms-declaration"
import type { SharingNotice } from "../connectors/sharing-notice"
import type { CatalogFunction } from "./define"

/**
 * Un accès d'un connecteur déclaré, ce par quoi un compte s'ouvre : son nom et son libellé (`null` tous deux pour un
 * connecteur à un seul accès), le connecteur tel qu'il le voit (`definition` : son `auth`, son `credential`, ses
 * `modes`), son authentification préparée (les champs du compte qu'elle exige), et la fonction préparée de sa sonde
 * (`probeAccount`), `null` sans sonde. Pour `oauth2_user` : la fonction préparée qui nomme qui a consenti (`identity`) et
 * l'application OAuth que l'hôte a fournie (`application`, `null` sans elle) ; `null` toutes deux pour une autre
 * authentification. Le lecteur des champs `holder: host` (`hostCredentials`) et le port du branchement hébergé d'un
 * connecteur à `accountIdentity` (`hostedLinks`), et le texte à accepter avant lui (`hostedTerms`), fournis par l'hôte ;
 * `null` sans eux. Le texte que la personne lit avant son consentement (`consentNotice`), fourni par l'hôte pour un accès
 * `oauth2_user` ; `null` sinon.
 */
export type DeclaredAccess = {
  name: string | null
  label: string | null
  definition: ConnectorView
  auth: PreparedAuth
  probe: PreparedFunction | null
  identity: PreparedFunction | null
  application: OAuthApplication | null
  hostCredentials: HostCredentialReader | null
  hostedLinks: HostedLinkProvider | null
  hostedTerms: HostedTerms | null
  consentNotice: ConsentNotice | null
}

/**
 * Un connecteur déclaré : sa définition telle que l'hôte l'a passée, ses accès (un seul, sans nom, ou chacun de ceux
 * de `accesses`, dans leur ordre) et ses fonctions au contrat du catalogue, communes à ses accès. `sharingNotice` : le
 * rappel de l'hôte à confirmer avant de partager un compte ; absent d'un connecteur privé. `filePicker` : le
 * sélecteur de fichiers que l'hôte lui donne ; absent, rien n'en est servi. `translatedDescription` : sa description dans la langue des
 * écrans, donnée par l'hôte ; absente d'un connecteur privé.
 */
export type DeclaredConnector = {
  definition: ConnectorDefinition
  accesses: readonly DeclaredAccess[]
  functions: readonly CatalogFunction[]
  sharingNotice?: SharingNotice | null
  translatedDescription?: string | null
  filePicker?: FilePicker
}

/**
 * Les connecteurs que voit une organisation : ceux de l'instance, et, pour une vue d'organisation
 * (`private-connectors/served.ts`), ses connecteurs privés, sous leur clé interne. Construite par requête : aucune
 * organisation ne change la déclaration du processus. `declared` : le connecteur de ce nom ; `catalog` : les fonctions
 * qu'on y active ; `secretOrigin` : la liaison du secret d'un compte de ce connecteur (un connecteur privé : ses
 * origines, et leur rôle pour un consentement, `private-connectors/binding.ts`), `null` pour un connecteur de l'instance.
 */
export type ConnectorScope = {
  declared(name: string): DeclaredConnector | null
  catalog(): readonly CatalogFunction[]
  secretOrigin(name: string): string | null
}

let declared: readonly DeclaredConnector[] = []
let returnOrigin: string | null = null
let privateApplications: ReadonlyMap<string, PrivateApplication> = new Map()

/**
 * L'application OAuth que l'hôte fournit à un connecteur privé (`privateOauthApplications`) : le client, le secret, et la
 * liaison pour laquelle il la donne (`private-connectors/binding.ts`), hors de laquelle elle ne part jamais.
 */
export type PrivateApplication = OAuthApplication & { readonly boundTo: string }

/** Les connecteurs déclarés, dans l'ordre de la déclaration. */
export function declaredConnectors(): readonly DeclaredConnector[] {
  return declared
}

/** Le connecteur déclaré de ce nom, ou `null`. */
export function declaredConnector(name: string): DeclaredConnector | null {
  return declared.find((connector) => connector.definition.name === name) ?? null
}

/**
 * Vrai pour un connecteur de l'instance dont les comptes ne se partagent jamais (`accountsNeverShared`,
 * `droits-d-acces.md` § Compte jamais partagé) : la seule lecture de la marque, pour le calcul des niveaux, les services
 * et l'écran. Un connecteur privé, servi sous sa clé interne, n'en déclare pas.
 */
export function accountsNeverShared(name: string): boolean {
  return declaredConnector(name)?.definition.accountsNeverShared === true
}

/** Le rappel de l'hôte à confirmer avant de partager un compte personnel de ce connecteur, ou `null`. */
export function sharingNoticeOf(name: string): SharingNotice | null {
  return declaredConnector(name)?.sharingNotice ?? null
}

/** L'accès de ce nom d'un connecteur déclaré (`null` : celui d'un connecteur à un seul accès), ou `null`. */
export function declaredAccess(connector: DeclaredConnector, access: string | null): DeclaredAccess | null {
  return connector.accesses.find((candidate) => candidate.name === access) ?? null
}

/**
 * Remplace toute la source ; seul appelant : `registerConnectors`, la liste entière et l'origine de retour commune
 * (`null` : aucune) et les applications des connecteurs privés, par clé, validées.
 */
export function replaceDeclaredConnectors(connectors: readonly DeclaredConnector[], consentReturn: string | null, applications: ReadonlyMap<string, PrivateApplication>): void {
  declared = [...connectors]
  returnOrigin = consentReturn
  privateApplications = applications
}

/**
 * L'application OAuth que l'hôte fournit à ce connecteur privé, seulement sous la liaison pour laquelle il la donne ;
 * `null` : aucune, celle que l'organisation enregistre vaut.
 */
export function hostPrivateApplication(served: { key: string; origin: string }): OAuthApplication | null {
  const given = privateApplications.get(served.key)
  return given !== undefined && given.boundTo === served.origin ? { clientId: given.clientId, clientSecret: given.clientSecret } : null
}

/**
 * L'origine de retour commune des consentements que l'hôte déclare (`consentReturnOrigin`, `https://app.example.com`) :
 * le tiers y renvoie le navigateur, qui repart vers l'adresse de l'organisation retenue par la demande. `null` : aucune,
 * le tiers renvoie à l'adresse de chaque organisation.
 */
export function consentReturnOrigin(): string | null {
  return returnOrigin
}
