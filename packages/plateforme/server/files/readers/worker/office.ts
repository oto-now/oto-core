// La lecture d'un fichier Office (tableur, document Word), côté fil principal (`lecture-des-fichiers.md` § Bornes) : il
// n'en lit que les premiers octets (un ZIP, ou un conteneur OLE : fichier chiffré ou ancien format binaire) ; tout le reste
// court dans un worker (`run.ts`), que l'échéance termine. Sans lui, chaque format lancerait le worker à sa façon.
import { notZip } from "../archive"
import type { OfficeOutline } from "../opc"
import { ReaderStatusError, type ReaderDocument, type ReaderInput, type ReaderStatus } from "../types"
import type { OfficeFormat } from "./protocol"
import { ReaderWorker, WORKER_LIMITS } from "./run"

/** Le plan par le worker, puis chaque partie par le même worker ; `source` remplace son script dans un test. */
export async function readOffice(format: OfficeFormat, input: ReaderInput, source?: string): Promise<ReaderDocument | ReaderStatus> {
  const refused = notZip(input.bytes, format)
  if (refused) return refused.reader
  const worker = new ReaderWorker({ format, name: input.name, bytes: input.bytes, limits: WORKER_LIMITS }, input, source)
  try {
    const outline = (await worker.ask({ op: "outline" })) as OfficeOutline
    return { ...outline, text: async (part) => String(await worker.ask({ op: "text", part })), close: () => worker.end() }
  } catch (error) {
    worker.end()
    if (error instanceof ReaderStatusError) return error.reader
    throw error
  }
}
