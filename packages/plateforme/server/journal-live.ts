// L'écriture des lignes d'une requête à mesure que ses appels finissent. La réponse part en flux avant la fin des outils, et
// l'hôte lance sa tâche différée dès que le client s'en va : tôt, ou jamais. Les lignes ne l'attendent donc pas ; la tâche ne
// sert qu'à garder le processus en vie jusqu'à la dernière. Sans ce module, un client parti avant la fin d'un appel
// l'effacerait du journal.

/** Une tâche après la réponse (`after` de Next, ou la fin du corps). */
type Defer = (task: () => Promise<void>) => void

/** Où une porte MCP pose les lignes de ses appels : un tableau, ou le journal d'une requête, qui les écrit aussitôt. */
export type JournalSink<Line> = { push(...lines: Line[]): unknown }

export type LiveJournal<Line> = JournalSink<Line> & {
  /** Suit un appel d'outil jusqu'à sa fin. */
  follow<T>(call: Promise<T>): Promise<T>
  /** Tenue quand tous les appels suivis ont fini et que toutes les lignes sont écrites. */
  settled(): Promise<void>
}

/** Le journal d'une requête : chaque ligne posée part aussitôt par `write`, qui ne lève jamais, sans retenir la réponse. */
export function liveJournal<Line>(write: (lines: Line[]) => Promise<void>): LiveJournal<Line> {
  const running = new Set<Promise<unknown>>()
  const keep = (work: Promise<unknown>) => {
    // L'échec d'un appel est servi par sa porte ; ici ne compte que sa fin.
    const ended: Promise<unknown> = work.catch(() => undefined).finally(() => running.delete(ended))
    running.add(ended)
  }
  return {
    push(...lines) {
      if (lines.length > 0) keep(write(lines))
    },
    follow(call) {
      keep(call)
      return call
    },
    async settled() {
      // Le transport lance les appels juste après avoir rendu la réponse : un tour de boucle les laisse s'inscrire.
      await new Promise((resolve) => setTimeout(resolve, 0))
      while (running.size > 0) await Promise.all(running)
    },
  }
}

/** Lance `task` aussitôt, sans dépendre de l'hôte ; `defer` ne fait que la laisser finir après la réponse. */
export function launched(task: () => Promise<void>, defer?: Defer): Promise<void> {
  const running = task()
  defer?.(() => running)
  return running
}
