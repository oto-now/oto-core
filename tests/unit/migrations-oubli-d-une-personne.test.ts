// @vitest-environment node
// `forget_user` se redéfinit en entier : deux lots écrits en parallèle qui y ajoutent chacun leur table se recouvrent sans
// conflit de texte, et le dernier joué fait disparaître les lignes de l'autre. Chaque définition garde donc toutes les
// suppressions de la précédente, par table, et toutes ses mises à jour, par table et colonne. Les conditions (`where`) ne se
// comparent pas : l'effet se vérifie en base.
import fs from "fs"
import path from "path"
import { describe, expect, it } from "vitest"

const MIGRATIONS = path.resolve(__dirname, "../../packages/plateforme/migrations")
const DEFINITION = /^create (?:or replace )?function platform\.forget_user\([\s\S]*?^end;/gim
const DELETED = /\bdelete from (platform\.\w+)/gi
const UPDATED = /\bupdate (platform\.\w+)(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\s+([\s\S]*?)(?=\bwhere\b|\bfrom\b|;)/gi
const COLUMN = /(?:^|,)\s*(\w+)\s*=/g

/** Ce qu'un corps efface : « table » pour une suppression, « table.colonne » pour une mise à jour. */
function erased(body: string): Set<string> {
  const rows = [...body.matchAll(DELETED)].map(([, table]) => `${table}`)
  const columns = [...body.matchAll(UPDATED)].flatMap(([, table, set]) => [...(set ?? "").matchAll(COLUMN)].map(([, column]) => `${table}.${column}`))
  return new Set([...rows, ...columns])
}

/** Chaque définition de la fonction, dans l'ordre où elles se jouent, et ce qu'elle efface. */
function definitions(): { file: string; erases: Set<string> }[] {
  const files = fs.readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql")).sort()
  return files.flatMap((file) => {
    const sql = fs.readFileSync(path.join(MIGRATIONS, file), "utf8")
    return [...sql.matchAll(DEFINITION)].map(([body]) => ({ file, erases: erased(body) }))
  })
}

describe("forget_user, from one migration to the next", () => {
  it("should never lose a table or a column that an earlier definition erases", () => {
    const all = definitions()
    expect(all.length).toBeGreaterThan(5)
    const lost = all.flatMap(({ file, erases }, i) => [...(all[i - 1]?.erases ?? [])].filter((one) => !erases.has(one)).map((one) => `${file} loses ${one}`))
    expect(lost).toEqual([])
    expect(all.at(-1)?.erases).toContain("platform.accounts.created_by")
    expect(all.at(-1)?.erases).toContain("platform.pending_revocations")
  })
})
