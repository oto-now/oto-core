// Le lecteur de document Word `docx` du paquet (`lecture-des-fichiers.md` § Le lecteur Word) : une partie par titre, sinon
// des suites de lignes ; titres, listes et tableaux en markdown, révisions lues acceptées, notes à la fin, texte masqué
// retiré. Il court dans le même worker que le tableur (`worker/office.ts`). Sans lui, un document Word joint ne se lirait
// que par son nom.
import { FILE_TYPES } from "../../../schemas/files"
import type { Reader, ReaderInput } from "./types"
import { readOffice } from "./worker/office"

/** Lit un docx ; `source` remplace le script du worker dans un test. */
export const readDocx = (input: ReaderInput, source?: string) => readOffice("docx", input, source)

export const DOCX_READER: Reader = {
  types: [{ extension: "docx", mime: FILE_TYPES.docx }],
  read: (input) => readDocx(input),
}
