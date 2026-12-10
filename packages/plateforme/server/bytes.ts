// Les octets qu'on passe à un `Blob` ou à `fetch` (`BlobPart`, `BodyInit`). Depuis TypeScript 5.9, ces types n'admettent
// qu'un `Uint8Array` posé sur un `ArrayBuffer`, alors que `Uint8Array` seul admet aussi un `SharedArrayBuffer` : sans ce
// passage, `tsc` d'un hôte en 5.9 refuse les sources du paquet, qu'il vérifie avec les siennes (`moteur-hors-next.md`).

function onArrayBuffer(bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
}

/** `bytes` tels quels s'ils reposent sur un `ArrayBuffer`, le cas de tous les octets du paquet ; sinon leur copie. */
export function sendableBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return onArrayBuffer(bytes) ? bytes : new Uint8Array(bytes)
}
