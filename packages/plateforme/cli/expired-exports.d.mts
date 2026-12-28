// Types de `expired-exports.mjs`, que le serveur du paquet importe (`server/transfer/files.ts`) : même raison que
// `storage.d.mts`, un hôte compile le paquet sans `allowJs`.
export declare function exportsPrefix(orgId: string): string
export declare function removeExpiredExports(
  store: { list(prefix: string): Promise<string[]>; remove(key: string): Promise<void> },
  orgId: string,
  now: number,
): Promise<{ removed: number; refused: string[] }>
