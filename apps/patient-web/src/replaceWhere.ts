/**
 * `text.replace(pattern, …)` for a match that counts only after certain characters, written so that older Safari can
 * read it: `by` looks at what stands before the match (`match.input`, `match.index`) and answers null where it doesn't
 * count. Such a match uses nothing up: the next one is looked for from the character after its start, not after its
 * end. `pattern` is global.
 */
export function replaceWhere(text: string, pattern: RegExp, by: (match: RegExpExecArray) => string | null): string {
  let read = '', done = 0
  pattern.lastIndex = 0
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const put = by(match)
    if (put === null || !match[0]) pattern.lastIndex = match.index + 1
    if (put === null) continue
    read += text.slice(done, match.index) + put
    done = match.index + match[0].length
  }
  return read + text.slice(done)
}
