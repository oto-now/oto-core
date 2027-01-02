// Les comptes d'un connecteur dont chaque personne connecte le sien : à consentement (`oauth2_user`,
// `connecteurs-et-comptes.md` § Consentement d'une personne) ou à compte rattaché (`accountIdentity`, § Compte de
// l'hôte et compte rattaché). Un tel compte est le compte personnel de qui l'a connecté ; ses appels le prennent sans
// le nommer, comme tout compte personnel de l'appelant (`droits-d-acces.md` § Partage d'un compte de connecteur) ; faute
// de compte, la personne connecte le sien, ou reconnecte celui que le tiers ne reconnaît plus. Partagé, il sert à qui
// le reçoit comme tout compte personnel : nommé (`account`), sous la règle d'accès posée (H83). Lu par la résolution du
// compte (`resolution.ts`), les lignes de `context` (`lines.ts`) et le renouvellement d'un consentement
// (`account-secret.ts`) : sans ce module, chacun redirait ses refus.
import { declaredConnector, type ConnectorScope } from "../catalog/connector-source"
import { PlatformError } from "../errors"
import type { AccountOwner } from "./account-rows"
import type { ConnectorAccount } from "./accounts"
import { connectRefusal, ownerNameOf, refusalFromPlan, type ConnectionPlan, type ConnectWhere } from "./connect-link"

/**
 * Un connecteur dont chaque personne peut connecter le sien (consentement `oauth2_user`, par son seul accès ou par l'un
 * de ses accès ; compte rattaché `accountIdentity`) : faute de compte, son refus dit à la personne de connecter le sien
 * plutôt que d'en demander un à un administrateur. `scope` : la vue où le lire, celle de l'organisation pour un
 * connecteur privé.
 */
export function isPersonalConnector(connector: string, scope: Pick<ConnectorScope, "declared"> = { declared: declaredConnector }): boolean {
  const declared = scope.declared(connector)
  return declared?.accesses.some((access) => access.auth.kind === "user_consent") === true || declared?.definition.accountIdentity !== undefined
}

/**
 * Ce qui manque à un compte à consentement ou rattaché à reconnecter (`status_reason` : la raison), à la résolution comme
 * au renouvellement ; l'action et l'adresse viennent de `connect-link.ts`.
 */
export function reconnectSaid(connector: string, label: string, reason: string | null, own = true): string {
  const why = reason ? `: ${reason}` : ""
  return own ? `Your ${connector} account « ${label} » must be connected again${why}.` : `The ${connector} account « ${label} » must be connected again${why}.`
}

/**
 * Un compte d'un connecteur privé que sa version servie ne peut plus servir (`account-outdated.ts`), nommé par l'appel ou
 * seul de la personne : la vraie raison. Se connecter de nouveau peut ouvrir un autre compte ; la phrase ne promet donc pas
 * que celui-ci revienne.
 */
export function noLongerServes(account: Pick<ConnectorAccount, "label" | "statusReason">): string {
  return `Account « ${account.label} » no longer serves: ${account.statusReason ?? "its connector changed"}.`
}

/**
 * Le refus d'un appel sans compte de la personne, la connexion décidée (`plan`) : aucun, elle connecte le sien ; le sien
 * en erreur, elle le reconnecte ; le sien mis de côté par un changement de mode, elle en connecte un. `shared` : la phrase et les précisions qui nomment les comptes personnels partagés avec
 * elle (`resolution.ts`).
 */
export function consentRefusal(plan: ConnectionPlan, orgName: string, account: ConnectorAccount | null, shared: { text: string; details?: Record<string, unknown> }): PlatformError {
  const { connector } = plan
  if (account) {
    const said = account.outdated === "mode" ? noLongerServes(account) : reconnectSaid(connector, account.label, account.statusReason ?? null)
    return refusalFromPlan(plan, orgName, { reason: "reconnect", said, shared })
  }
  const said = `No ${connector} account of yours is connected: each person connects their own to ${connector}.`
  return refusalFromPlan(plan, orgName, { reason: "no_account", said, shared })
}

/**
 * Le refus d'une fonction que le niveau d'accès du compte ne couvre pas (`access_level_denied`, avec ce niveau), rien n'étant
 * parti : sa personne seule le reconnecte à un autre niveau, qu'elle choisit sur la page de l'adresse. `owner` : son nom,
 * quand le compte est partagé par une autre. Le refus ne nomme ni droit ni scope du tiers.
 */
export function outsideLevelRefusal(plan: ConnectionPlan, orgName: string, account: ConnectorAccount, { owner, shared }: { owner?: string; shared?: { text: string; details?: Record<string, unknown> } }): PlatformError {
  const level = account.accessLevel ?? null
  const said = `The ${plan.connector} account « ${account.label} » is connected at the access level « ${level} », which does not allow this function: nothing was sent. It must be connected again at a wider level, chosen on the page of the link.`
  const refusal = refusalFromPlan(plan, orgName, { reason: "access_level", said, ...(owner === undefined ? {} : { owner }), ...(shared ? { shared } : {}) })
  return new PlatformError(refusal.code, refusal.message, { ...refusal.details, refusal: "access_level_denied", level })
}

/**
 * Le refus d'un compte à reconnecter de l'appel, avec l'adresse de la connexion (`connect-link.ts`) : à transmettre à
 * la personne à qui il est, nommée par l'annuaire, quand il est partagé par une autre. Un compte personnel partagé
 * n'est jamais celui d'une personne partie (`chooseAccount`) : un propriétaire absent de l'annuaire est une faute.
 */
export function reconnectRefuser(where: ConnectWhere, connector: string, account: { id: string; access?: string; owner: AccountOwner }, own: boolean) {
  return async (said: string) => {
    const base = { reason: "reconnect" as const, connector, access: account.access ?? null, said }
    if (own || account.owner.kind !== "user") return connectRefusal(where, base)
    return connectRefusal(where, { ...base, owner: await ownerNameOf(where, account) })
  }
}

/**
 * Le refus d'un consentement ou d'un appel à un connecteur privé dont l'application OAuth manque ou est à ressaisir
 * (`private-connectors/application.ts`) : rien n'est parti ; le plan de la connexion dit l'état, l'écran Connecteurs et les
 * administrateurs à qui demander (`application_missing`, `application_stale`).
 */
export function applicationUnavailable(where: ConnectWhere, connector: string, label: string): Promise<PlatformError> {
  return connectRefusal(where, { reason: "reconnect", connector, said: `${label} cannot be used for now, nothing was sent.` })
}
