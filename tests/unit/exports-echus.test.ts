// @vitest-environment node
// Les exports échus d'une organisation (`cli/expired-exports.mjs`) : seule une clé qui a exactement la forme qu'écrit
// `exportKey` part, à la seconde de son échéance ; toute autre clé reste, même listée. Sans réseau ni base.
import { describe, expect, it } from "vitest"
import { removeExpiredExports } from "../../packages/plateforme/cli/expired-exports.mjs"
import { exportKey } from "../../packages/plateforme/server/transfer/files"
import { TREE_EXPORT_URL_SECONDS } from "../../packages/plateforme/schemas/tree-transfer"

const ORG = "aaaaaaaa-0000-4000-8000-000000000001"
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002"
const UUID = "bbbbbbbb-0000-4000-8000-000000000001"
const NOW = 1_800_000_000_000

/** Un bucket qui rend ces clés, quel que soit le préfixe, et retient ce qu'on lui retire. */
function bucket(keys: string[]) {
  const removed: string[] = []
  return { removed, list: async () => keys, remove: async (key: string) => void removed.push(key) }
}

describe("expired exports of an organisation", () => {
  it.each(["json", "zip"] as const)("should remove a %s export from the second it expires, and not before", async (format) => {
    const key = exportKey(ORG, format, NOW)
    const expiry = NOW + TREE_EXPORT_URL_SECONDS * 1000
    const [before, at] = [bucket([key]), bucket([key])]
    expect(await removeExpiredExports(before, ORG, expiry - 1)).toEqual({ removed: 0, refused: [] })
    expect(await removeExpiredExports(at, ORG, expiry)).toEqual({ removed: 1, refused: [] })
    expect({ before: before.removed, at: at.removed }).toEqual({ before: [], at: [key] })
  })

  it("should leave every key that is not exactly an export of the organisation", async () => {
    const prefix = `${ORG}/exports/`
    const names = ["", "-abc.json", "0x10-a.json", "1e3-a.json", "2-x/../../autre", `170000000-${UUID}.json`, `17000000000-${UUID}.json`, `1700000000-${UUID}`, `1700000000-${UUID}.csv`, `1700000000-${UUID}.json.zip`, `1700000000-${UUID}.json\n`, `1700000000-${UUID.toUpperCase()}.json`, ` 1700000000-${UUID}.json`, `sous/1700000000-${UUID}.json`, "1700000000-a.json"]
    const store = bucket([...names.map((name) => `${prefix}${name}`), `${OTHER}/exports/1700000000-${UUID}.json`, `${ORG}/${UUID}`, `1700000000-${UUID}.json`])
    expect(await removeExpiredExports(store, ORG, NOW)).toEqual({ removed: 0, refused: [] })
    expect(store.removed).toEqual([])
  })
})
