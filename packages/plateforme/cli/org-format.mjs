/**
 * La description du format d'un export d'organisation, champ par champ, tirée de la carte (`org-map.mjs`) et des phrases
 * (`org-fields.mjs`) : l'entrée `/export-format` du paquet, qu'une application publie pour la version qu'elle sert, et le
 * fichier `CHAMPS.md` de chaque archive. Aucune donnée, aucune connexion.
 */
import { ABOUT, leftOf, PEOPLE, SENDS, SENDS_ABOUT, tableFile } from './org-folder.mjs'
import { FIELDS, PEOPLE_FIELDS, PRIVATE_FIELDS, SENDS_FIELDS } from './org-fields.mjs'
import { EXPORTED, LEFT, OWN } from './org-map.mjs'
import { PRIVATE_TABLES } from './org-scope.mjs'

/**
 * @typedef {{ name: string, type: string, text: string }} Field
 * @typedef {{ name: string, reason: string }} Left
 * @typedef {{ file: string, about: string, where: string, fields: Field[], left: Left[] }} FileFormat
 */

const BOTH = 'Les deux archives'
const whereOf = (/** @type {string} */ name) => {
  if (name === 'feedback') return 'Archive d’une personne, pour ses propres retours ; archive de l’organisation seulement si elle montre les retours à ses administrateurs, sinon seul leur nombre y est dit'
  if (name === 'node_favorites') return 'Archive d’une personne seulement, pour ses propres favoris'
  if (name === 'comment_assistant_reads') return 'Archive d’une personne seulement, pour ce que son propre assistant a lu'
  if (name === 'comment_reads') return 'Archive d’une personne seulement, pour ce qu’elle a marqué elle-même'
  if (name === 'journal') return 'Archive de l’organisation, sans le contenu des demandes ; archive d’une personne, pour ses propres appels'
  return PRIVATE_TABLES.some((table) => table.name === name) ? BOTH : 'Archive de l’organisation'
}

/** Comment lire les fichiers : formats et normes, pour la page de l'hôte comme pour l'archive. */
const READING = [
  'Les fichiers de `donnees/`, `personnes.jsonl` et `envois.jsonl` sont au format JSON Lines, en UTF-8 : une ligne, un objet JSON. Les dates suivent la norme ISO 8601, en temps universel. Un champ vide vaut `null`. Un identifiant relie un fichier à un autre. Les fichiers joints gardent leur format d’origine. L’archive est un fichier `tar` chiffré au format OpenPGP, qui s’ouvre avec GnuPG.',
  'Les champs déclarés secrets ne sont pas exportés. Un secret écrit par une personne dans une page, un fichier ou un réglage part avec l’archive.',
]

const PEOPLE_FORMAT = { file: PEOPLE, about: 'le nom et l’adresse, quand ils sont connus, derrière chaque identifiant de personne', where: BOTH, fields: fieldsOf(PEOPLE_FIELDS), left: [] }

const SENDS_FORMAT = { file: SENDS, about: SENDS_ABOUT, where: 'Archive d’une personne, si elle a de tels envois ou un compte relié', fields: fieldsOf(SENDS_FIELDS), left: [] }

/** @param {Record<string, [string, string]>} described @returns {Field[]} */
function fieldsOf(described) {
  return Object.entries(described).map(([name, [type, text]]) => ({ name, type, text }))
}

/**
 * @param {string[]} [tables] les tables à décrire ; toutes sans lui
 * @param {{ kind?: 'organisation' | 'espace-prive', sends?: boolean }} [which] l'archive décrite, les deux sans `kind` ; avec la liste des envois ou non
 * @returns {FileFormat[]}
 */
function filesOf(tables, { kind, sends = true } = {}) {
  const held = [...EXPORTED, ...OWN].filter((table) => tables === undefined || tables.includes(table.name))
  return [
    ...held.map((table) => {
      const own = kind === 'organisation' ? [] : fieldsOf(PRIVATE_FIELDS[table.name] ?? {})
      return {
        file: tableFile(table.name),
        about: ABOUT[table.name],
        where: whereOf(table.name),
        fields: [...fieldsOf(FIELDS[table.name]), ...own.map((field) => (kind ? field : { ...field, text: `Dans l’archive d’une personne seulement. ${field.text}` }))],
        // Un champ d'une seule des deux archives est décrit, et la raison qui le tient hors de l'autre se lit à côté.
        left: Object.entries(leftOf(table, kind)).map(([name, reason]) => ({ name, reason })),
      }
    }),
    PEOPLE_FORMAT,
    ...(sends ? [SENDS_FORMAT] : []),
  ]
}

/** Le format entier de cette version du paquet : chaque fichier, ses champs, ce qui en est laissé, et les tables qu'aucune des deux archives ne porte. */
export const exportFormat = () => ({ reading: READING, files: filesOf(), left: Object.entries(LEFT).filter(([name]) => !OWN.some((table) => table.name === name)).map(([name, reason]) => ({ name, reason })) })

/** Une barre verticale couperait la cellule. */
const cell = (/** @type {string} */ text) => text.replaceAll('|', '\\|')

/**
 * `CHAMPS.md` : les champs des fichiers d'un dossier.
 * @param {{ tables: string[], sends: boolean, kind: 'organisation' | 'espace-prive', version: string, snapshot: string }} folder
 */
export function fieldsDocument({ tables, sends, kind, version, snapshot }) {
  const files = filesOf(tables, { kind, sends }).map(({ file, about, fields, left }) =>
    [
      `## \`${file}\``,
      `${about[0].toUpperCase()}${about.slice(1)}.`,
      ['| Champ | Type | Ce qu’il dit |', '|---|---|---|', ...fields.map(({ name, type, text }) => `| \`${name}\` | ${type} | ${cell(text)} |`)].join('\n'),
      ...(left.length > 0 ? [`Laissés : ${left.map(({ name, reason }) => `\`${name}\` (${reason})`).join(' ; ')}.`] : []),
    ].join('\n\n'),
  )
  return `${[
    '# Les champs de cet export',
    `Version d’oto : ${version}. Export du ${snapshot}. Ce texte décrit l’archive ${kind === 'organisation' ? 'de l’organisation' : 'de l’espace privé d’une personne'}.`,
    ...READING,
    ...files,
  ].join('\n\n')}\n`
}
