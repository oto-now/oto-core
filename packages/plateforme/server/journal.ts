// Journal des portes (H07) : une ligne par requête MCP traitée et par mutation de l'API, écrite
// dès que l'appel finit, sans retenir la réponse (`journal-live.ts`), sous l'appelant de la session, dans sa propre transaction (face SQL, E01-S10,
// HN-E01S10-2). Le journal fait foi, jamais le récit du modèle (banc : ChatGPT annonce des succès
// qui n'ont pas eu lieu) ; sans ce module, chaque porte aurait son écrivain et son format.
//
// Repris de la maquette (`mcp-test/src/proto/services/journal.ts` l. 10-49) : arguments bornés à
// 2 ko, signature de l'`initialize` lue dans le corps, écriture qui n'échoue jamais, `is_error`
// posé sur chaque ligne. Retiré : la colonne `client_name` (→ `host`, H29). Repris d'Oto
// (`oto_mcp/calllog.py`) : masquage par nom de clé, à tous les niveaux (`cli/secret-args.mjs`) ; retiré : HMAC corrélable
// et `run_id`.
import { createHash } from "node:crypto"
import { MASKED, maskSecretArgs } from "../cli/secret-args.mjs"
import { maskSources } from "../schemas/sources"
import type { StaffCaller } from "./admin/context"
import type { Database, Json } from "./database"
import type { PlatformDb } from "./db"
import type { Identity } from "./identity"
import { isJsonObject, jsonLeaves } from "./json"
import { pseudonymizedLines } from "./pseudonym/journal"
import { builtRefusal, jobFailureMessage, markedRefusal, refusalMessage, targetNamed, type Refusal } from "./journal-refusal"
import { markedLine, type Marked } from "./journal-marks"
import type { ToolOutput } from "./tool-output"

export type JournalEntry = Database["platform"]["Tables"]["journal"]["Insert"]

/** Arguments stockés : 2 ko suffisent à relire un appel ; la taille réelle va dans `args_chars`. */
export const MAX_LOGGED_ARGS_CHARS = 2048

const MAX_SIGNATURE_CHARS = 200
/** `journal.error` : « <code>: <message> » coupé à 500 caractères (N4), aux deux portes et à la lecture (E05-S05). */
export const MAX_ERROR_CHARS = 500
/**
 * `journal.target` venu d'un texte libre (fonction, libellé, connecteur) : 200 caractères au plus, par `clip` (colonne
 * indexée) ; la phrase que `context` reprend dans sa ligne de routage aussi, qui ne va jamais au journal.
 */
export const MAX_TARGET_CHARS = 200

/**
 * Coupe sûre de ce qui va au journal, et des noms servis aux hosts (N31) : au plus `max` unités
 * UTF-16, sans moitié de paire de substitution. Une moitié seule, laissée par une coupe dans un
 * emoji ou venue du host, fait refuser à PostgREST tout le corps (400 PGRST102) : l'insertion
 * groupée perdrait toutes les lignes de la requête. La moitié coupée est retirée ; une moitié
 * venue du texte devient U+FFFD.
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text.toWellFormed()
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max).toWellFormed()
}

/**
 * `max` caractères au plus, « … » compris quand le texte est coupé, jamais au milieu d'un emoji
 * (`clip`) : noms, libellés et lignes servis aux hosts et au modèle (N31).
 */
export function cut(text: string, max: number): string {
  return text.length <= max ? text : `${clip(text, max - 1)}…`
}

/** La colonne `error` d'une ligne, à l'identique aux deux portes : code H04, message, borne. */
export function journalError(code: string, message: string): string {
  return clip(`${code}: ${message}`, MAX_ERROR_CHARS)
}

/**
 * Chaque chaîne d'une valeur JSON, clés comprises, sans moitié de paire (N31) : les arguments gardés
 * au journal, et toute entrée écrite en base (`write`, E03-S03 AC28).
 */
export function wellFormed<T>(value: T): T {
  if (typeof value === "string") {
    // Une chaîne rendue bien formée reste une chaîne : son type est celui reçu.
    return value.toWellFormed() as T
  }
  if (Array.isArray(value)) {
    // Un tableau dont chaque élément garde son type garde le sien.
    return value.map(wellFormed) as T
  }
  if (value === null || typeof value !== "object") return value
  // Un objet reconstruit clé par clé, chaque valeur de même type, garde sa forme : son type est celui reçu.
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.toWellFormed(), wellFormed(item)])) as T
}

