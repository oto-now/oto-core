// Le lecteur de tableur `xlsx` du paquet (`lecture-des-fichiers.md` § Ce que rend chaque format) : une partie par
// feuille, en CSV, nommée par la feuille (« (hidden) » pour une feuille cachée), le titre des propriétés du document,
// un résumé des feuilles et de leurs dimensions. Il court dans un worker (`worker/office.ts`). Sans lui, un tableur joint
// ne se lirait que par son nom.
import { FILE_TYPES } from "../../../schemas/files"
import type { Reader, ReaderInput } from "./types"
import { readOffice } from "./worker/office"

/** Lit un xlsx ; `source` remplace le script du worker dans un test. */
export const readXlsx = (input: ReaderInput, source?: string) => readOffice("xlsx", input, source)

export const XLSX_READER: Reader = {
  types: [{ extension: "xlsx", mime: FILE_TYPES.xlsx }],
  read: (input) => readXlsx(input),
}
