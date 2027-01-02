/**
 * Une base en retard sur le paquet, dite telle que l'hôte la répare : la commande d'une tâche planifiée échouerait sinon sur
 * une erreur SQL qui ne dit pas quoi faire. Partagé par `journal purge`, `transit purge`, `erasures send` et `erasures replay`.
 */

/** `undefined_function`, `undefined_table`, `invalid_schema_name` : la base n'a pas les migrations de ce paquet. */
const NOT_MIGRATED = new Set(['42883', '42P01', '3F000'])

/** L'échec tel que l'hôte le lit. @param {any} error @returns {string} */
export const failureOf = (error) =>
  NOT_MIGRATED.has(error?.code)
    ? "la base n'a pas toutes les migrations de ce paquet : appliquez-les (« oto-platform migrations apply » ou « supabase db push »), puis relancez"
    : String(error?.message ?? error)

/** Vrai quand la base n'a pas les migrations de ce paquet. @param {any} error */
export const isNotMigrated = (error) => NOT_MIGRATED.has(error?.code)
