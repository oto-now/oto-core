// Le réglage lu avec la clé (`readFrom`, `setting-read.ts`) quand elle est posée sur un compte : la lecture, une fois admise,
// puis la comparaison à la valeur du compte sous le verrou de sa ligne. Sans ce module, une clé d'une autre société
// remplacerait celle d'un compte partagé, et en ouvrirait les données aux personnes déjà autorisées. Les valeurs comparées ne
// vont dans aucun refus ni log. À part de `setting-read.ts`, que la déclaration importe : celui-ci lit les comptes.
import type { DeclaredAccess } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { managedAccount } from "./accounts"
import { requireUsableConnector } from "./adoption"
import { countProbe } from "./probe-limit"
import { readSetting, readSettingOf } from "./setting-read"

/** Une clé saisie sur un compte : ses champs, complets. */
type KeyEntry = { declared: DeclaredAccess; account: { id: string; connector: string }; fields: Readonly<Record<string, string>> }

/** Ce que l'écriture de la clé fait de la valeur lue : les réglages à poser, ou un refus qui annule l'écriture. */
export type ReadWithKey = (sql: Tx) => Promise<Readonly<Record<string, string>>>

/**
 * Lit le réglage du connecteur avec la clé saisie, hors de toute transaction : le connecteur ouvert à l'organisation, sous la
 * limite des essais (`countProbe`), et le droit de gérer le compte relu après l'attente du service. `null` : le connecteur
 * n'en lit aucun. La fonction rendue se joue dans la transaction qui écrit la clé : la ligne du compte verrouillée, une valeur
 * autre que la sienne refusée (`conflict`, `setting_other_value`) ; sans valeur, la première clé la fixe.
 */
export async function readWithKey(db: PlatformDb, identity: Identity, { declared, account, fields }: KeyEntry): Promise<ReadWithKey | null> {
  const setting = readSettingOf(declared.definition)
  if (!setting) return null
  await requireUsableConnector(db, identity, account.connector)
  countProbe(identity)
  const value = await readSetting(declared, setting, fields)
  const { label } = await managedAccount(db, identity, account.id, { service: "setAccountSecret", gesture: "Setting the secret of" })
  return async (sql) => {
    const [locked] = await sql<{ settings: Record<string, string> }[]>`select settings from platform.accounts where id = ${account.id} for update`
    const kept = locked?.settings[setting.name]
    if (kept !== undefined && kept !== value) {
      throw new PlatformError(
        "conflict",
        `This key gives another ${setting.label} of ${declared.definition.label} than the one of account « ${label} », whose sharing would then open other data: nothing was changed. Add another account for this key. If the first key was the wrong one, delete this account and add another.`,
        { reason: "setting_other_value" },
      )
    }
    return { [setting.name]: value }
  }
}