/**
 * L'argument qui porte la demande d'une personne en ses mots, par outil (nom sans préfixe) : la phrase de `context`,
 * souvent son premier message recopié, et les mots cherchés par `find`. Jamais gardé : le journal se lit par
 * l'administrateur, le responsable d'équipe et l'équipe plateforme, et une demande peut dire ce que la personne ne
 * partagerait pas avec eux.
 */
const REQUEST_ARGS: Readonly<Record<string, string>> = { context: "phrase", find: "query" }

/**
 * Les arguments d'un appel sans la demande de la personne (`REQUEST_ARGS`) : à l'écriture, avant la coupe, et à la
 * lecture des lignes écrites avant la règle (des arguments déjà coupés de ces outils perdent leur `head`).
 */
export function withoutRequest(tool: string | null, args: unknown): unknown {
  const key = tool === null ? undefined : REQUEST_ARGS[tool]
  if (key === undefined || !isJsonObject(args)) return args
  if (args._truncated === true) return { _truncated: true, head: MASKED }
  return key in args ? { ...args, [key]: MASKED } : args
}

/**
 * Un texte sans les sources de son en-tête (`maskSources`). Des arguments envoyés en texte JSON se masquent de même, une fois
 * lus : leurs échappements peuvent écrire un en-tête de bien des façons. Illisibles, ils partent en entier s'ils semblent en
 * porter un ; sans rien à masquer, le texte reste tel qu'il est écrit.
 */
function textWithoutSources(text: string): string {
  if (!/^\s*[[{"]/.test(text)) return maskSources(text, MASKED)
  try {
    const value: unknown = JSON.parse(text)
    const masked = JSON.stringify(withoutSources(value))
    return masked === JSON.stringify(value) ? text : masked
  } catch {
    // Un échappement coupé peut coller une lettre au nom de la clé (`\nsources:`) : aucun caractère n'est exigé devant.
    const header = text.indexOf("---")
    return header !== -1 && /sources[\\"']*\s*:/i.test(text.slice(header)) ? MASKED : text
  }
}

/**
 * Les opérations d'une écriture dont l'en-tête se partage entre plusieurs : un fichier importé arrive en morceaux, du dernier
 * au premier, sans bloc d'ancrage. Jugé sur le texte entier ; ce qui porte un en-tête à masquer perd le texte de chaque morceau.
 */
function withoutSplitHeader(ops: readonly unknown[]): readonly unknown[] {
  const isPiece = (op: unknown): op is Record<string, unknown> & { text: string } => isJsonObject(op) && op.op === "insert_after" && op.block === undefined && typeof op.text === "string"
  const pieces = ops.filter(isPiece)
  if (pieces.length < 2) return ops
  const whole = pieces.map(({ text }) => text).reverse().join("\n\n")
  return maskSources(whole, MASKED) === whole ? ops : ops.map((op) => (isPiece(op) ? { ...op, text: MASKED } : op))
}

/** Chaque texte d'une valeur, à tous les niveaux, sans les sources de son en-tête. */
function withoutSources(value: unknown): unknown {
  if (typeof value === "string") return textWithoutSources(value)
  if (Array.isArray(value)) return value.map(withoutSources)
  if (!isJsonObject(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutSources(key === "ops" && Array.isArray(item) ? withoutSplitHeader(item) : item)]))
}

/**
 * Les arguments tels que journalisés : valeurs dont le nom indique un secret masquées à tous les niveaux, sources d'une page
 * écrites en tête d'un texte aussi (une source peut être cachée à qui lit le journal), puis 2 048 caractères sérialisés
 * au plus ; au-delà, `{ _truncated: true, head: <2 048 premiers caractères> }`. Aucune moitié de
 * paire de substitution ne passe (N31) : la sérialisation échappe celles du host, que la relecture
 * rendrait telles quelles.
 */
export function loggedArgs(args: unknown): Json {
  const text = JSON.stringify(withoutSources(maskSecretArgs(args))) ?? "null"
  if (text.length <= MAX_LOGGED_ARGS_CHARS) return wellFormed(JSON.parse(text))
  return { _truncated: true, head: clip(text, MAX_LOGGED_ARGS_CHARS) }
}

/** L'empreinte d'une valeur trop lourde ou trop sensible pour le journal : son SHA-256 et sa taille, jamais son contenu. */
export function fingerprint(value: unknown): { sha256: string; bytes: number } {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "")
  return { sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text) }
}

/** Le nom d'une fonction qui rédige un connecteur privé, même mal écrit (`private_api_act.save`) ; jamais un chemin de page. */
const DEFINITION_CALL = /^private_?api(_act)?\.[a-z0-9_]+$/
/** Ce qu'une ligne garde en clair d'un tel appel ; tout le reste, à sa place ou non, est réduit à son empreinte. */
const DEFINITION_CALL_KEPT: ReadonlySet<string> = new Set(["ctx", "function", "path", "team", "account", "confirm", "namespace", "version", "base_version", "cursor"])

/** Vrai pour une définition de connecteur, en objet ou en texte JSON. */
const isDefinition = (value: unknown): boolean =>
  typeof value === "string" ? /"(connector|functions)"\s*:/.test(value) : isJsonObject(value) && ("connector" in value || "functions" in value)

/** Les champs d'un appel, chacun réduit à son empreinte quand `reduced` le dit. */
const fingerprintedFields = (fields: Record<string, unknown>, reduced: (key: string, value: unknown) => boolean) =>
  Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, reduced(key, value) ? fingerprint(value) : value]))

