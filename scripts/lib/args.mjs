/** Les arguments des scripts d'outillage, lus par `parseArgs` de `node:util` avec des messages en français. */
import { parseArgs } from 'node:util'

/**
 * Les options de `argv` (`parseArgs` strict, sans argument positionnel) ; ses erreurs, en anglais,
 * deviennent un message qui nomme l'option ou l'argument en cause, suivi de l'usage (comme
 * `usageErrorOf` de la CLI du paquet).
 */
export function readOptions(argv, options, usage) {
  try {
    return parseArgs({ args: argv, options, strict: true }).values
  } catch (error) {
    const quoted = error.message.match(/'([^']*)'/)?.[1] ?? ''
    const option = quoted.split(' ')[0]
    if (error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') throw new Error(`Option inconnue : ${option}. ${usage}`)
    if (error.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') throw new Error(`Argument inattendu : ${quoted}. ${usage}`)
    if (error.code !== 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') throw error
    const problem = options[option.slice(2)]?.type === 'boolean' ? `L'option ${option} ne prend pas de valeur` : `Valeur manquante pour ${option}`
    throw new Error(`${problem}. ${usage}`)
  }
}
