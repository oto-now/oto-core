// Ce que fait `connector.connect` (`catalog/connector-connect.ts`, `connexion-par-l-agent.md` § Fonction) : le plan de
// la connexion (`planConnection`), dit comme les refus (`actionSentence`), ou le compte qui marche déjà dans l'espace
// (`gesture: "none"`). À part du contrat de la fonction, que le registre lit au chargement : ce module lit les comptes
// et les déclarations, qui lisent le registre ; la fonction le charge à l'appel, sans cycle d'imports évalués.
import type { ConnectorConnectArgs } from "../../schemas/connectors"
import type { CallAccount, CallAccountOwner } from "../calls"
import type { FunctionContext, FunctionOutput } from "../catalog/define"
import { namedConnector } from "../private-connectors/served"
import { byHostApplication, openAccesses, requestedAccess } from "./accesses"
import { connectorAccounts, type ConnectorAccount } from "./accounts"
import { actionSentence, planConnection, type ConnectionPlan } from "./connect-link"
import { parseSpace, spaceParam } from "./connect-url"
import { FULL_LEVEL } from "./levels"

/** Le compte est-il celui de l'espace du plan : le sien, celui de l'organisation, ou celui de l'équipe nommée. */
function inSpace(account: ConnectorAccount, plan: ConnectionPlan, userId: string): boolean {
  const { owner } = account
  if (plan.space.kind === "user") return owner.kind === "user" && owner.userId === userId
  if (plan.space.kind === "org") return owner.kind === "org"
  return owner.kind === "team" && owner.teamId === plan.team?.id
}

/**
 * Le compte rendu à l'assistant : celui des données d'un appel (`CallAccount`), sauf l'identifiant de sa personne, qu'un
 * client MCP ne reçoit jamais (`{kind: "user", name, yours}`, comme les noms des administrateurs d'un refus). Les données
 * d'un appel le gardent : le journal en lit qui a prêté le compte (`lender`).
 */
type ConnectedAccount = Omit<CallAccount, "owner"> & { owner: Exclude<CallAccountOwner, { kind: "user" }> | { kind: "user"; name: string; yours: boolean }; accessLevel?: string }

/**
 * Le compte qui marche déjà dans l'espace du plan, pour l'accès du plan : actif, sans marque, dont la personne
 * n'est pas partie ; `null` quand le connecteur est éteint (le geste reste l'activation), quand l'application OAuth d'un
 * connecteur privé manque ou est à ressaisir (aucun compte n'y sert), ou qu'aucun ne marche.
 */
async function workingAccount(context: FunctionContext, plan: ConnectionPlan): Promise<ConnectedAccount | null> {
  if (plan.gesture === "admin_activation" || plan.application) return null
  const { identity } = context
  const wanted = plan.access?.name
  const found = (await connectorAccounts(context.db, identity, plan.connector)).find(
    (account) =>
      account.status === "active" && !account.mark && account.ownerLeft !== true && (!wanted || account.access === wanted) && inSpace(account, plan, identity.user.id),
  )
  if (!found) return null
  const { owner } = found
  return {
    id: found.id,
    label: found.label,
    mode: found.mode,
    ...(found.accessLevel && found.accessLevel !== FULL_LEVEL ? { accessLevel: found.accessLevel } : {}),
    owner: owner.kind === "user" ? { kind: "user", name: identity.user.name, yours: true } : { kind: owner.kind, description: owner.description },
  }
}

export async function runConnectorConnect(context: FunctionContext, args: ConnectorConnectArgs): Promise<FunctionOutput> {
  // Un connecteur privé se nomme aussi par son espace déclaré : la suite ne voit que sa clé (`namedConnector`).
  const { connector, scope } = await namedConnector(context.db, context.identity, args.connector)
  // Un connecteur à plusieurs accès ouverts se connecte par l'accès nommé, jamais par un accès choisi à la place de la personne.
  const declared = scope.declared(connector)
  const open = declared ? openAccesses(declared, byHostApplication(scope, connector)) : []
  if (declared && !args.access && open.length > 1) requestedAccess(declared, undefined, open)
  const plan = await planConnection(context, { connector, access: args.access, ...(args.space ? { space: parseSpace(args.space) } : {}) })
  const space = spaceParam(plan.space)
  const account = await workingAccount(context, plan)
  if (account) {
    const narrow = account.accessLevel ? ` It is connected at the access level « ${account.accessLevel} »: to allow more, ask the user to connect it again at a wider level: open ${plan.url}` : ""
    return {
      text: `${plan.label} is already connected (${space}): account « ${account.label} ». Call its functions; name the account if several serve.${narrow}`,
      data: { gesture: "none", connector: plan.connector, ...(plan.access?.name ? { access: plan.access.name } : {}), space, account },
    }
  }
  return {
    text: `Connecting ${plan.label} (${space}). ${plan.application ? `${plan.application.said} ` : ""}${actionSentence(plan, context.identity.org.name)}`,
    data: {
      ...(plan.application ? { reason: plan.application.reason } : {}),
      url: plan.url,
      gesture: plan.gesture,
      connector: plan.connector,
      ...(plan.access?.name ? { access: plan.access.name } : {}),
      space,
      by: plan.byCaller ? "user" : "administrator",
      ...(plan.administrators.length > 0 ? { administrators: plan.administrators } : {}),
    },
  }
}
