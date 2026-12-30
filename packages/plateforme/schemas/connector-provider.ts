// Le prestataire technique d'un connecteur payé par la clé de l'hôte (`connecteurs-et-comptes.md` § Prestataire montré à
// l'adoption). Tous ses mots sont de l'hôte, qui signe le contrat : le paquet les montre, en tire l'empreinte et les garde.
type InBoth = { fr: string; en: string }

/**
 * Ce que l'hôte écrit : `title`, le titre de la question ; `description`, qui est le prestataire (son nom, son pays, son
 * rôle) ; `authorization`, ce que l'ouverture autorise, lu au-dessus du bouton.
 */
export type ConnectorProvider = { title: InBoth; description: InBoth; authorization: InBoth }

/** Le même texte tel qu'il se montre, avec son empreinte (`digest`, SHA-256), que la porte renvoie pour ouvrir. */
export type ShownProvider = ConnectorProvider & { digest: string }
