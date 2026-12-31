/** Ce que les champs d'un effacement peuvent porter (`erasures-kinds.mjs`), et son instant en SQL. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const uuid = (value) => typeof value === 'string' && UUID.test(value)
export const version = (value) => Number.isInteger(value) && value >= 1
export const connector = (value) => typeof value === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(value)
export const oneOf = (...words) => (value) => words.includes(value)
export const date = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value))

/** L'instant d'un effacement, à la microseconde : passé en date, le pilote la perdrait. */
export const instant = (tx, at) => tx`${at}::text::timestamptz`