/**
 * Les arguments d'un appel sans la définition de connecteur privé qu'ils portent (`connecteurs-prives.md` § Journal), dès
 * l'ouverture de la ligne : un appel refusé avant la fonction (droits, forme, place, nom mal écrit) ne la garde pas non plus.
 */
function withoutDefinition(params: unknown): unknown {
  if (!isJsonObject(params)) return params
  const { arguments: args, ...fields } = params
  const named = [params.function, params.path].some((name) => typeof name === "string" && DEFINITION_CALL.test(name.trim().toLowerCase()))
  // Sous un autre nom, la définition se reconnaît à sa forme : sous sa clé, ou à la place des arguments.
  const reduced = (key: string, value: unknown) => (named ? !DEFINITION_CALL_KEPT.has(key) || typeof value === "object" : key === "definition" && isDefinition(value))
  const whole = isJsonObject(args) ? "connector" in args && "functions" in args : args !== undefined && (named || isDefinition(args))
  const kept = whole ? fingerprint(args) : isJsonObject(args) ? fingerprintedFields(args, reduced) : args
  return { ...fingerprintedFields(fields, reduced), ...(args === undefined ? {} : { arguments: kept }) }
}

/** La taille d'arguments écrits en JSON ; trop imbriqués pour s'écrire (la pile s'épuise), celle de ce que la ligne en garde. */
export function sizeOf(args: unknown): number {
  try {
    return JSON.stringify(args).length
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return JSON.stringify(maskSecretArgs(args)).length
  }
}

/**
 * Le début de la ligne d'une requête d'un membre (H07) : qui, quoi, arguments masqués et bornés, et leur taille réelle.
 * Commun à la porte MCP et à l'appel d'une fonction par le serveur de l'hôte (`callFunction`).
 */
export function openedEntry(identity: Identity, request: { method: string; params: unknown; userAgent: string | null }): JournalEntry & { args_chars: number } {
  return {
    org_id: identity.org.id,
    user_id: identity.user.id,
    user_agent: request.userAgent,
    method: request.method,
    args: loggedArgs(withoutDefinition(withoutConfirmToken(request.params ?? {}))),
    args_chars: sizeOf(request.params ?? {}),
  }
}

/**
 * Un `confirm` en chaîne est un jeton de confirmation (`confirm-token.ts`) : masqué dès l'ouverture de la ligne, avant la
 * sérialisation et la coupe, car un appel refusé avant la décision (fonction inactive, arguments invalides, équipe ou
 * compte refusés) ou une fonction non sensible n'atteignent jamais `reservedArgs`, qui réécrit seul l'accord.
 */
function withoutConfirmToken(params: unknown): unknown {
  return isJsonObject(params) && typeof params.confirm === "string" ? { ...params, confirm: MASKED } : params
}

