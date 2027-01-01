// L'appel d'une fonction par le code de l'hôte (`host-runner.ts`), à la place de la requête du moteur (`engine.ts`) : la session du
// compte, ouverte, gardée et rouverte comme toute session (`session-login.ts`), les contrôles de la réponse et la marque du compte.
import { PlatformError } from "../errors"
import { resign, sign, type Signer } from "./auth"
import type { DescribedCall, PreparedFunction } from "./engine"
import { answerOfHost, type ConnectorRunner } from "./host-runner"
import { markedRefusal, settleMark } from "./settle-mark"

/** La session du compte ; `fresh` : après une session fermée, une neuve, ou `null` si la dernière vient d'être ouverte. */
async function hostSession(signer: Signer, fresh = false): Promise<string | null> {
  const signed = fresh ? await resign(signer) : await sign(signer)
  return signed && signed.headers.cookie
}

/** Court la fonction par le code de l'hôte et rend sa réponse, contrôlée par `expect`, comme l'unique page d'un appel. */
export async function ranByHost(
  { prepared, runner, call, signer }: { prepared: PreparedFunction; runner: ConnectorRunner; call: DescribedCall; signer: Signer },
  args: Record<string, unknown>,
  expect: (answer: unknown) => void,
): Promise<{ answers: unknown[]; next: null }> {
  const { connector, fn, api } = prepared
  const mark = signer.credential.mark
  const where = `connector ${connector.name}: account ${call.accountId}`
  const session = async () => {
    const opened = await hostSession(signer)
    if (opened === null) throw new PlatformError("internal", "Internal error.")
    return opened
  }
  let answer: unknown
  try {
    answer = await answerOfHost({ runner, label: connector.label, timeoutMs: api.timeoutMs }, fn, args, { session, reopened: () => hostSession(signer, true) })
    expect(answer)
  } catch (error) {
    throw await markedRefusal(mark, error, where)
  }
  if (mark && !call.settlesMark) await settleMark(mark, null, where)
  call.answered?.([answer])
  return { answers: [answer], next: null }
}
