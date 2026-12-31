import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { ANSWER_GONE, ANSWER_UNCHECKED, sourceGone, usesSource } from './chatErrors'

interface Reply { readonly status: 'ready' | 'preparing'; readonly answer: string; readonly sources: readonly object[] }

/** One question on a record chat page, with its answer or what became of it. */
export interface ChatExchange<R extends Reply> {
  id: number
  question: string
  reply?: R
  error?: string
  askAgain?: boolean
  /** Its answer is off the page while the service is asked whether it still stands. */
  checking?: R
}

/**
 * Takes the answers that a gone record is behind off a record chat page, for both chats. The one that names it goes at once, and so do those
 * after it: an answer can use what an earlier one said and name no source of its own. The saved conversation is then read again. hid-system ties
 * every answer to all that it used, so it gives back only those that still stand, also of the ones before. Where it can't be read, those after
 * stay away.
 */
export function useGoneSource<R extends Reply, E extends ChatExchange<R>>(exchanges: readonly E[], setExchanges: Dispatch<SetStateAction<E[]>>,
  api: { chatHistory(signal?: AbortSignal): Promise<{ readonly exchanges: ReadonlyArray<{ readonly reply: R }> }> }) {
  const shown = useRef(exchanges)
  shown.current = exchanges
  const read = useRef<AbortController | null>(null)
  useEffect(() => () => { read.current?.abort() }, [])

  /** For a source that could not be opened: the answers that named it, or none where it is not gone. */
  return useCallback((reason: unknown, kind: string, id: string): readonly E[] => {
    if (!sourceGone(reason)) return []
    const answered = shown.current.filter(({ reply, checking }) => reply?.status === 'ready' || checking)
    const named = answered.filter(({ reply }) => reply && usesSource(reply.sources, kind, id))
    if (named.length === 0) return named
    const without = (exchange: E, rest: Partial<ChatExchange<R>>) => ({ id: exchange.id, question: exchange.question, ...rest }) as E
    const among = (list: readonly E[], exchange: E) => list.some(one => one.id === exchange.id)
    const after = answered.filter(one => !among(named, one) && one.id > named[0]!.id)
    setExchanges(current => current.map(exchange => among(named, exchange) ? without(exchange, { error: ANSWER_GONE, askAgain: true })
      : exchange.reply && among(after, exchange) ? without(exchange, { checking: exchange.reply }) : exchange))

    // A newer read answers for an older one too.
    read.current?.abort()
    const { signal } = read.current = new AbortController()
    api.chatHistory(signal).then(saved => {
      if (signal.aborted) return
      setExchanges(current => {
        const left = saved.exchanges.map(({ reply }) => reply)
        return current.map(exchange => {
          const answer = exchange.reply ?? exchange.checking
          if (!answer || !among(answered, exchange)) return exchange
          // By its answer: the saved question may leave out who the patient is.
          const at = left.findIndex(reply => reply.answer === answer.answer)
          return at < 0 ? without(exchange, { error: ANSWER_GONE, askAgain: true }) : without(exchange, { reply: left.splice(at, 1)[0]! })
        })
      })
    }, () => {
      if (signal.aborted) return
      setExchanges(current => current.map(exchange => exchange.checking ? without(exchange, { error: ANSWER_UNCHECKED, askAgain: true }) : exchange))
    })
    return named
  }, [api, setExchanges])
}
