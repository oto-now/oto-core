/**
 * Les notes de `migrations check` : une par migration du paquet, `migrations/notes/<nom du fichier SQL sans .sql>.md`.
 */
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

/** Les migrations publiées sans entrée au README, d'où viennent les notes : exceptions figées, la liste ne s'allonge pas. */
const WITHOUT_NOTE = ['20261001090000_v1_2_0', '20261001180000_v1_3_0', '20261003090000_v1_4_0']

/**
 * Les écarts entre les fichiers SQL et leurs notes, `<notes>/<nom du fichier SQL sans .sql>.md` : l'erreur d'un fichier
 * sans note rejoint les siennes dans `results`, une note sans fichier y ajoute son propre résultat.
 */
export function checkNotes(results, notes) {
  const written = new Set(existsSync(notes) ? readdirSync(notes).filter((name) => name.endsWith('.md')).map((name) => basename(name, '.md')).sort() : [])
  for (const { file, errors } of results) {
    const name = basename(file, '.sql')
    if (written.delete(name) || WITHOUT_NOTE.includes(name)) continue
    errors.unshift({ line: 1, rule: 'note-missing', detail: `créer sa note : notes/${name}.md` })
  }
  for (const name of written) {
    const detail = `aucune migration de ce nom : créer ${name}.sql, ou renommer ou retirer la note`
    results.push({ file: join(notes, `${name}.md`), mentions: [], errors: [{ line: 1, rule: 'note-without-migration', detail }] })
  }
}
