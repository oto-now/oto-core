// Un numéro de téléphone écrit de plusieurs façons, ramené à une seule : le même destinataire sous les plafonds d'envoi
// (`send-limits.ts`). Seule une écriture internationale se ramène : rien n'y est deviné. Sans ce module, écrire un numéro
// autrement ouvrirait un plafond neuf.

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
