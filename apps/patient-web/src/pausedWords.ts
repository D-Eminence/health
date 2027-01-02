import { useEffect, useState } from 'react'

/** Words for a status line about what is typed: they come once the typing has paused, so that not every key press is said. */
export function usePausedWords(words: string, pause = 700): string {
  const [said, setSaid] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setSaid(words), pause)
    return () => window.clearTimeout(timer)
  }, [words, pause])
  return said
}
