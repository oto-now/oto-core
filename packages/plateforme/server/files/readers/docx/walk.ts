// Une partie XML d'un document Word, parcourue avec son chemin d'éléments (`lecture-des-fichiers.md` § Le lecteur Word) :
// le visiteur reçoit chaque élément et la pile de ses parents, et écarte tout un sous-arbre en rendant `false`. Un XML mal
// formé, une autre racine et une imbrication sans fin sont refusés. Sans lui, chaque lecture tiendrait sa propre pile, et
// une propriété se confondrait avec la même sous un autre parent.
import { damaged, type InflateBudget, type ZipArchive } from "../archive"
import { scanPart } from "../opc"
import { ReaderStatusError } from "../status"
import type { XmlAttributes } from "../xml"

/** Éléments imbriqués au plus : vingt tableaux et leurs zones de texte en demandent moins de la moitié. */
const DEPTH_MAX = 512

/** Le visiteur d'une partie ; `path` : les noms ouverts, l'élément courant en dernier. */
export type Visitor = {
  /** `false` : rien de cet élément n'est visité, ni son contenu ni sa fin. */
  open?: (name: string, attributes: XmlAttributes, path: readonly string[]) => boolean | void
  text?: (text: string, path: readonly string[]) => void
  close?: (name: string, path: readonly string[]) => void
  /** Chaque élément, ceux d'un sous-arbre écarté compris : pour compter, jamais pour lire. */
  seen?: (name: string) => void
}

export type PartSource = { zip: ZipArchive; part: string; budget: InflateBudget }

export const notWord = () => new ReaderStatusError({ status: "unsupported", detail: "it is not a Word document" })

/** Parcourt une partie dont l'élément racine est `root`. */
export function walkPart(source: PartSource, root: string, visitor: Visitor): void {
  const path: string[] = []
  let rootSeen = false
  let skippedAt = 0
  scanPart(source.zip, source.part, source.budget, () => ({
    open: (name, attributes) => {
      if (path.length === 0) {
        if (rootSeen || name !== root) throw notWord()
        rootSeen = true
      }
      if (path.length >= DEPTH_MAX) throw new ReaderStatusError({ status: "too_large", detail: `its XML is nested more than ${DEPTH_MAX} deep` })
      path.push(name)
      visitor.seen?.(name)
      if (skippedAt === 0 && visitor.open?.(name, attributes, path) === false) skippedAt = path.length
    },
    text: (text) => {
      if (skippedAt === 0) visitor.text?.(text, path)
    },
    close: (name) => {
      if (path.at(-1) !== name) throw damaged("its XML is not well formed")
      if (skippedAt === 0) visitor.close?.(name, path)
      else if (skippedAt === path.length) skippedAt = 0
      path.pop()
    },
  }))
  if (!rootSeen || path.length > 0) throw damaged("its XML is not well formed")
}

/** Une propriété à deux états (`<w:vanish/>`) : vraie sans valeur. */
export const isOn = (attributes: XmlAttributes) => !["0", "false", "off"].includes(attributes.val ?? "1")

/** Un entier de `0` à `max`, `null` pour toute autre valeur. */
export function integer(value: string | undefined, max: number): number | null {
  const read = value === undefined || value === "" ? Number.NaN : Number(value)
  return Number.isInteger(read) && read >= 0 && read <= max ? read : null
}
