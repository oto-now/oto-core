// Un numéro de téléphone écrit de plusieurs façons, ramené à une seule : le même destinataire sous les plafonds d'envoi
// (`send-limits.ts`), et le même que celui que rend une lecture d'avant l'accord (`confirm-read.ts`, `sameNumberAs`). Seule
// une écriture internationale se ramène : rien n'y est deviné. Sans ce module, écrire un numéro autrement ouvrirait un
// plafond neuf, et un message partirait vers un autre numéro que celui de la conversation.

/** Ce qui s'écrit entre les chiffres sans les changer : blancs, marques invisibles d'un copier-coller, tirets, points, parenthèses. */
const BETWEEN = /[\s\p{Cf}\p{Pd}.()]/gu
/** Un indicatif de pays ne commence jamais par 0 ; quinze chiffres au plus (E.164). */
const INTERNATIONAL = /^(?:\+|00)([1-9]\d{7,14})$/

/**
 * Les chiffres d'un numéro écrit avec son indicatif (« +33 6 12… », « 0033-6-12… »), sans le préfixe ; `null` : autre chose,
 * un numéro national compris, dont on ne devine pas le pays. « (0) » après l'indicatif : `null` aussi, ce zéro se compose
 * dans certains pays et pas dans d'autres.
 */
export function internationalNumber(text: string): string | null {
  return text.includes("(0)") ? null : (INTERNATIONAL.exec(text.replace(BETWEEN, ""))?.[1] ?? null)
}

/** Un identifiant interne du service (`…@lid`), dont les chiffres ne sont pas un numéro. */
const INTERNAL_ID = /@lid\s*$/i

/**
 * Les chiffres d'un numéro cité seul ou en tête d'un identifiant (« 33612345678:12@chat.example.net ») : ceux d'avant `:` et
 * `@`. `null` : aucun numéro à y lire, un identifiant interne, un texte à lettres ou sans chiffres.
 */
function leadingNumber(text: string): string | null {
  const [head] = text.split(/[:@]/, 1)
  if (INTERNAL_ID.test(text) || /\p{L}/u.test(head)) return null
  return internationalNumber(head) ?? (head.replace(/\D/g, "") || null)
}

/**
 * Le numéro que l'appel nomme (`asked`) et celui que rend le service (`found`) : le même, ou non ; `null` quand l'un des deux
 * n'en est pas un, il n'y a alors rien à comparer.
 */
export function sameNumber(asked: string, found: string): boolean | null {
  const [one, other] = [leadingNumber(asked), leadingNumber(found)]
  return one === null || other === null ? null : one === other
}
