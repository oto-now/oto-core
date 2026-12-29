// Le fichier que rend une fonction décrite (`connecteurs-et-comptes.md` § Fichiers rendus par un tiers ; `connectors :
// docs/conception/format-de-description.md` § Fichiers, « Un fichier rendu ») : `output.file` contrôlé à la déclaration
// comme la règle 17 de la fabrique, plus les types du paquet et toute clé inconnue d'`output` refusée ; à l'appel, le
// fichier lu chez le tiers (le corps de la réponse, une adresse téléchargée par le transport gardé, un champ en base64,
// la réponse JSON ou sa branche, écrite en JSON, ou une chaîne de la réponse JSON, écrite telle quelle), sous le délai et
// la borne de la fonction, nommé, son type annoncé contrôlé (hors JSON et texte, lus d'une réponse JSON), puis rangé en
// fichier en transit de l'appelant (`keep`, `storeTransitFile`) ; seul son identifiant revient. Sans ce module,
// l'assistant recevrait l'adresse signée du tiers ou ses octets. Ni l'adresse, ni la réponse JSON qui la porte, ni les
// octets ne vont à un texte, une erreur ou un log : un log nomme le connecteur, la fonction, le statut et le refus.
import { FILE_MAX_BYTES, FILE_TYPES, fileExtension, fileLink, filePath, type TransitFile } from "../../schemas"
import type { FunctionOutput } from "../catalog/define"
import { servedName } from "../catalog/registry"
import { PlatformError, type PlatformErrorCode } from "../errors"
import { CONTENT_MISMATCH } from "../files/content"
import { requireStore } from "../files/service"
import { isJsonObject } from "../json"
import type { ConnectorDefinition, ConnectorFileOutput, ConnectorFunctionDefinition } from "./definition"
import { FILE_NAME_ARGUMENT, FILE_NAME_AT_END, fileNameProblem, nameOf, type NamingAnswer } from "./file-name"
import { wholeBodyRefusal } from "./error-table"
import { executeDescribed, nonEmpty, valueAt, type DescribedCall, type Exchange, type PreparedFunction } from "./engine"
import { MAX_ANSWER_BYTES, requestDownload, requestFile, requestJson, type ApiRequest, type FileAnswer } from "./http"
import { typesProblem } from "./file-types"
import { DOTTED_PATH } from "./probe-declaration"
import { namesClosedPage } from "./session-login"
import { asUtf8, fallbackEncodingProblem } from "./text-encoding"
import { inDoubt, withDoubt } from "./write-doubt"

const OUTPUT_KEYS = ["items", "strip", "projection", "schema", "file"]
const FILE_KEYS = ["from", "path", "auth", "origin", "types", "name", "maxBytes", "fallbackEncoding"]
const NAME_KEYS = ["header", "path", "template"]
const SHAPING_KEYS = ["items", "strip", "projection", "schema"]
const FROMS = ["body", "url", "base64", "base64url", "json", "text"]
/** Le type d'un fichier `from: json`, fixe : `types` n'est pas déclaré. */
const JSON_TYPES: Readonly<Record<string, readonly string[]>> = { json: [FILE_TYPES.json] }
/** Un type de texte, le seul qu'un fichier `from: text` déclare : `text/*` ou `application/json`. */
const textType = (mime: unknown): boolean => typeof mime !== "string" || mime.startsWith("text/") || mime === "application/json"
/** Un nom d'en-tête HTTP (un `token` de la RFC 9110). */
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/
/**
 * L'origine déclarée d'un téléchargement : `https://`, puis un nom d'hôte exact d'au moins deux segments, en minuscules
 * ASCII. Ni port, ni chemin, ni identifiants, ni joker, ni point final ; le dernier segment commence par une lettre :
 * jamais une adresse IP, sous aucune écriture.
 */
