// Le secret et les réglages d'un compte réel (`connecteurs-et-comptes.md` § Comptes à plusieurs champs et réglages) :
// la saisie par qui gère le compte (`setAccountSecret`, de l'écran Connecteurs ou d'un service), qui fusionne avec ce
// qui est posé ; le compte ouvert pour un appel (`liveCredential`, lu par `runCall` et par la sonde, `probe.ts`). Les
// champs sont contrôlés contre la déclaration du connecteur, chiffrés ensemble (`vault.ts`) ; les réglages restent en
// clair ; le jeton d'un échange est chiffré à part (`token_ciphertext`, `token-store.ts`), pour qu'un renouvellement
// n'écrase jamais une saisie. Ses écritures (secret, réglages, jetons, droits accordés, état, marque) courent sous le rôle du serveur
// (`inTransaction(…, "server")`), seul à pouvoir les faire, après la décision du service. Sans ce module, un compte ne
// porterait qu'un jeton posé par l'outillage. Rien du secret n'est jamais rendu, ni par un résultat, ni par un refus,
// ni par un log.
import { mergeCredential } from "../../cli/vault.mjs"
import type { AccountMode, ConnectorAccountForm } from "../../schemas"
import { accountSecretSchema } from "../../schemas/connectors"
import { describeOwner } from "../access"
import { declaredConnectors, type ConnectorScope, type DeclaredAccess, type DeclaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, isPlatformError, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { cut } from "../journal"
import { isJsonObject } from "../json"
import { connectorApplicationStates } from "../private-connectors/application"
import { isConsentBinding } from "../private-connectors/binding"
import { connectorScopeFor, servedPrivateConnectors } from "../private-connectors/served"
import type { Tx } from "../sql"
import { accountAccess, applicationMissing, lacksApplication } from "./accesses"
import { formOwnerKinds } from "./account-owners"
import { takenBackGuard } from "./account-changes"
import { accountOwner, type AccountOwner } from "./account-rows"
import { managedAccount, refuseLinkedId, summary, type AccountSummary } from "./accounts"
import { accessAsk, agreementIn, attachAgreement, awaitsAgreement, requireAccountAgreement } from "./agreement"
import { agreementsDue } from "./agreement-pending"
import { requiredFields, type AccountCredential, type ConsentApplication, type ConsentCredential } from "./auth"
import { accountMode } from "./modes"
import { accountMarker, keyRefuser, type CredentialUse, type MarkRemedy } from "./account-marker"
import type { ConnectWhere } from "./connect-link"
import { reconnectRefuser, reconnectSaid } from "./consent-accounts"
import { loginSettings } from "./consent-address"
import { changedSince } from "./consent-application"
import { keptLevel, levelsOnForm } from "./consent-level"
import { accountFieldNames, hostFieldsOf, readHostFields } from "./host-fields"
import { fieldsOf, keptElsewhere, keyGoesElsewhere } from "./key-destination"
import { linkedIdOf } from "./linked-id"
import { forgetAfterEntry, requireUnmarkedSession } from "./session-login"
import { readWithKey } from "./account-setting-read"
import { accountSettings, checkedSettings, settingOnForm } from "./settings"
import { heldApplicationOf, type HeldApplication } from "./account-application"
import { outsideDomains } from "./opening-domains"
import { hiddenAmong, loadOpenings } from "./openings"
import { tokenStore, type OpenedSecret } from "./token-store"
import { decryptCredential, encryptCredential } from "./vault"

/** Ce que l'appel lit d'un compte résolu pour l'ouvrir ; `access` : celui qu'il retient, pour un connecteur à plusieurs. */
export type CallAccount = { id: string; label: string; access?: string; mode: AccountMode; owner: AccountOwner }

/**
 * Le chiffré du secret, les réglages, les champs posés, la version de la dernière saisie, l'origine pour laquelle le
 * secret a été posé (`secret_origin`, celui d'un connecteur privé), la marque d'un compte, le niveau
 * d'accès qu'il garde, l'application de l'organisation qui l'a connecté, et si l'adresse vérifiée de l'appelant, celle de sa session, est dans les domaines de l'ouverture
 * (`in_domains` ; toujours vrai d'un compte connecté par l'application de l'hôte).
 */
type SecretRow = { secret: string | null; settings: Record<string, string>; secret_fields: string[]; secret_updated_at: string | null; secret_origin: string | null; mark: unknown; access_level: string | null; application_id: string | null; in_domains: boolean }

function secretRow(db: PlatformDb, service: string, id: string): Promise<SecretRow | undefined> {
  return inTransaction(db, `${service}: account_secret`, (sql) => sql<SecretRow[]>`
    select platform.account_secret(${id}) as secret, a.settings, a.secret_fields, to_json(a.secret_updated_at) #>> '{}' as secret_updated_at,
           a.secret_origin, a.health -> 'mark' as mark, a.access_level, a.application_id,
           a.application_id is null or platform.email_in_domains(auth.jwt() ->> 'email', o.domains) as in_domains
      from platform.accounts a
      left join platform.connector_openings o on o.org_id = a.org_id and o.connector = a.connector
     where a.id = ${id}`).then(([row]) => row)
}


/**
 * Le connecteur déclaré d'un compte réel, dans la vue de son organisation ; un connecteur que l'hôte ne déclare plus, ou
 * un connecteur privé retiré, n'a ni champs ni réglages.
 */
function declaredOf(connector: string, scope: ConnectorScope): DeclaredConnector {
  const declared = scope.declared(connector)
  if (!declared) throw new PlatformError("invalid_arguments", `Connector ${connector} is not declared by this application: its accounts have no fields to set.`)
  return declared
}

/** Une valeur saisie, et non un effacement (`null` ou vide : `mergeCredential`). */
const isPosed = (value: string | null) => value !== null && value !== ""

/**
 * Pose le secret et les réglages d'un compte réel : réservé à qui le gère (niveau 3, comme `disableAccount`), décidé
 * avant l'écriture. La saisie fusionne avec ce qui est posé : un champ ou un réglage absent est gardé, `null` ou vide
 * l'efface. Un réglage qui change l'origine où part la clé (`key-destination.ts`) la redemande : un champ secret posé et non
 * ressaisi refuse la saisie (`key_for_new_address`), rien n'est écrit. Champs et réglages sont contrôlés contre la déclaration du connecteur ; les champs sont chiffrés ensemble,
 * et le jeton d'un échange est effacé (il découlait de l'ancienne saisie). Une saisie concurrente entre la lecture et
 * l'écriture est refusée (`stale_revision`). Le dernier test du compte (`lastProbe`) s'efface : il portait sur l'ancienne
 * saisie ; un jeton renouvelé (consentement, échange) n'y touche pas. Pour une connexion par session, la marque de l'ancien mot
 * de passe se lève quand un mot de passe est saisi, et seulement alors (`forgetAfterEntry`). Rien du secret n'est rendu. Refus : inconnu ou invisible (`not_found`),
 * non géré (`forbidden`), compte simulé, connecteur non déclaré, champ ou réglage inconnu ou invalide, champ que
 * fournit l'hôte (`holder: host`), identifiant chez un tiers (`linked_id`) (`invalid_arguments`). Le compte d'un
 * connecteur privé garde l'origine de la définition servie (`secret_origin`) : son secret n'est envoyé que là
 * (`liveCredential`) ; posé pour une autre origine, l'ancien secret n'est pas repris par la fusion, et ce que
 * l'ancienne connexion avait laissé (un état `error`, sa raison, des droits accordés) s'efface avec lui : une clé posée
 * sur le compte d'un consentement révolu resterait sinon en erreur pour toujours. Ce compte, mis de côté, n'était pas
 * compté : il le redevient, sous les capacités de l'hôte comme un compte de plus (`takenBackGuard`, `forbidden`) ;
 * désactivé, sa réactivation les contrôle. Une valeur posée, réglage compris, exige l'accord au texte de l'hôte, s'il en
 * déclare un (`requireAccountAgreement` : `forbidden`, `terms_required` avec l'adresse de la page, bâtie sur `options.origin`,
 * ou `owner_terms_required`). Un réglage lu avec la clé (`readFrom`) l'est à chaque clé posée, l'accord donné et le connecteur
 * ouvert (`requireUsableConnector`), sous la limite des essais : un échec, ou une autre valeur que celle du compte
 * (`conflict`, `setting_other_value`), refuse la clé et n'écrit rien ; effacer la clé garde la valeur. L'accord, un champ de
 * secret le range sur le compte, à la place de celui d'une autre personne ; un réglage seul, à côté des autres, et seulement si le compte branché n'en porte aucun au texte courant.
 */
export async function setAccountSecret(db: PlatformDb, identity: Identity, input: unknown, options: { origin?: string } = {}): Promise<AccountSummary> {
  refuseLinkedId(input, isJsonObject(input) && isJsonObject(input.input) ? input.input : null)
  const parsed = accountSecretSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const id = parsed.data.account_id
  const row = await managedAccount(db, identity, id, { service: "setAccountSecret", gesture: "Setting the secret of" })
  if (accountMode(row.mode) === "simule") throw new PlatformError("invalid_arguments", `Account « ${row.label} » is simulated: it has no secret.`)
  const scope = await connectorScopeFor(db, identity, row.connector)
  const declared = accountAccess(declaredOf(row.connector, scope), { label: row.label, access: row.access })
  const origin = scope.secretOrigin(row.connector)
  if (declared.auth.kind === "user_consent") {
    throw new PlatformError("invalid_arguments", `Account « ${row.label} » holds the tokens of a person's consent: it has no secret to set. Connect it again instead.`)
  }
  const fieldNames = accountFieldNames(declared.definition)
  const secret = parsed.data.input.secret ?? {}
  const fromHost = hostFieldsOf(declared.definition).find((field) => Object.hasOwn(secret, field.name))
  if (fromHost) throw new PlatformError("invalid_arguments", `Field ${fromHost.name} of ${row.connector} is provided by this application, never set on an account.`)
  const unknown = Object.keys(secret).find((name) => !fieldNames.includes(name))
  if (unknown !== undefined) throw new PlatformError("invalid_arguments", `Unknown field ${unknown} of ${row.connector}: its fields are ${fieldNames.join(", ")}.`)
  const settings = checkedSettings(declared, parsed.data.input.settings ?? {})
  // Effacer n'exige jamais d'accord ; poser une valeur l'exige, réglages compris.
  const posed = { secret: Object.values(secret).some(isPosed), settings: Object.values(settings).some(isPosed) }
  const ask = posed.secret || posed.settings ? accessAsk(declared) : null
  const acceptance = ask && (await requireAccountAgreement({ db, identity, origin: options.origin }, ask, { ...row, owner: accountOwner(row), keyed: true }, parsed.data.input.terms))
  const current = await secretRow(db, "setAccountSecret", id)
  // Un secret posé pour une autre origine ne part jamais vers la nouvelle : il ne se fusionne pas.
  const sameOrigin = origin === null || current?.secret_origin === origin
  const posedBefore = current?.secret && sameOrigin ? fieldsOf(declared, decryptCredential(id, current.secret)) : {}
  const before = current?.settings ?? {}
  const after = mergeCredential(before, settings)
  // De même des réglages d'un connecteur déclaré : la clé vaut pour l'origine où elle a été posée.
  const previous = keyGoesElsewhere(declared, before, after) ? keptElsewhere(declared, posedBefore, secret) : posedBefore
  const fields = mergeCredential(previous, secret)
  const read = posed.secret && missingField(declared, Object.keys(fields)) === null ? await readWithKey(db, identity, { declared, account: row, fields }) : null
  const ciphertext = Object.keys(fields).length > 0 ? encryptCredential(id, fields) : null
  // Un consentement d'avant la bascule d'un connecteur privé à la clé : les capacités de l'hôte, lues hors de la transaction.
  const admit = await takenBackGuard(db, identity, { ...row, secret_origin: current?.secret_origin ?? null }, origin)
  // Le dernier test portait sur l'ancienne saisie : il s'efface avec elle, dans la même transaction (`lastProbe` à `null`).
  const updated = await inTransaction(db, "setAccountSecret: accounts update", async (sql) => {
    await admit(sql)
    const written = await sql`
      update platform.accounts
         set secret_ciphertext = ${ciphertext}, secret_fields = ${Object.keys(fields).sort()}::text[], settings = ${sql.json({ ...after, ...(await read?.(sql)) })},
             secret_updated_at = now(), secret_origin = ${origin}, token_ciphertext = null, token_expires_at = null,
             token_obtained_at = null,
             status = case when not ${sameOrigin} and status = 'error' then 'active' else status end,
             status_reason = case when not ${sameOrigin} and status = 'error' then null else status_reason end,
             granted_scopes = case when ${sameOrigin} then granted_scopes else null end
       where id = ${id} and secret_updated_at is not distinct from ${current?.secret_updated_at ?? null}::text::timestamptz
       returning id`
    if (written.length === 0) return written
    await forgetAfterEntry(sql, id, declared.auth, secret)
    if (ask && acceptance) {
      const agreement = await agreementIn(sql, identity, ask, acceptance)
      if (posed.secret || (await awaitsAgreement(sql, id, ask))) await attachAgreement(sql, id, agreement.id, { replaces: posed.secret })
    }
    return written
  }, "server")
  // Aucune ligne après la décision : une autre saisie a été écrite depuis la lecture qui fonde la fusion.
  if (updated.length === 0) {
    console.error(`[platform] setAccountSecret: account ${id} changed since its secret was read`)
    throw new PlatformError("stale_revision", `Account « ${row.label} » was changed meanwhile. Reload it and enter its secret again.`)
  }
  return summary(row)
}

/**
 * Le formulaire du compte de chaque connecteur réel déclaré, tiré de sa déclaration, un par accès pour un connecteur à
 * plusieurs (`access`, son nom et son libellé) : les propriétaires qu'admettent les `modes` de l'accès
 * (`formOwnerKinds`), si sa sonde se joue (`probe`), les champs du secret que garde un compte (jamais ceux de l'hôte),
 * puis les réglages ; ce que l'écran Connecteurs montre pour créer un compte réel ou en saisir le secret. Un accès dont
 * les `modes` n'admettent ni `byo_user` ni `byo_org` (`platform` seul, servi par la clé de l'hôte) n'en a pas. Un accès
 * `oauth2_user` (`consent`) n'a ni champ ni réglage : chacun y connecte son compte par son consentement. Un connecteur à
 * `accountIdentity` (`hosted`) se branche par la personne, si l'hôte en a fourni le port (`ready`). Sans lecture de
 * base, sans rôle exigé : aucun secret n'y figure. Les connecteurs privés d'une organisation : `orgConnectorAccountForms`.
 */
export function connectorAccountForms(): ConnectorAccountForm[] {
  return declaredConnectors().flatMap((declared) => {
    const closed = declared.accesses.filter(lacksApplication).map(({ name }) => name)
    return connectorForms(declared.definition.name, declared).map((form) => (closed.includes(form.access?.name ?? null) ? { ...form, ready: false as const } : form))
  })
}

/**
 * Les formulaires de `connectorAccountForms` ouverts à l'organisation de `identity` (`openings.ts`), sans `ready` si elle
 * s'y connecte par sa propre application, et ceux des connecteurs privés qui lui sont servis, sous leur clé. Un privé à
 * consentement dit l'état de son application OAuth (`application`) : seule `ready` laisse quelqu'un s'y connecter ; il ne
 * révoque jamais (`consentOf`) : sans `revocable`. `agreement` : un texte reste à accepter (`agreementsDue`).
 */
export async function orgConnectorAccountForms(db: PlatformDb, identity: Identity): Promise<ConnectorAccountForm[]> {
  const served = await servedPrivateConnectors(db, identity)
  const applications = await connectorApplicationStates(db, identity, served.filter((item) => isConsentBinding(item.origin)))
  const formsOf = ({ key, connector }: (typeof served)[number]) => {
    const application = applications.get(key)
    return connectorForms(key, connector).map((form) => ({ ...form, revocable: undefined, ...(application ? { application } : {}) }))
  }
  const openings = await loadOpenings(db, identity.org.id)
  const hidden = hiddenAmong(openings)
  const due = await agreementsDue(db, identity, [...declaredConnectors().filter(({ definition }) => !hidden.has(definition.name)), ...served.map(({ connector }) => connector)])
  return [...connectorAccountForms().filter((form) => !hidden.has(form.connector)).map((form) => (openings.get(form.connector)?.application === "org" ? { ...form, ready: undefined } : form)), ...served.flatMap(formsOf)].map((form) => (due.has(form.connector) ? { ...form, agreement: true as const } : form))
}

/** L'échange peut remplacer le jeton de rafraîchissement saisi, et seul un compte garde le neuf : pas de sonde à blanc. */
export const testedOnAccountOnly = (auth: DeclaredAccess["auth"]): boolean => auth.kind === "refresh_token"

/** Les formulaires d'un connecteur déclaré, nommé `connector` (son nom, ou la clé d'un connecteur privé), un par accès. */
export function connectorForms(connector: string, declared: DeclaredConnector | null): ConnectorAccountForm[] {
  return (declared?.accesses ?? []).flatMap(({ name, label: accessLabel, definition, auth, hostedLinks, probe, application }) => {
      const ownerKinds = formOwnerKinds(definition)
      if (ownerKinds.length === 0) return []
      const fields = definition.credential.filter((field) => field.holder !== "host").map(({ name: field, label, secret }) => ({ name: field, label, secret }))
      return [
        {
          connector, label: definition.label,
          ...(name !== null && accessLabel !== null ? { access: { name, label: accessLabel } } : {}),
          consent: definition.auth.kind === "oauth2_user", ...levelsOnForm({ auth, definition, application }), ...(auth.kind === "user_consent" && auth.revoke !== null ? { revocable: true as const } : {}),
          ...(definition.accountIdentity ? { hosted: { ready: hostedLinks !== null } } : {}),
          ownerKinds,
          // La sonde à blanc refuse un mot de passe (`probe.ts`), et l'écran l'essaierait à chaque sortie de champ.
          probe: { available: probe !== null && auth.kind !== "session", balance: definition.probe?.balance !== undefined, ...(probe !== null && testedOnAccountOnly(auth) ? { accountOnly: true as const } : {}) },
          ...(declared?.translatedDescription && fields.length > 0 ? { description: declared.translatedDescription } : {}),
          fields,
          // L'adresse de connexion d'un consentement se saisit avec l'application, jamais avec un compte.
          settings: (auth.kind === "user_consent" ? [] : (definition.settings ?? [])).map(settingOnForm),
        },
      ]
    })
}

/** Le premier champ du compte exigé par l'authentification qui manque, nommé par son libellé ; `null` : aucun. */
export function missingField(declared: DeclaredAccess, present: readonly string[]): string | null {
  const own = accountFieldNames(declared.definition)
  const name = requiredFields(declared.auth).find((field) => own.includes(field) && !present.includes(field))
  return name === undefined ? null : (declared.definition.credential.find((field) => field.name === name)?.label ?? name)
}

/** Ce qu'un consentement ouvre : le connecteur vu par le moteur, l'application de l'hôte, ou celle que tient l'organisation (`held`). */
type ConsentOpening = { definition: DeclaredAccess["definition"]; auth?: DeclaredAccess["auth"]; application: ConsentApplication | null; held?: HeldApplication }

/** Une application partie ou périmée pendant un échange de jeton : dite sous le verrou, refusée une fois qu'il est rendu. */
const APPLICATION_LOST = "application_lost"

/**
 * Le consentement d'un compte `oauth2_user`, ouvert pour un appel : l'application OAuth de l'hôte, le jeton de
 * rafraîchissement (le secret du compte, `secret_ciphertext`), le jeton d'accès (`token_ciphertext`), et leurs
 * écritures. Un jeton de rafraîchissement rendu ne remplace celui qu'on a lu que s'il est encore en place
 * (`secret_updated_at` inchangé) ; sinon un autre renouvellement l'a déjà remplacé, et le sien est gardé. Un
 * consentement qui ne vaut plus passe le compte en `error`, la raison dans `status_reason`, s'il est encore actif (un
 * compte désactivé entre-temps le reste, avec sa raison) et sauf si une reconnexion l'a déjà remplacé ; ses jetons
 * restent, rien ne les purge. Le compte s'ouvre avec sa marque (`remedy` : le compte,
 * s'il est celui de l'appelant, et à qui demander). Pour un connecteur privé, ou un compte connecté par l'application de
 * l'organisation (`held`), l'application est la sienne, relue sous le verrou juste avant chaque échange : un jeton rangé sous une application neuve ne part
 * jamais avec l'ancienne, et une application retirée arrête l'échange.
 */
async function consentOpener(db: PlatformDb, remedy: MarkRemedy, opening: ConsentOpening, row: SecretRow | undefined): Promise<() => Promise<AccountCredential>> {
  const { definition, held, auth } = opening
  const application = held ? await inTransaction(db, "consent: OAuth application", held.read, "server") : opening.application
  if (typeof application === "string") throw await held?.unavailable(application)
  if (!application) throw applicationMissing(definition.label)
  const settings = auth?.kind === "user_consent" ? loginSettings(auth, application) : {}
  const { account, account: { id }, own } = remedy
  if (!row?.secret) throw await remedy.refuse(`Account « ${account.label} » is not connected yet.`)
  const level = await keptLevel(opening, row.access_level, remedy)
  const { secret: ciphertext, secret_updated_at: version } = row
  const mark = accountMarker(db, row.mark, remedy)
  return async () => {
    const fieldsIn = (cipher: string) => {
      const opened = decryptCredential(id, cipher)
      return "fields" in opened ? opened.fields : {}
    }
    const secret: OpenedSecret = { fields: fieldsIn(ciphertext), version, origin: held?.privateOrigin ?? null }
    // Un secret rouvert sous le verrou des échanges porte le jeton de rafraîchissement qu'un renouvellement concurrent a rangé.
    const reopen = (cipher: string) => {
      const fields = fieldsIn(cipher)
      consent.refreshToken = fields.refresh_token ?? null
      return fields
    }
    const store = tokenStore(db, { accountId: id, privateOrgId: held?.privateOrgId ?? null }, secret, held ? { reopen, underLock: (sql) => reread(sql, held) } : { reopen })
    const reread = async (sql: Tx, { read }: HeldApplication) => {
      const found = await read(sql)
      if (typeof found === "string") throw new PlatformError("not_enabled", `The OAuth application of ${definition.label} is ${found}.`, { reason: APPLICATION_LOST, state: found })
      // Une autre adresse, ou une autre organisation du tiers, que celle de l'ouverture : aucun jeton n'y va.
      if (found.address !== application.address || found.organization !== application.organization) throw changedSince(`The OAuth application of ${definition.label}`, "application_changed")
      consent.application = found
    }
    // Le refus nomme les administrateurs, qu'il lit en base : une fois le verrou et sa transaction rendus.
    const lost = async (error: unknown): Promise<never> => {
      if (held && isPlatformError(error) && error.details?.reason === APPLICATION_LOST) throw await held.unavailable(error.details.state)
      throw error
    }
    // L'appel part vers l'adresse lue à l'ouverture : un jeton rangé depuis pour une autre adresse n'y est jamais envoyé.
    const read = async () => {
      const kept = await store.read()
      if (held && application.address !== undefined) await inTransaction(db, "consent: OAuth application", (sql) => reread(sql, held), "server").catch(lost)
      return kept
    }
    const tokens: AccountCredential["tokens"] = { ...store, read, exclusive: (boundMs, run) => store.exclusive(boundMs, run).catch(lost) }
    const consent: ConsentCredential = {
      application,
      refreshToken: secret.fields.refresh_token ?? null,
      async renewed(token, rotated, scopes) {
        const written = await tokens.write({ ...token, ...(scopes ? { scopes } : {}) }, rotated === null ? undefined : { refresh_token: rotated })
        if (!written) {
          console.error(`[platform] connector ${definition.name}: account ${id} renewed or connected again meanwhile, its newer tokens kept`)
          return
        }
        if (rotated !== null) consent.refreshToken = rotated
      },
      async revoked(reason) {
        await inTransaction(db, "consent: revoked", (sql) => sql`
          update platform.accounts set status = 'error', status_reason = ${cut(reason, 500)}
           where id = ${id} and status = 'active' and secret_updated_at is not distinct from ${secret.version}::text::timestamptz`, "server")
        console.error(`[platform] connector ${definition.name}: the consent of account ${id} no longer holds, account to connect again`)
        return remedy.refuse(reconnectSaid(definition.name, account.label, reason, own))
      },
    }
    return { fields: {}, ...level, settings, tokens, consent, mark }
  }
}

/**
 * Le consentement ouvert du compte personnel `account` de l'appelant, hors de tout connecteur déclaré : celui de l'API de
 * l'hôte de son organisation (`host-api/consent.ts`), avec le connecteur vu par le moteur et le client de consentement
 * de l'instance. Mêmes renouvellement, rotation et passage à reconnecter qu'un compte `oauth2_user` (`consentOpener`).
 */
export async function ownConsentCredential(
  where: ConnectWhere,
  account: CallAccount,
  access: Pick<DeclaredAccess, "definition" | "application">,
): Promise<AccountCredential> {
  const { db, identity } = where
  const row = await secretRow(db, "ownConsentCredential", account.id)
  const who = () => describeOwner(db, identity, account.owner)
  const refuse = reconnectRefuser(where, access.definition.name, account, true)
  const remedy: MarkRemedy = { account, own: true, reconnect: true, hostKey: false, use: "call", who, refuse, refuseKey: keyRefuser(where, access.definition.name, account) }
  return (await consentOpener(db, remedy, { definition: access.definition, application: access.application }, row))()
}

/**
 * Qui envoie le secret : le connecteur (sa clé pour un privé) et la liaison de la définition qui part, celle que porte sa
 * fonction préparée (`privateConnector.origin`) ; `null` pour un connecteur de l'instance. `scope` : la vue déjà lue,
 * quand la définition en vient (la sonde).
 */
export type CredentialSender = { connector: string; origin: string | null; scope?: ConnectorScope }

/**
 * Le compte d'un appel à un connecteur réel déclaré, lu après sa résolution et avant tout récapitulatif ; rend de quoi
 * l'ouvrir pour `run` seul, au dernier moment, par l'accès qu'il retient (`accountAccess`). Refus nommés, la fonction
 * non appelée (`not_enabled`, qui dit à qui demander) : un compte simulé ; un compte d'un connecteur à plusieurs accès
 * qui n'en retient pas, ou un que la déclaration ne porte plus ; un compte sans secret, ou sans un champ qu'exige l'authentification ; un réglage
 * manquant ou devenu invalide ; un compte `oauth2_user` sans consentement, ou sans l'application OAuth de l'hôte ; un
 * champ de l'hôte qu'il n'a pas fourni ; un compte d'un connecteur à `accountIdentity` sans identifiant chez le tiers
 * (`linked_id`), ou dont l'identifiant ne suit plus le motif ; un compte rattaché d'un connecteur à sièges dont la
 * propriétaire ne tient pas un siège valide (`forbidden`, `seat_required`, `seat-guard.ts`). Un compte sans secret mène à la saisie de sa clé
 * (`accountKeyRefusal`, `reason: no_account`, geste `key`) ; un consentement ou un compte rattaché à reconnecter, à son
 * geste (`connectRefusal`). Les champs de l'hôte (`holder: host`) se lisent à
 * l'ouverture et s'ajoutent à ceux du compte ; l'identifiant va à l'adresse de base, jamais à un argument. Un compte
 * marqué (clé refusée, crédits épuisés) n'est pas refusé ici : il s'ouvre avec sa marque, que l'appel pose ou lève, et
 * dont le refus dépend de `use` (`markRefusal`) ; sauf un compte à session dont le mot de passe a été refusé, qui arrête l'appel
 * ici, rien n'étant envoyé (`requireUnmarkedSession`). Pour un connecteur privé, rien ne part hors de la liaison de la définition
 * qui envoie (`sender.origin`) : elle doit être celle servie (une version enregistrée pendant l'appel : `conflict`, à
 * rappeler), celle du secret du compte (sinon la saisie de sa clé, ou sa reconnexion, `reason: reconnect`), et celle de
 * l'application OAuth (`application_missing`, `application_stale`), contrôlées avant tout déchiffrement. Un compte connecté
 * par l'application de l'organisation ne sert, quels que soient ses partages, qu'à son titulaire et aux personnes dont
 * l'adresse vérifiée est dans les domaines de l'ouverture (`forbidden`, `outside_domains`) : jugé ici, par où passent tous
 * les appels et la sonde, sur la personne au nom de qui l'appel part.
 */
export async function liveCredential(where: ConnectWhere, account: CallAccount, sender: CredentialSender, use: CredentialUse): Promise<() => Promise<AccountCredential>> {
  const { db, identity } = where
  const { connector } = sender
  const who = () => describeOwner(db, identity, account.owner)
  if (account.mode === "simule") {
    throw new PlatformError(
      "not_enabled",
      `Account « ${account.label} » is simulated, but ${connector} is a live connector: it runs on live accounts only. Ask ${await who()} to connect a live account.`,
    )
  }
  const scope = sender.scope ?? (await connectorScopeFor(db, identity, connector))
  const connectorDeclared = scope.declared(connector)
  if (!connectorDeclared) {
    console.error(`[platform] call: live connector ${connector} is not declared`)
    throw new PlatformError("internal", "Internal error.")
  }
  const origin = scope.secretOrigin(connector)
  if (sender.origin !== origin) {
    console.error(`[platform] liveCredential: connector ${connector} was saved with other addresses during this call, nothing sent`)
    throw new PlatformError("conflict", `${connectorDeclared.definition.label} was changed meanwhile: nothing was sent. Call again.`, { reason: "definition_changed" })
  }
  // Le compte s'ouvre et se signe par l'accès qu'il retient, jamais par un autre.
  const declared = accountAccess(connectorDeclared, account)
  const row = await secretRow(db, "liveCredential", account.id)
  const own = account.owner.kind === "user" && account.owner.userId === identity.user.id
  const consent = declared.auth.kind === "user_consent"
  if (row && !own && !row.in_domains) throw outsideDomains(account.label)
  // Un consentement et un compte rattaché se reconnectent ; un autre compte sans champ à lui signe avec la clé de
  // l'hôte (`holder: host`).
  const reconnect = consent || declared.definition.accountIdentity !== undefined
  const hostKey = accountFieldNames(declared.definition).length === 0
  const remedy: MarkRemedy = { account, own, reconnect, hostKey, use, who, refuse: reconnectRefuser(where, connector, account, own), refuseKey: keyRefuser(where, connector, account) }
  if (origin !== null && row?.secret && row.secret_origin !== origin) {
    const label = declared.definition.label
    if (consent) throw await remedy.refuse(`The way ${label} connects changed since account « ${account.label} » was set: it must be connected again, nothing was sent.`)
    throw await remedy.refuseKey("reconnect", `The address of ${label} changed since the key of account « ${account.label} » was set: the key must be set again, nothing was sent.`)
  }
  if (consent) {
    // Un compte partagé (règle d'accès) sert aussi à d'autres que sa personne : seule elle peut le (re)connecter.
    return consentOpener(db, remedy, { ...declared, held: heldApplicationOf(where, { ...account, application: row?.application_id ?? null, refuse: remedy.refuse }, { connector, origin }, declared) }, row)
  }
  if (!row) {
    console.error(`[platform] liveCredential: account ${account.id} resolved but not read back`)
    throw new PlatformError("internal", "Internal error.")
  }
  // Un compte sans champ à lui (tous fournis par l'hôte) n'a pas de secret : il n'en exige pas.
  if (!row.secret && !hostKey) throw await remedy.refuseKey("no_account", `Account « ${account.label} » has no secret yet.`)
  readHostFields(declared, identity.org)
  const linkedId = declared.definition.accountIdentity ? await linkedIdOf(where, account, declared, remedy.refuse) : undefined
  const checked = accountSettings(declared.definition, row.settings)
  if ("problem" in checked) {
    throw new PlatformError("not_enabled", `The ${checked.problem.label} setting of account « ${account.label} » ${checked.problem.reason}. Ask ${await who()} to set it.`)
  }
  const refuseMissing = async (present: readonly string[]) => {
    const missing = missingField(declared, present)
    if (missing) throw new PlatformError("not_enabled", `Account « ${account.label} » has no ${missing} yet. Ask ${await who()} to set it.`)
  }
  // Un secret v1 ne dit pas ses champs : il se contrôle une fois ouvert.
  if (row.secret_fields.length > 0) await refuseMissing(row.secret_fields)
  const ciphertext = row.secret
  const version = row.secret_updated_at
  const mark = accountMarker(db, row.mark, remedy)
  await requireUnmarkedSession(declared.auth, mark, declared.definition.label)
  return async () => {
    const fields = ciphertext ? fieldsOf(declared, decryptCredential(account.id, ciphertext)) : {}
    await refuseMissing(Object.keys(fields))
    const tokens = tokenStore(db, { accountId: account.id, privateOrgId: origin === null ? null : identity.org.id }, { fields, version, origin }, { reopen: (cipher) => fieldsOf(declared, decryptCredential(account.id, cipher)) })
    return { fields: { ...fields, ...readHostFields(declared, identity.org) }, settings: checked.settings, tokens, mark, ...(linkedId !== undefined ? { linkedId } : {}) }
  }
}
