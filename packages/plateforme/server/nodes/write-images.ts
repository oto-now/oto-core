// L'adresse des images qu'une écriture ajoute (`imageAddress`) : `https`, écrite sans caractère qui la couperait ; sinon
// refusée, ou en mode tolérant (un fichier importé) gardée en texte dans un bloc `code`, compté dans `keptAsText`. Une
// adresse que la page portait déjà passe telle quelle : une page d'avant cette règle reste modifiable. Appelé par
// `attachFiles`, par où passe toute écriture de page. Sans lui, une page porterait une image que l'écran n'affiche pas.
import { renderBlock } from "../../schemas"
import { IMAGE_ADDRESS_HIDDEN, imageAddress } from "../../schemas/image-address"
import { PlatformError } from "../errors"
import { cut } from "../journal"
import type { DocBlock } from "./document"

/** L'adresse extérieure d'une image ; `null` pour une image jointe ou tout autre bloc. */
function addressOf(block: DocBlock): string | null {
  return block.type === "image" && typeof block.data.src === "string" ? block.data.src : null
}

function refusal(block: DocBlock, src: string): PlatformError {
  const alt = typeof block.data.alt === "string" && block.data.alt !== "" ? ` « ${cut(block.data.alt, 100)} »` : ""
  const why =
    src === IMAGE_ADDRESS_HIDDEN
      ? `${IMAGE_ADDRESS_HIDDEN} stands for an address that read does not show: leave that image exactly as read, delete it, or give a new https address.`
      : "an image needs an https address of 2,000 characters at most. Attach the image to the page instead, or write its address as a link."
  return new PlatformError("invalid_arguments", `Image${alt}: ${why} Nothing was written.`)
}

/** Les blocs d'une écriture, l'adresse de chaque image neuve contrôlée ; `current` : la page avant elle. */
export function checkImages<B extends DocBlock, A extends { blocks: B[]; keptAsText?: number }>(request: { current: readonly DocBlock[]; tolerant: boolean }, applied: A): A {
  const before = new Set(request.current.map(addressOf))
  let kept = 0
  const blocks = applied.blocks.map((block): B => {
    const src = addressOf(block)
    if (src === null || before.has(src)) return block
    const address = imageAddress(src)
    if (address !== null) return address === src ? block : { ...block, data: { ...block.data, src: address } }
    if (!request.tolerant) throw refusal(block, src)
    kept++
    return { ...block, type: "code", text: renderBlock(block, { storedAddresses: true }), data: {} }
  })
  return { ...applied, blocks, ...(kept === 0 ? {} : { keptAsText: (applied.keptAsText ?? 0) + kept }) }
}
