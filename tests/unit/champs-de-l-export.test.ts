// La description des champs d'un export d'organisation (`cli/org-fields.mjs`) suit la carte (`cli/org-map.mjs`) : une phrase
// par champ écrit, aucune de trop, et l'entrée `/export-format`, qu'une application publie, les rend toutes.
import { describe, expect, it } from "vitest"
import { exportFormat, fieldsDocument } from "@otomata_tech/oto_platform/export-format"
import { FIELDS, PEOPLE_FIELDS, PRIVATE_FIELDS, SENDS_FIELDS } from "../../packages/plateforme/cli/org-fields.mjs"
import { ABOUT } from "../../packages/plateforme/cli/org-folder.mjs"
import { EXPORTED, LEFT, OWN } from "../../packages/plateforme/cli/org-map.mjs"

// Écrit en plus des colonnes de la carte (`journalColumns`, `cli/org-scope.mjs` ; `ownColumns`, `cli/org-own.mjs`).
const COMPUTED: Record<string, string[]> = { journal: ["called"], ...Object.fromEntries(OWN.map((table) => [table.name, ["path", "title"]])) }
const WRITTEN = [...EXPORTED, ...OWN]

describe("fields of an organisation export", () => {
  it("should have one sentence per exported field, and none for a field that does not leave", () => {
    const written = WRITTEN.map((table) => [table.name, [...table.columns, ...(COMPUTED[table.name] ?? [])]])
    expect(Object.keys(FIELDS).sort()).toEqual(WRITTEN.map((table) => table.name).sort())
    expect(WRITTEN.map((table) => [table.name, Object.keys(FIELDS[table.name])])).toEqual(written)
    expect(WRITTEN.map((table) => table.name).filter((name) => !ABOUT[name])).toEqual([])
  })

  it("should write each as a sentence a reader without the code understands", () => {
    const sentences = [...Object.entries(FIELDS), ...Object.entries(PRIVATE_FIELDS), ["personnes", PEOPLE_FIELDS] as const, ["envois", SENDS_FIELDS] as const].flatMap(([table, fields]) => Object.entries(fields).map(([name, [, text]]) => ({ field: `${table}.${name}`, text })))
    expect(sentences.filter(({ text }) => !/^[A-ZÉÀ].*\.$/.test(text) || text.includes("'") || /VÉRIFIER|\n/.test(text))).toEqual([])
    const files = new Set(["personnes.jsonl", ...WRITTEN.map((table) => `${table.name}.jsonl`)])
    expect(sentences.filter(({ text }) => (text.match(/[a-z_]+\.jsonl/g) ?? []).some((file) => !files.has(file)))).toEqual([])
  })

  it("should give a host the whole format of this version: every file, its fields, and what is left with its reason", () => {
    const { files, left } = exportFormat()
    expect(files.map((file) => file.file)).toEqual([...WRITTEN.map((table) => `donnees/${table.name}.jsonl`), "personnes.jsonl", "envois.jsonl"])
    expect(files.find((file) => file.file === "donnees/node_shares.jsonl")?.left).toEqual([{ name: "token", reason: expect.any(String) }])
    // « Aucune archive ne contient » : une table que porte celle d'une personne n'y est pas dite laissée.
    expect(left.map((table) => table.name)).toEqual(Object.keys(LEFT).filter((name) => !OWN.some((table) => table.name === name)))
    const where = (name: string) => files.find((file) => file.file === `donnees/${name}.jsonl`)?.where
    expect([where("nodes"), where("members")]).toEqual(["Les deux archives", "Archive de l’organisation"])
    expect(where("feedback")).toMatch(/^Archive d’une personne/)
    expect(OWN.map((table) => where(table.name)).filter((text) => !text?.startsWith("Archive d’une personne seulement"))).toEqual([])
    expect(where("journal")).toMatch(/^Archive de l’organisation, sans le contenu des demandes/)
    // Le contenu d'une demande n'est décrit que dans l'archive de sa personne, où rien ne le dit laissé.
    const folder = { tables: ["journal"], version: "1.0.0", snapshot: "2026-01-01" }
    const [whole, own] = (["organisation", "espace-prive"] as const).map((kind) => fieldsDocument({ ...folder, sends: false, kind }))
    expect([whole.includes("| `args` |"), whole.includes("`args` (")]).toEqual([false, true])
    expect([own.includes("| `args` |"), own.includes("`args` (")]).toEqual([true, false])
    expect(files.flatMap((file) => file.fields).filter((field) => !field.type || !field.text)).toEqual([])
  })
})