/**
 * Où un outil a été servi, pour sa ligne : le `ctx` et le client (`host`) de la conversation, nuls hors d'une
 * conversation d'assistant, et la taille de ce qui a été rendu.
 */
export type ServedEntry = { ctx: string | null; host: string | null; resultChars: number }

/** Ce qui remplace, dans une ligne de journal, la valeur d'un argument marqué « donnée personnelle ». */
export const PERSONAL = "[personal]"

/** Au-dessous, une valeur personnelle n'est retirée que là où elle est seule : retirée d'un texte, elle le hacherait. */
const MIN_PERSONAL_CHARS = 3

/** `text` sans aucune des `values` : seule, elle devient `[personal]` ; dans un texte, chaque occurrence aussi. */
function scrubbed(raw: string, raws: readonly string[]): string {
  // La même mise en forme des deux côtés (une moitié d'emoji devient U+FFFD à l'écriture), et la plus longue d'abord : une
  // valeur courte retirée la première casserait celle qui la contient.
  const text = raw.toWellFormed()
  const values = raws.map((value) => value.toWellFormed()).sort((a, b) => b.length - a.length)
  if (values.includes(text)) return PERSONAL
  let out = text
  for (const value of values) if (value.length >= MIN_PERSONAL_CHARS) out = out.split(value).join(PERSONAL)
  return out
}

function scrubbedJson(value: unknown, values: readonly string[]): unknown {
  if (typeof value === "string") return scrubbed(value, values)
  if (typeof value === "number") return values.includes(String(value)) ? PERSONAL : value
  if (Array.isArray(value)) return value.map((item) => scrubbedJson(item, values))
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubbedJson(item, values)]))
}

/**
 * Les valeurs du corps d'une requête HTTP que la liste blanche de sa route (`journalArgs`) n'a pas gardées : la porte
 * les retire de la cible, comme celles d'un argument marqué (`pseudonymisation.md` § Les quatre primitives).
 */
export function withheldValues(body: unknown, kept: Json | null): string[] {
  const journaled = jsonLeaves(kept)
  return [...jsonLeaves(body)].filter((value) => !journaled.has(value))
}

/** `text` sans aucune des `values` retenues hors du journal (`withheldValues`) ; `null` reste `null`. */
export function withoutWithheld(text: string | null, values: readonly string[]): string | null {
  return text === null || values.length === 0 ? text : scrubbed(text, values)
}

/** Les refus dont le message cite une valeur reçue, celle de l'adresse comprise. */
const CITES_VALUE: ReadonlySet<string> = new Set(["invalid_arguments", "not_found"])

/**
 * Ce que garde la ligne d'un geste refusé à la porte HTTP dont la requête a un corps, ou une valeur refusée dans son
 * adresse : rien ne dit si l'entrée a été admise, donc ni corps, ni message. La cible reste quand elle a la forme d'un chemin ou d'un identifiant ; un libellé perd ce qui vient du corps.
 */
export function refusedGesture(body: Json | undefined, failure: { code: string; message: string }, target: string | null): { args: Json | null; error: string; target: string | null } {
  if (body === undefined && !CITES_VALUE.has(failure.code)) return { args: null, error: journalError(failure.code, failure.message), target }
  const kept = target !== null && targetNamed(target) === target ? target : withoutWithheld(target, withheldValues(body, null))
  return { args: body === undefined ? null : { _withheld: true }, error: failure.code, target: kept }
}

/**
 * La ligne sans les valeurs des arguments marqués « donnée personnelle » (`pseudonymisation.md` § Les quatre
 * primitives) : dans les arguments gardés, la cible et le message d'erreur, où qu'un tiers les ait recopiées. Une valeur
 * égale à toute une chaîne ou à un nombre devient `[personal]` ; une valeur d'au moins trois caractères est retirée de
 * tout texte. Des arguments coupés (`loggedArgs`) perdent tout leur `head`, comme sous `withoutRequest` : les places
 * marquées ne se connaissent qu'après l'appel, et dans ce texte sérialisé une valeur coupée par la borne, ou échappée
 * (guillemets, sauts de ligne), ne se retrouverait plus.
 */