const ORIGIN = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/
/** Une barre oblique inverse ou un caractère de contrôle : `URL` les réécrit ou les retire sans le dire. */
const REWRITTEN = /[\\\u0000-\u001f\u007f]/
/** Les types annoncés qui ne disent rien du fichier, admis quel que soit son type. */
const NEUTRAL_TYPES = ["application/octet-stream", "binary/octet-stream"]
/** La première clé de `value` hors de `known`. */
const unknownKey = (value: Record<string, unknown>, known: readonly string[]): string | undefined => Object.keys(value).find((key) => !known.includes(key))

/** Le problème du nom : en-tête (corps et adresse seulement), champ, puis gabarit exigé sur les arguments requis. */
function nameProblem(fn: ConnectorFunctionDefinition, at: string, file: Record<string, unknown>): string | null {
  const { from, name } = file
  const types = from === "json" ? JSON_TYPES : (file.types as Record<string, unknown>)
  if (!isJsonObject(name)) return `${at} name.template is required: it always gives a name.`
  const unknown = unknownKey(name, NAME_KEYS)
  if (unknown !== undefined) return `${fn.name}: output.file.name.${unknown} is not known to this package: refused rather than ignored.`
  if (name.path !== undefined && from === "body") return `${at} name.path is for url, base64, base64url and text, not body.`
  if (name.header !== undefined) {
    if (from !== "body" && from !== "url") return `${at} name.header is for body and url only.`
    if (typeof name.header !== "string" || !HEADER_NAME.test(name.header)) return `${at} name.header must be the name of a header.`
  }
  if (name.path !== undefined && (typeof name.path !== "string" || !DOTTED_PATH.test(name.path))) return `${at} name.path must be a dotted path.`
  const template = name.template
  if (typeof template !== "string" || !template.trim()) return `${at} name.template is required: it always gives a name.`
  const required = Array.isArray(fn.schema.required) ? fn.schema.required : []
  for (const [, argument] of template.matchAll(/\{([^{}]*)\}/g)) {
    if (!required.includes(argument)) return `${at} name.template cites ${argument}, which is not a required argument.`
  }
  // Un gabarit fini par `{file_name}` n'a pas d'extension écrite : celle du nom recopié se juge à l'appel (`nameOf`).
  if (!template.endsWith(FILE_NAME_AT_END) && !Object.hasOwn(types, fileExtension(template))) {
    return `${at} name.template must end with a declared extension (${Object.keys(types).join(", ")}) or with ${FILE_NAME_AT_END}.`
  }
  return null
}

/**
 * Les quatorze refus codés de la règle 17, jugés avant les autres et dans cet ordre, le message finissant par son code :
 * `output.file` seul (`file_output_not_alone`) ; `auth` avec `url` seulement (`file_auth_not_url`) ;
 * `origin` sous `auth: account` seulement (`file_origin_not_account`) et bien formée (`file_origin_malformed`) ; pour `from: text`,
 * des types de texte seulement, `text/*` ou `application/json` (`file_text_types`), 4 Mo au plus (`file_text_max_bytes`) ;
 * hors `from: json`, les cinq de l'argument `{file_name}` qui finit le gabarit du nom (`fileNameProblem`) ; pour
 * `from: json`, sans `types` (`file_json_types`), nommé par son gabarit seul, fini par `.json` (`file_json_name`), 4 Mo
 * au plus (`file_json_max_bytes`). Un type mal formé passe ici pour être refusé ensuite, sans code (`typesProblem`).
 */
