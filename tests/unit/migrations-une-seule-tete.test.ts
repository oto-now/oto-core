// @vitest-environment node
// Une seule tête de migrations : deux branches qui ajoutent chacune une migration, fusionnées dans un ordre autre que
// celui de leurs horodatages, laisseraient une migration rangée avant une autre déjà appliquée chez un hôte. Le test
// tient trois choses : des horodatages uniques et bien formés ; une note par fichier (`notes/`), qui s'ouvre sur son nom,
// chaque migration non publiée comprise ; aucune migration non publiée datée avant la dernière version publiée (`_vX_Y_Z.sql`). Entre
// migrations non publiées, l'ordre des fusions ne se lit pas dans les fichiers : le test ne le voit pas.
import fs from "fs"
import path from "path"
import { describe, expect, it } from "vitest"

const dir = path.resolve(__dirname, "../../packages/plateforme/migrations")
const FILE = /^(\d{14})_[a-z0-9_]+\.sql$/
const VERSION = /^\d{14}_v\d+_\d+_\d+\.sql$/

const files = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith(".sql"))
  .sort()

describe("migrations : une seule tête", () => {
  it("chaque fichier est nommé par sa date et son heure, chaque horodatage une seule fois", () => {
    expect(files.filter((name) => !FILE.test(name))).toEqual([])
    const stamps = files.map((name) => name.slice(0, 14))
    expect(stamps.filter((stamp, index) => stamps.indexOf(stamp) !== index)).toEqual([])
  })

  it("chaque note s'ouvre sur le nom de son fichier, chacun une fois, et chaque migration non publiée a la sienne", () => {
    const notes = fs.readdirSync(path.join(dir, "notes")).sort()
    const listed = notes.map((note) => /^`(\d{14}_[^`]+\.sql)`/.exec(fs.readFileSync(path.join(dir, "notes", note), "utf8"))?.[1] ?? note)
    expect(listed).toEqual(notes.map((note) => note.replace(/\.md$/, ".sql")))
    expect(listed.filter((name) => !files.includes(name))).toEqual([])
    const versions = files.filter((name) => VERSION.test(name))
    expect(files.filter((name) => name > versions[versions.length - 1] && !listed.includes(name))).toEqual([])
  })

  it("aucune migration non publiée n'est datée avant la dernière version publiée", () => {
    const versions = files.filter((name) => VERSION.test(name))
    const last = versions[versions.length - 1]
    expect(last).toBeDefined()
    // Après la dernière version, les migrations du développement.
    const unpublished = files.filter((name) => name > last)
    expect(unpublished.every((name) => !VERSION.test(name) && name.slice(0, 14) > last.slice(0, 14))).toBe(true)
  })
})