export function withoutPersonal(entry: JournalEntry, values: readonly string[] | undefined): void {
  if (!values || values.length === 0) return
  entry.args = isJsonObject(entry.args) && entry.args._truncated === true ? { _truncated: true, head: PERSONAL } : (scrubbedJson(entry.args, values) as Json)
  if (typeof entry.target === "string") entry.target = scrubbed(entry.target, values)
  if (typeof entry.error === "string") entry.error = clip(scrubbed(entry.error, values), MAX_ERROR_CHARS)
}

/**
 * Les clés réservées des arguments d'une ligne de `call` : ce que la fonction a fait, à qui était le compte servi, et le
 * travail en tâche de fond et sa quantité.
 */
function reservedArgs(entry: JournalEntry, output: Pick<ToolOutput, "outcome" | "lentBy" | "job" | "cost" | "confirmed">): void {
  if (!isJsonObject(entry.args)) return
  if (output.confirmed !== undefined) {
    const rest = Object.fromEntries(Object.entries(entry.args).filter(([key]) => key !== "confirm"))
    entry.args = output.confirmed ? { ...rest, confirm: true } : rest
  }
  if (output.outcome) entry.args = { ...entry.args, _outcome: output.outcome }
  if (output.lentBy) entry.args = { ...entry.args, _lent_by: output.lentBy }
  if (output.job) entry.args = { ...entry.args, _job: output.job }
  if (output.cost) entry.args = { ...entry.args, _cost: output.cost }
}

/**
 * La ligne d'un outil qui a répondu (H07) : `ctx` et client rendus par le service, sinon ceux de l'appel ; fonction,
 * chemin ou phrase touchés ; équipe et compte (E03-S04, AC16) ; et, en clés réservées des arguments après leur masquage
 * et leur coupe, ce qu'une fonction de `call` a fait (E11-S02, AC-h2, HN-E11S02-16), que le fil de l'accueil relit, et
 * la personne qui a partagé le compte servi (`_lent_by`).
 */
export function servedEntry(entry: JournalEntry, output: ToolOutput, served: ServedEntry): void {
  Object.assign(entry, {
    ctx: output.ctx ?? served.ctx,
    host: output.host ?? served.host,
    target: output.target ?? null,
    team_id: output.teamId ?? null,
    account_id: output.accountId ?? null,
    result_chars: served.resultChars,
  })
  withoutPersonal(entry, output.personal)
  reservedArgs(entry, output)
}

/**
 * La ligne d'un outil refusé ou en panne (H07) : l'équipe et le compte qu'un `call` avait établis avant d'échouer
 * (`trace`, E03-S04 AC16), le code et le message de l'erreur (`journalError`), et ce que l'échec a fait (la marque
 * posée sur le compte) et à qui était le compte, en clés réservées des arguments comme une ligne servie.
 */
export function failedEntry(
  entry: JournalEntry,
  failure: { code: string; message: string },
  served: ServedEntry & { trace: Pick<ToolOutput, "teamId" | "accountId" | "outcome" | "lentBy" | "personal" | "job" | "cost" | "confirmed"> & { refusal?: Refusal } },
): void {
  const refusal = builtRefusal(served.trace.refusal, failure.code)
  Object.assign(entry, {
    ctx: served.ctx,
    host: served.host,
    team_id: served.trace.teamId ?? null,
    account_id: served.trace.accountId ?? null,
    is_error: true,
    // Les valeurs personnelles retirées avant la coupe à 500 caractères : coupée, une valeur laisserait son début.
    error: journalError(failure.code, refusal ? refusalMessage(refusal, failure) : scrubbed(served.trace.refusal ? failure.message : jobFailureMessage(failure), served.trace.personal ?? [])),
    result_chars: served.resultChars,
  })
  // Refusée avant l'admission de son entrée, ou pour une valeur, la ligne est construite (`journal-refusal.ts`).
  if (refusal) Object.assign(entry, { args: refusal.args, target: refusal.target })
  else withoutPersonal(entry, served.trace.personal)
  reservedArgs(entry, served.trace)
  entry.args = markedRefusal(entry.args, refusal ? (refusal.admitted ? "after" : "before") : "kept")
}

function signaturePart(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "?"
}

function clientInfoOf(message: unknown): { name?: unknown; version?: unknown } | null {
  if (!message || typeof message !== "object" || !("method" in message) || message.method !== "initialize") return null
  const params = "params" in message ? message.params : undefined
  const info = params && typeof params === "object" && "clientInfo" in params ? params.clientInfo : undefined
  return info && typeof info === "object" ? info : {}
}