function codedProblem(fn: ConnectorFunctionDefinition, at: string, output: Record<string, unknown>, file: Record<string, unknown>): string | null {
  const shaping = SHAPING_KEYS.find((key) => output[key] !== undefined)
  if (shaping !== undefined) return `${at} excludes items, strip, projection and schema: ${shaping} (file_output_not_alone).`
  if (file.auth !== undefined && file.from !== "url") return `${at} auth is for url only (file_auth_not_url).`
  if (file.origin !== undefined) {
    if (file.auth !== "account") return `${at} origin is for auth account only (file_origin_not_account).`
    if (typeof file.origin !== "string" || !ORIGIN.test(file.origin)) return `${at} origin must be https:// and one exact host name, lowercase, without port or path (file_origin_malformed).`
  }
  if (file.from === "text") {
    const declared = isJsonObject(file.types) ? Object.values(file.types).flatMap((mimes) => (Array.isArray(mimes) ? mimes : [])) : []
    if (!declared.every(textType)) return `${at} from text declares types of text only, text/* or application/json (file_text_types).`
    if (typeof file.maxBytes === "number" && file.maxBytes > MAX_ANSWER_BYTES) return `${at} from text maxBytes is ${MAX_ANSWER_BYTES} at most (file_text_max_bytes).`
  }
  if (file.from !== "json") return fileNameProblem(fn, at, file)
  if (file.types !== undefined) return `${at} from json is application/json: types is refused (file_json_types).`
  const name = file.name
  if (isJsonObject(name) && (name.header !== undefined || name.path !== undefined || (typeof name.template === "string" && !name.template.endsWith(".json")))) {
    return `${at} from json is named by its template alone, ending with .json (file_json_name).`
  }
  if (typeof file.maxBytes === "number" && file.maxBytes > MAX_ANSWER_BYTES) return `${at} from json maxBytes is ${MAX_ANSWER_BYTES} at most (file_json_max_bytes).`
  return null
}

/**
 * Le problème de la sortie d'une fonction ; `null` : aucun. Toute clé d'`output` hors de celles que le paquet exécute est
 * refusée, jamais ignorée : un paquet qui ignorerait `file` rendrait l'adresse signée. Puis `output.file`, comme la règle
 * 17 de la fabrique : ses quatorze refus codés d'abord (`codedProblem`), puis ni pagination, ni travail asynchrone ni
 * relève ; `path` exigé avec `url`, `base64` et `base64url`, facultatif avec `json` et `text`, refusé avec `body` ; `header` avec
 * `body` ou `url`, `name.path` hors `body` ; gabarit sur les arguments requis, fini par une extension déclarée ou par `{file_name}` ; extensions et
 * types MIME bien formés, jamais un type qu'un navigateur rend (sauf `text/html` pour `txt`, `typesProblem`) ; `maxBytes` de 1 à 50 Mo ; `expect` refusé avec `body` ; `fallbackEncoding` avec `body` et des types de texte seulement.
 * De plus : chaque extension est un type du paquet (`FILE_TYPES`), à son premier type MIME (une description partagée sert
 * tous les hôtes : un type ouvert par `registerReaders` n'y vaut pas).
 */
export function fileOutputProblem(definition: ConnectorDefinition, fn: ConnectorFunctionDefinition): string | null {
  const output: unknown = fn.output
  if (output === undefined) return null
  if (!isJsonObject(output)) return `${fn.name}: output must be an object.`
  const unknown = unknownKey(output, OUTPUT_KEYS)
  if (unknown !== undefined) return `${fn.name}: output.${unknown} is not known to this package: refused rather than ignored (the connectors pin and the package go up together).`
  const file = output.file
  if (file === undefined) return null
  const at = `${fn.name}: output.file`
  if (!isJsonObject(file)) return `${at} must be an object.`
  const unknownOfFile = unknownKey(file, FILE_KEYS)
  if (unknownOfFile !== undefined) return `${fn.name}: output.file.${unknownOfFile} is not known to this package: refused rather than ignored.`
  const coded = codedProblem(fn, at, output, file)
  if (coded) return coded
  const collected = definition.functions.some((other) => other.async?.collect === fn.name)
  if (fn.pagination !== undefined || fn.async !== undefined || collected) return `${at} is not for a paginated function, an asynchronous one or the collect of an asynchronous job.`
  const from = file.from
  if (typeof from !== "string" || !FROMS.includes(from)) return `${at} from must be body, url, base64, base64url, json or text.`
  if (from === "body" && file.path !== undefined) return `${at} path is for url, base64, base64url, json and text, not body.`
  const branch = from === "json" || from === "text"
  if (branch && file.path !== undefined && (typeof file.path !== "string" || !DOTTED_PATH.test(file.path))) return `${at} path must be a dotted path.`
  if (from !== "body" && !branch && (typeof file.path !== "string" || !DOTTED_PATH.test(file.path))) return `${at} needs the path of the field that holds the address or the bytes.`
  if (file.auth !== undefined && file.auth !== "none" && file.auth !== "account") return `${at} auth must be none or account.`
  const typesFault = (from === "json" ? null : typesProblem(at, file.types, from === "body" && namesClosedPage(definition.auth))) ?? fallbackEncodingProblem(at, file)
  if (typesFault) return typesFault
  const nameFault = nameProblem(fn, at, file)
  if (nameFault) return nameFault
  const max = file.maxBytes
  if (max !== undefined && !(Number.isInteger(max) && Number(max) >= 1 && Number(max) <= FILE_MAX_BYTES)) return `${at} maxBytes must be an integer from 1 to ${FILE_MAX_BYTES}.`
  if (from === "body" && (fn.expect?.length ?? 0) > 0) return `${at} from body has no JSON: expect is refused.`
  return null
}

