// Les adresses que portent un `srcset` et un style (`confirm-html.ts`), lues en un passage : chaque caractère n'est relu
// qu'un nombre fixe de fois, quelle que soit la valeur. Sans ce module, une image à plusieurs tailles ou le fond d'une page
// mènerait ailleurs sans que la personne le voie.

const BLANK = /\s/

/** Les adresses d'un `srcset`, découpées comme la norme : une virgule dans une adresse en fait partie, en fin elle la sépare. */
export function srcsetAddresses(srcset: string): string[] {
  const found: string[] = []
  let at = 0
  const skip = (more: (char: string) => boolean): void => {
    while (at < srcset.length && more(srcset[at])) at += 1
  }
  for (;;) {
    skip((char) => char === "," || BLANK.test(char))
    if (at >= srcset.length) return found
    const start = at
    skip((char) => !BLANK.test(char))
    let end = at
    while (srcset[end - 1] === ",") end -= 1
    found.push(srcset.slice(start, end))
    if (end < at) continue
    // Les descripteurs, jusqu'à la virgule qui n'est pas entre parenthèses.
    let inside = false
    skip((char) => {
      inside = char === "(" || (inside && char !== ")")
      return inside || char !== ","
    })
  }
}

/** Le nom `url` d'un style, une lettre pouvant y être écrite par son code (`\75 rl`). */
const URL_NAME = String.raw`(?:\\?u|\\0{0,4}[57]5\s?)(?:\\?r|\\0{0,4}[57]2\s?)(?:\\?l|\\0{0,4}[46]c\s?)`
/** De gauche à droite : le début d'un commentaire, d'une adresse `url(` ou d'une chaîne ; sa fin se cherche ensuite. */
const STYLE_STARTS = new RegExp(String.raw`/\*|${URL_NAME}\(\s*|["']`, "gi")

const unescaped = (value: string): string =>
  value.replace(/\\(?:([0-9a-f]{1,6})\s?|\r?\n|([\s\S]))/gi, (_whole, code?: string, plain?: string) => {
    if (code === undefined) return plain ?? ""
    const point = Number.parseInt(code, 16)
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : "\uFFFD"
  })

/** La place du premier `end` à partir de `from`, hors de ceux qu'une barre inverse précède ; sinon la fin du style. */
function endOf(css: string, end: string, from: number): number {
  let at = from
  while (at < css.length && css[at] !== end) at += css[at] === "\\" ? 2 : 1
  return Math.min(at, css.length)
}

/** Les adresses d'un style : chaque `url(…)`, et une chaîne seule qui a la forme d'une adresse (`@import`, `image-set`). */
export function styleAddresses(css: string): string[] {
  const found: string[] = []
  STYLE_STARTS.lastIndex = 0
  for (let start = STYLE_STARTS.exec(css); start !== null; start = STYLE_STARTS.exec(css)) {
    const [opening] = start
    let from = STYLE_STARTS.lastIndex
    if (opening === "/*") {
      const close = css.indexOf("*/", from)
      if (close < 0) break
      STYLE_STARTS.lastIndex = close + 2
      continue
    }
    const inUrl = opening !== '"' && opening !== "'"
    const quote = inUrl ? css[from] : opening
    const quoted = quote === '"' || quote === "'"
    if (inUrl && quoted) from += 1
    const end = endOf(css, quoted ? quote : ")", from)
    const address = unescaped(css.slice(from, end))
    if (inUrl || /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(address)) found.push(address)
    STYLE_STARTS.lastIndex = end + 1
  }
  STYLE_STARTS.lastIndex = 0
  return found
}
