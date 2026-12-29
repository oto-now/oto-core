// Types de `org-format.mjs`, l'entrée `/export-format` du paquet : un hôte le compile sans `allowJs`.
export type ExportField = { name: string; type: string; text: string }
export type ExportLeft = { name: string; reason: string }
export type ExportFile = { file: string; about: string; where: string; fields: ExportField[]; left: ExportLeft[] }

/** Le format d'un export d'organisation par cette version du paquet : à publier telle quelle. Phrases en français. */
export declare function exportFormat(): { reading: string[]; files: ExportFile[]; left: ExportLeft[] }
export declare function fieldsDocument(folder: { tables: string[]; sends: boolean; kind: 'organisation' | 'espace-prive'; version: string; snapshot: string }): string
