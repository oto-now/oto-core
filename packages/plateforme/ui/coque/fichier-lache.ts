// Un fichier lâché sur le rail : ce que ses lignes lisent, sans le dialogue d'import (`import-de-fichier.tsx`), qui se
// charge à son ouverture. Dans le même module, les lignes l'entraînaient dans le JavaScript de chaque page.
import { createContext, type DragEvent } from "react"

/** Un glisser qui porte un fichier, pas une ligne du rail : `dataTransfer.types` contient `Files`. */
export const aDesFichiers = (evenement: DragEvent) => Array.from(evenement.dataTransfer?.types ?? []).includes("Files")

/** Un fichier lâché sur une ligne du rail (AC-a3, AC-b1) : le dialogue s'ouvre sous ce nœud, le fichier lu. */
export const DeposerSurLeRail = createContext<((chemin: string, fichier: File) => void) | null>(null)
