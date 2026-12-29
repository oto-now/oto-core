// La liste des envois d'une personne depuis un compte hébergé, le sien ou celui qu'on lui partage (`connecteurs-et-comptes.md` § Liste des envois) : date,
// compte, fonction, destinataire, identifiant du message, issue ; jamais le texte, que rien ne garde. Lue par
// `GET connector-sends/<connecteur>` et par l'écran Connecteurs. La personne qui tient le compte
// lit aussi ceux qu'une autre a faits depuis lui, avec son nom ; celle-ci ne lit que les siens. La base ne rend rien de plus : ni à un
// administrateur, ni à une équipe. Sans elle, une personne ne verrait pas ce qui part en son nom.
import type { SendsPage, SendView } from "../../schemas"
import { accountLevels } from "../access"
import type { PlatformDb } from "../db"
import { memberDirectory } from "../directory"
import { inTransaction } from "../errors"
import { INSTANT } from "../feedback"
import type { Identity } from "../identity"
import { decryptSendText } from "./vault"

const PAGE = 50
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

type SendRow = { id: string; at: string; lent: boolean; borrowed: boolean; sender: string | null; account_id: string | null; label: string | null; function: string; state: SendView["result"]; target_ciphertext: string | null; message_ciphertext: string | null }
type Cursor = { at: string; id: string }

const encodeCursor = (row: SendRow): string => Buffer.from(JSON.stringify([row.at, row.id])).toString("base64url")

/** Un curseur illisible : la liste repart du début (`api-patterns.md § Pagination`). */
function decodeCursor(value: string): Cursor | null {
  try {
    const parts: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"))
    if (!Array.isArray(parts) || parts.length !== 2) return null
    const [at, id] = parts
    return typeof at === "string" && INSTANT.test(at) && typeof id === "string" && UUID.test(id) ? { at, id } : null
  } catch {
    return null
  }
}

/** Un envoi tel que la personne le lit. Un chiffré illisible ne cache que sa valeur, nommée dans `unreadable` : la ligne et la page restent. `names` : les membres, pour nommer qui a envoyé depuis son compte. */
function viewOf(row: SendRow, names: ReadonlyMap<string, string>): SendView {
  const target = row.target_ciphertext === null ? null : decryptSendText(row.id, "target_ciphertext", row.target_ciphertext)
  const messageId = row.message_ciphertext === null ? null : decryptSendText(row.id, "message_ciphertext", row.message_ciphertext)
  const unreadable = [...(row.target_ciphertext !== null && target === null ? ["target" as const] : []), ...(row.message_ciphertext !== null && messageId === null ? ["messageId" as const] : [])]
  return {
    id: row.id,
    at: row.at,
    account: row.account_id === null || row.label === null ? null : { id: row.account_id, label: row.label },
    function: row.function,
    target,
    messageId,
    result: row.state,
    ...(row.lent ? { by: { name: row.sender === null ? null : (names.get(row.sender) ?? null) } } : {}),
    // Le compte d'une autre personne : supprimé ou non, il n'est plus partagé avec l'appelant, et rien ne lui dit lequel des deux.
    ...(row.borrowed && row.account_id === null ? { unshared: true as const } : {}),
    ...(unreadable.length > 0 ? { unreadable } : {}),
  }
}

/** Une page des envois de l'appelant par ce connecteur, et de ceux faits par d'autres depuis le compte qu'il tient, dans cette organisation, du plus récent au plus ancien ; un connecteur sans envoi rend une liste vide. */
export async function listSends(db: PlatformDb, identity: Identity, connector: string, cursor?: string): Promise<SendsPage> {
  const after = cursor === undefined ? null : decodeCursor(cursor)
  const rows = await inTransaction(
    db,
    "listSends: connector_sends",
    (sql) => sql<SendRow[]>`
      select s.id, to_char(s.reserved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at, a.id as account_id, a.label,
             s.user_id is distinct from ${identity.user.id} as lent, s.user_id as sender,
             coalesce(s.holder_user_id, s.user_id) is distinct from ${identity.user.id} as borrowed,
             s.function, s.state, s.target_ciphertext, s.message_ciphertext
        from platform.connector_sends s
        left join platform.accounts a on a.id = s.account_id and a.org_id = s.org_id
       where s.org_id = ${identity.org.id} and (s.user_id = ${identity.user.id} or s.holder_user_id = ${identity.user.id}) and s.connector = ${connector}
         ${after ? sql`and (s.reserved_at, s.id) < (${after.at}::text::timestamptz, ${after.id}::uuid)` : sql``}
       order by s.reserved_at desc, s.id desc
       limit ${PAGE + 1}`,
    "server",
  )
  const page = rows.slice(0, PAGE)
  // Le compte d'une autre personne ne se nomme que s'il est encore partagé avec l'appelant.
  const lentIds = [...new Set(page.flatMap((row) => (row.borrowed && row.account_id !== null ? [row.account_id] : [])))]
  const levels = lentIds.length > 0 ? await accountLevels(db, identity, lentIds) : new Map<string, number>()
  const shown = page.map((row) => (row.borrowed && row.account_id !== null && (levels.get(row.account_id) ?? 0) === 0 ? { ...row, account_id: null, label: null } : row))
  const last = shown.at(-1)
  const names = new Map(shown.some((row) => row.lent) ? (await memberDirectory(db, identity.org.id)).map((person) => [person.userId, person.name]) : [])
  return { sends: shown.map((row) => viewOf(row, names)), nextCursor: rows.length > PAGE && last ? encodeCursor(last) : null }
}
