// Types de `secret-shapes.mjs`, que le serveur du paquet importe (`server/private-connectors/literals.ts`) : même raison
// que `storage.d.mts`, un hôte compile le paquet sans `allowJs`.
export declare const KEY_PREFIX: RegExp
export declare const JWT: RegExp
export declare function countSecretShapes(text: string): number
