/**
 * L'adresse qu'un export donne à chaque page. Une adresse est faite des noms de ses dossiers : celui d'un dossier que le
 * destinataire n'a pas à connaître n'y est pas. La page garde alors le bout d'adresse qui suit ce dossier, et ses
 * descendantes le reprennent, comme `org import` les rangera.
 */

/** @typedef {{ id: string, parent_id: string | null, path: string }} Placed */

const lastOf = (/** @type {string} */ path) => path.slice(path.lastIndexOf('/') + 1)

/**
 * Les adresses changées : page → adresse dans l'export. `known` : les pages dont le nom peut se dire.
 * @param {Placed[]} pages  toutes les pages de l'organisation
 * @param {Set<string>} known
 * @returns {Record<string, string>}
 */
export function exportedAddresses(pages, known) {
  const byId = new Map(pages.map((page) => [page.id, page]))
  /** La page la plus haute de la chaîne au-dessus de laquelle un dossier se tait ; `null` si l'adresse entière se dit. @type {Map<string, string | null>} */
  const tops = new Map()
  const topOf = (/** @type {Placed} */ page) => {
    const chain = []
    let at = /** @type {Placed | undefined} */ (page)
    let top = /** @type {string | null | undefined} */ (undefined)
    while (at && top === undefined) {
      chain.push(at.id)
      if (tops.has(at.id)) top = tops.get(at.id)
      else if (at.parent_id === null) top = null
      else if (!known.has(at.parent_id)) top = at.id
      else at = byId.get(at.parent_id)
    }
    for (const id of chain) tops.set(id, top ?? null)
    return top ?? null
  }
  const shown = pages.filter((page) => known.has(page.id))
  const taken = new Set(shown.filter((page) => topOf(page) === null).map((page) => page.path))
  /** @type {Map<string, string>} */
  const names = new Map()
  for (const page of shown.filter((one) => topOf(one) === one.id).sort((a, b) => (a.path < b.path ? -1 : 1))) {
    let name = lastOf(page.path)
    for (let n = 2; taken.has(name); n += 1) name = `${lastOf(page.path)}_${n}`
    taken.add(name)
    names.set(page.id, name)
  }
  /** @type {Record<string, string>} */
  const changed = {}
  for (const page of shown) {
    const top = topOf(page)
    if (top !== null) changed[page.id] = `${names.get(top)}${page.path.slice(/** @type {Placed} */ (byId.get(top)).path.length)}`
  }
  return changed
}
