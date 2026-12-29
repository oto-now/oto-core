// La déclaration d'un fichier encodé dans un corps JSON (`request.inlineFiles`) : la forme qu'écrit la fabrique de
// `connectors`, contrôlée par `inline-files-declaration.ts`. `definition.ts` la réexporte.

/** L'objet que devient un élément de la liste, sous les clés du tiers : des constantes et des marqueurs entiers. */
export type InlineItem = { readonly [key: string]: string | number | boolean }

/**
 * Argument → l'objet que devient chaque fichier qu'il nomme. `item` : ses valeurs sont des constantes, ou exactement
 * `"{name}"`, `"{type}"` ou `"{base64}"` (ce dernier une fois). `first` : l'objet placé avant ceux des fichiers, dans la
 * même liste, où `"{value}"` est le texte d'`argument`, requis, dont c'est la seule place. `types` : les types MIME que
 * le tiers prend, tous sans lui. `maxBytes`, toujours dit, borne le total des octets décodés des fichiers de l'argument.
 */
export type ConnectorInlineFiles = {
  readonly [argument: string]: {
    readonly item: InlineItem
    readonly first?: { readonly argument: string; readonly item: InlineItem }
    readonly types?: readonly string[]
    readonly maxBytes: number
  }
}