/** La borne d'un fichier rendu : la sienne, sinon 4 Mo pour `json` et `text`, 50 Mo pour un autre. */
const maxBytesOf = (file: ConnectorFileOutput): number => file.maxBytes ?? (file.from === "json" || file.from === "text" ? MAX_ANSWER_BYTES : FILE_MAX_BYTES)

/** Les types d'un fichier rendu : ceux déclarés, fixes pour `json`. */
function typesOf(file: ConnectorFileOutput): Readonly<Record<string, readonly string[]>> {
  if (file.from === "json") return JSON_TYPES
  // La déclaration exige des types hors `json` : sans eux ici, câblage fautif.
  if (file.types === undefined) throw new PlatformError("internal", "Internal error.")
  return file.types
}

const MB = 1_048_576
const tenth = (value: number) => Math.round(value * 10) / 10

/** Une taille lisible : « 64 bytes », « 2.9 KB », « 1.8 MB ». */
function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`
  if (bytes < MB) return `${tenth(bytes / 1024)} KB`
  return `${tenth(bytes / MB)} MB`
}

/** Les sept refus nommés communs avec la lib (`connectors : connectors/_cases/file.yaml`). */
type FileRefusal = "file_missing" | "file_download_refused" | "file_too_large" | "file_type_refused" | "file_unreadable" | "file_foreign_origin" | "file_extension_refused"

/**
 * Les refus d'une fonction qui rend un fichier, dits avec elle et le tiers ; chacun nommé au log, jamais avec l'adresse.
 * Tous suivent une réponse 2xx : d'une fonction qui écrit, l'action a pu aboutir, et le refus ne dit jamais de rappeler.
 */
function refusalsOf(prepared: PreparedFunction, file: ConnectorFileOutput) {
  const { connector, fn } = prepared
  const label = connector.label
  const refused = (code: PlatformErrorCode, refusal: FileRefusal, message: string, status?: number): PlatformError => {
    console.error(`[platform] connector ${connector.name}: ${fn.name}: file not kept (${refusal}${status === undefined ? "" : `, HTTP ${status}`})`)
    const error = new PlatformError(code, `${fn.name}: ${message}`, { refusal })
    return prepared.api.writes ? withDoubt(error) : error
  }
  const again = (mark: string) => (prepared.api.writes ? "" : `${mark} call ${servedName(fn)} again`)
  return {
    missing: (where: string) => refused("not_found", "file_missing", `${label} answered without a file (${where}). Nothing was kept.`),
    downloadRefused: (status: number) =>
      refused("upstream_error", "file_download_refused", `${label} refused the download (HTTP ${status}); the link may have expired${again(":")}. Nothing was kept.`, status),
    tooLarge: () => refused("too_large", "file_too_large", `the file is over ${sizeText(maxBytesOf(file))}. Nothing was kept.`),
    type: (announced: string, extension: string) => refused("upstream_error", "file_type_refused", `${label} sent ${announced} instead of the file (${extension}). Nothing was kept.`),
    content: (name: string) => refused("upstream_error", "file_type_refused", `${label} sent a file (${name}) whose content is not of the type of its extension. Nothing was kept.`),
    interrupted: () => refused("upstream_error", "file_download_refused", `${label} cut the download short${again(";")}. Nothing was kept.`),
    unreadable: (what = `a file field that is not valid ${file.from}`) => refused("upstream_error", "file_unreadable", `${label} sent ${what}. Nothing was kept.`),
    address: () => refused("upstream_error", "file_download_refused", `${label} gave a file address that cannot be downloaded (a public https address only); nothing was downloaded.`),
    foreign: () => refused("upstream_error", "file_foreign_origin", `${label} gave a file address outside its API; nothing was downloaded.`),
    extension: () =>
      refused(
        "invalid_arguments",
        "file_extension_refused",
        `${FILE_NAME_ARGUMENT} must end with a declared extension (${Object.keys(typesOf(file)).map((extension) => `.${extension}`).join(", ")}): open another type of file in ${label} itself. Nothing was kept.`,
      ),
  }
}

/** Ni absente, ni nulle, ni vide : un champ qui porte un fichier. */
const given = (value: unknown): boolean => value !== undefined && value !== null && value !== ""

// Une seule classe répétée, jamais un groupe : un groupe répété déborde la pile sur un champ de plusieurs mégaoctets.
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const BASE64URL = /^[A-Za-z0-9_-]*={0,2}$/

/** Les octets d'un champ encodé, lu strictement (alphabet, longueur, remplissage) ; `null` s'il ne l'est pas. */
function decoded(value: unknown, encoding: "base64" | "base64url"): Uint8Array | null {
  if (typeof value !== "string") return null
  if (encoding === "base64") return value.length % 4 === 0 && BASE64.test(value) ? new Uint8Array(Buffer.from(value, "base64")) : null
  const bare = value.replace(/=+$/, "")
  // Un remplissage, s'il y en a un, complète la longueur à un multiple de 4 ; un reste d'un caractère ne code rien.
  if (!BASE64URL.test(value) || bare.length % 4 === 1 || (bare.length !== value.length && value.length % 4 !== 0)) return null
  return new Uint8Array(Buffer.from(bare, "base64url"))
}

/** L'adresse rendue par le tiers, lue ; `null` si elle ne se lit pas. */
function addressOf(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/**
 * L'authentification du compte ne part que vers une origine : celle déclarée (`origin`), sinon celle de l'adresse de
 * base. Sous `origin`, le texte reçu commence aussi par elle, suivie de `/`, sans rien que l'analyse réécrirait :
 * identifiants, port, même celui par défaut, et barre oblique inverse sont refusés, jamais normalisés.
 */
function ownOrigin(file: ConnectorFileOutput, value: string, url: URL, baseUrl: string): boolean {
  if (file.origin === undefined) return url.origin === new URL(baseUrl).origin
  return value.startsWith(`${file.origin}/`) && !REWRITTEN.test(value) && url.origin === file.origin
}

/** Une adresse qui se télécharge : `https`, sans identifiants. */
const downloadable = (url: URL): boolean => url.protocol === "https:" && url.username === "" && url.password === ""

/** Le type annoncé, sans ses paramètres, en minuscules ; `null` s'il n'est pas dit. */
function announcedType(type: string | null): string | null {
  const media = type?.split(";")[0].trim().toLowerCase() ?? ""
  return media === "" ? null : media
}

/**
 * Ce que le moteur garde d'un fichier lu : son nom retenu et ses octets ; `answer`, la réponse JSON qui le portait (pour
 * la quantité réglée d'un travail en tâche de fond), `null` quand le fichier est le corps même de la réponse.
 */
type ReadFile = { name: string; bytes: Uint8Array; answer: unknown }

/** Les refus d'une fonction qui rend un fichier. */
type Refusals = ReturnType<typeof refusalsOf>

/** Le nom du fichier (`nameOf`), ou `file_extension_refused`, comme la lib Python, quand aucun n'a d'extension déclarée. */
function nameOrRefusal(fail: Refusals, file: ConnectorFileOutput, args: Record<string, unknown>, answer: NamingAnswer): string {
  const name = nameOf(file, typesOf(file), args, answer)
  if (name === null) throw fail.extension()
  return name
}

/**
 * Le nom d'un fichier, puis son type annoncé, l'un de ceux de l'extension retenue (ou neutre, ou absent), contrôlé avant
 * toute lecture de ses octets ; rend le nom.
 */
function namedAndTyped(fail: Refusals, file: ConnectorFileOutput, args: Record<string, unknown>, head: { type: string | null; headers: Headers; json: unknown }): string {
  const name = nameOrRefusal(fail, file, args, head)
  const extension = fileExtension(name)
  const announced = announcedType(head.type)
  if (announced !== null && !NEUTRAL_TYPES.includes(announced) && !typesOf(file)[extension].includes(announced)) {
    throw fail.type(/^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/.test(announced) ? announced : "another type", extension)
  }
  return name
}

/** Les octets lus d'un fichier : sous la borne, non vides. */
function fileOf(fail: Refusals, max: number, read: { name: string; bytes: Uint8Array | null; empty: string; answer: unknown }): ReadFile {
  if (read.bytes === null || read.bytes.byteLength > max) throw fail.tooLarge()
  if (read.bytes.byteLength === 0) throw fail.missing(read.empty)
  return { name: read.name, bytes: read.bytes, answer: read.answer }
}

/** La taille encodée en base64 de `bytes` octets. */
const encodedSize = (bytes: number) => 4 * Math.ceil(bytes / 3)

/**
 * Lit le fichier chez le tiers, sous le délai de la fonction, lecture du corps comprise, et sous `maxBytes`. `body` : la
 * requête de `requestJson`, qui demande les types déclarés et rend les octets, sauf si leur texte entier est un refus de la
 * fonction (`wholeBodyRefusal`), jugé sur les octets reçus, avant de les convertir en UTF-8 (`fallbackEncoding`, `asUtf8`). `url` : la réponse JSON (ses `expect`
 * joués), puis l'adresse au chemin `path`, téléchargée par le transport gardé (`https`, hôte public, aucune
 * redirection), sans authentification, ou, sous `auth: account`, avec celle du compte vers l'origine de l'adresse de
 * base seulement, ou, si elle est déclarée, vers `origin` seulement. `base64`, `base64url` : la réponse JSON lue jusqu'à la taille encodée de `maxBytes` au-delà des 4 Mo
 * d'une réponse ordinaire, le champ décodé strictement. `json` : la réponse JSON (4 Mo au plus, sinon `file_too_large` ;
 * illisible, `file_unreadable`), ses `expect` joués, entière ou sa branche au chemin `path`, écrite par `JSON.stringify`
 * et bornée par `maxBytes`, nommée par son gabarit, sans contrôle du type annoncé. `text` : la réponse JSON lue comme pour
 * `json`, entière ou sa branche au chemin `path`, qui doit être une chaîne (absente, nulle ou vide : `file_missing` ;
 * toute autre valeur : `file_unreadable`), écrite telle quelle en UTF-8 (`TextEncoder`), bornée par `maxBytes`, nommée
 * comme les autres (champ, gabarit), sans contrôle du type annoncé. Rien n'est gardé ici.
 */
async function readFile(prepared: PreparedFunction, file: ConnectorFileOutput, args: Record<string, unknown>, exchange: Exchange): Promise<ReadFile> {
  const { api, request, fetcher, resign } = exchange
  const fail = refusalsOf(prepared, file)
  const max = maxBytesOf(file)
  if (file.from === "json" || file.from === "text") {
    const json = await requestJson(api, request, fetcher, { resign, bound: { maxBytes: MAX_ANSWER_BYTES, tooLarge: fail.tooLarge }, unreadable: () => fail.unreadable("an answer that is not JSON") })
    exchange.expect(json)
    const value = file.path === undefined ? json : valueAt(json, file.path)
    if (file.from === "text") {
      if (!given(value)) throw fail.missing(file.path === undefined ? "its answer is empty" : `${file.path} is empty`)
      if (typeof value !== "string") throw fail.unreadable(file.path === undefined ? "an answer that is not text" : `a value at ${file.path} that is not text`)
      const bytes = new TextEncoder().encode(value)
      return fileOf(fail, max, { name: nameOrRefusal(fail, file, args, { headers: null, json }), bytes, empty: "its text is empty", answer: json })
    }
    if (!nonEmpty(value)) throw fail.missing(file.path === undefined ? "its answer is empty" : `${file.path} is empty`)
    const bytes = new TextEncoder().encode(JSON.stringify(value))
    return fileOf(fail, max, { name: nameOrRefusal(fail, file, args, { headers: null, json: null }), bytes, empty: "its answer is empty", answer: json })
  }
  const accept = [...new Set(Object.values(typesOf(file)).flat())].join(", ")
  let name = ""
  const named = (json: unknown) => (head: Omit<FileAnswer, "bytes">) => {
    name = namedAndTyped(fail, file, args, { ...head, json })
  }
  if (file.from === "body") {
    const asking = (sent: ApiRequest): ApiRequest => ({ ...sent, headers: { ...sent.headers, accept } })
    const renewed = resign
      ? async () => {
          const again = await resign()
          return again === null ? null : asking(again)
        }
      : undefined
    const answer = await requestFile(api, asking(request), fetcher, { resign: renewed, maxBytes: max, before: named(null) })
    const refused = answer.bytes && wholeBodyRefusal(prepared.connector, prepared.fn, answer.status, answer.bytes)
    if (refused) throw refused
    const bytes = answer.bytes && file.fallbackEncoding ? asUtf8(answer.bytes, max) : answer.bytes
    return fileOf(fail, max, { name, bytes, empty: "its body is empty", answer: null })
  }
  const path = file.path ?? ""
  const bound = file.from === "url" ? undefined : { maxBytes: MAX_ANSWER_BYTES + encodedSize(max), tooLarge: fail.tooLarge }
  const json = await requestJson(api, request, fetcher, { resign, bound })
  exchange.expect(json)
  const value = valueAt(json, path)
  if (!given(value)) throw fail.missing(`${path} is empty`)
  if (file.from === "url") {
    if (typeof value !== "string") throw fail.unreadable("a file address that is not text")
    const url = addressOf(value)
    // L'origine d'abord : sous le compte, une adresse hors de l'API (en `http` sur le même hôte aussi) n'est pas la sienne.
    if (url && file.auth === "account" && !ownOrigin(file, value, url, api.baseUrl)) throw fail.foreign()
    if (!url || !downloadable(url)) throw fail.address()
    const headers: Record<string, string> = { accept }
    if (file.auth === "account") {
      const signature = exchange.signature()
      Object.assign(headers, signature.headers)
      for (const [name, item] of signature.query) url.searchParams.append(name, item)
    }
    const reading = { maxBytes: max, before: named(json), interrupted: fail.interrupted }
    const downloaded = await requestDownload(api, { url: url.href, headers }, exchange.download, reading).catch((error: unknown) => {
      // Un refus du transport gardé (un hôte interne) : l'adresse ne se dit pas, ni son hôte.
      throw error instanceof PlatformError && error.code === "not_enabled" ? fail.address() : error
    })
    if (!downloaded.file) throw fail.downloadRefused(downloaded.status)
    return fileOf(fail, max, { name, bytes: downloaded.file.bytes, empty: `the file at ${path} is empty`, answer: json })
  }
  const bytes = decoded(value, file.from)
  if (!bytes) throw fail.unreadable()
  name = namedAndTyped(fail, file, args, { type: null, headers: new Headers(), json })
  return fileOf(fail, max, { name, bytes, empty: `${path} is empty`, answer: json })
}

/** La fin d'échéance dite à l'assistant : `2026-10-22 09:12`, en UTC, à la minute (jamais plus tard que l'échéance). */
const untilText = (at: Date) => at.toISOString().slice(0, 16).replace("T", " ")

/**
 * Le résultat d'un fichier gardé : un texte, son lien sous la forme d'une page (`fileLink`, à son adresse `/f/<id>`, jamais
 * celle du tiers), puis les mêmes données en champs, `{ file: { id, name, mime, size, expires_at, url } }`. Le texte ne
 * promet que ce qui est écrit : passer l'identifiant à une fonction qui prend un fichier.
 */
function keptOutput(fn: ConnectorFunctionDefinition, kept: TransitFile, route: string): FunctionOutput {
  const expires = new Date(kept.expiresAt)
  return {
    text: [
      `${servedName(fn)}: file ready: ${fileLink(kept, route)}, yours until ${untilText(expires)} UTC.`,
      `Pass its id ${kept.id} as is to a function that takes a file; it is deleted once sent, or at that time.`,
    ].join("\n"),
    data: { file: { id: kept.id, name: kept.name, mime: kept.mime, size: kept.size, expires_at: expires.toISOString(), url: filePath(kept.id, route) } },
  }
}

/**
 * Une fonction qui rend un fichier, de bout en bout : sans stockage, `not_enabled` avant tout appel au tiers ; l'appel
 * (contrôles, fichiers envoyés consommés après un appel réussi, marque du compte) avec la lecture du fichier ; puis le
 * fichier rangé en transit de l'appelant (`keep`), jamais avant d'être lu en entier sous sa borne. Tout refus le dit au
 * log, par son nom ou son code, sans l'adresse.
 */
export async function runFileOutput(prepared: PreparedFunction, call: DescribedCall, args: Record<string, unknown>, file: ConnectorFileOutput): Promise<FunctionOutput> {
  const { connector, fn } = prepared
  const files = call.files
  if (!files) {
    console.error(`[platform] connector ${connector.name}: ${fn.name} called without the transit files of the caller`)
    throw new PlatformError("internal", "Internal error.")
  }
  requireStore()
  try {
    // Les réponses JSON qui portaient le fichier, pas le fichier : ce que lit la quantité réglée.
    const answered = call.answered && ((answers: readonly unknown[]) => call.answered?.(answers.map((read) => (read as ReadFile).answer)))
    const meter = call.meter && { ...call.meter, read: (page: number, read: unknown) => call.meter?.read(page, (read as ReadFile).answer) }
    const { answers } = await executeDescribed(prepared, { ...call, answered, meter }, args, (exchange) => readFile(prepared, file, args, exchange))
    const { name, bytes } = answers[0] as ReadFile
    const kept = await files.keep({ name, bytes }).catch((error: unknown) => {
      // Le tiers a rendu autre chose : rien dans les arguments de l'appelant n'est à corriger.
      const refusal = error instanceof PlatformError && error.details?.reason === CONTENT_MISMATCH ? refusalsOf(prepared, file).content(name) : null
      if (!prepared.api.writes) throw refusal ?? error
      // La fonction qui écrit a déjà agi : ni ce refus (`refusalsOf` le dit), ni une panne du rangement ne la fait rejouer.
      throw refusal ?? inDoubt(`${fn.name}: ${connector.label} gave the file, which could not be kept`)
    })
    return keptOutput(fn, kept, files.route)
  } catch (error) {
    const named = error instanceof PlatformError && typeof error.details?.refusal === "string" && error.details.refusal.startsWith("file_")
    if (!named) console.error(`[platform] connector ${connector.name}: ${fn.name}: file not kept (${error instanceof PlatformError ? error.code : error instanceof Error ? error.name : typeof error})`)
    throw error
  }
}