/**
 * Signatures `client_name@version` des `initialize` d'un corps de requête (message seul ou lot) :
 * aucun handler à nous ne voit passer `initialize`, seul le corps dit quel client s'annonce (H29).
 * Une valeur absente devient `?` ; un corps illisible n'en a aucune.
 */
export function initializeSignatures(body: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    // Corps illisible : la porte répond l'erreur JSON-RPC, il n'y a rien à journaliser.
    return []
  }
  return (Array.isArray(parsed) ? parsed : [parsed])
    .map(clientInfoOf)
    .filter((info) => info !== null)
    .map((info) => clip(`${signaturePart(info.name)}@${signaturePart(info.version)}`, MAX_SIGNATURE_CHARS))
}

/**
 * Signature du dernier `initialize` journalisé pour cette personne, au même agent utilisateur (N3) ;
 * `null` sinon. Un membre : dans le `journal` de son organisation ; l'équipe plateforme : dans
 * `admin_journal`, sans organisation (fiche D99, M54, P6). claude.ai ouvre une conversation sans
 * `initialize` (banc E03, preuve 10) : le `ctx` hérite de la signature de la connexion.
 */
export async function lastHostSignature(db: PlatformDb, caller: Identity | StaffCaller, userAgent: string | null): Promise<string | null> {
  if (!userAgent) return null
  const member = "org" in caller
  try {
    const [row] = await db.tx((sql) =>
      "org" in caller
        ? sql<{ host: string | null }[]>`select host from platform.journal
                                          where org_id = ${caller.org.id} and user_id = ${caller.user.id}
                                            and method = 'initialize' and user_agent = ${userAgent}
                                          order by ts desc, id desc limit 1`
        : sql<{ host: string | null }[]>`select host from platform.admin_journal
                                          where user_id = ${caller.userId} and method = 'initialize' and user_agent = ${userAgent}
                                          order by ts desc, id desc limit 1`,
    )
    return row?.host ?? null
  } catch (error) {
    // La signature ne sert que le journal : sa lecture en panne ne refuse ni `context` ni `admin_context`.
    console.error(`[platform] ${member ? "journal" : "admin journal"}: initialize read failed`, codeOf(error))
    return null
  }
}

/** Ce qu'un échec du journal laisse au log : le code d'une erreur de la base, jamais son message ; sinon l'erreur. */
function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : error
}

type JournalColumn = keyof JournalEntry

/**
 * Insertion groupée, qui lève en panne. Chaque ligne reçoit toutes les colonnes du lot, nulles quand elle ne les donne
 * pas, comme les écrivait PostgREST (`sql(lignes)` ne prendrait que celles de la première) ; `is_error`, `not
 * null`, est donc posé sur chaque ligne. `args` part par `sql.json` (`supabase-patterns.md § Couplage
 * à Supabase (ADR-012)`).
 */
export async function insertJournal(db: PlatformDb, entries: readonly Marked<JournalEntry>[]): Promise<void> {
  // Arguments, cible et erreur pseudonymisés à l'écriture, aux trois portes (pseudonymisation, J2).
  const lines: JournalEntry[] = (await pseudonymizedLines(db, entries.map((entry) => ({ is_error: false, ...entry })))).map(markedLine)
  // `Object.keys` rend des `string` : ce sont ici les clés d'une ligne du journal.
  const columns = [...new Set(lines.flatMap((line) => Object.keys(line) as JournalColumn[]))]
  await db.tx((sql) => {
    const rows = lines.map((line) =>
      Object.fromEntries(
        columns.map((column) => {
          const value = line[column] ?? null
          return [column, column === "args" && value !== null ? sql.json(value) : value]
        }),
      ),
    )
    return sql`insert into platform.journal ${sql(rows, columns)}`
  })
}

/** `insertJournal`, qui ne lève jamais : un journal en panne ne change pas la réponse servie (H07). */
export async function writeJournal(db: PlatformDb, entries: readonly Marked<JournalEntry>[]): Promise<void> {
  if (entries.length === 0) return
  try {
    await insertJournal(db, entries)
  } catch (error) {
    console.error("[platform] journal: insert failed", codeOf(error))
  }
}
