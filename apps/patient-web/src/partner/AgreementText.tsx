import { Fragment, type ReactNode } from 'react'

/**
 * The agreement's `bodyMarkdown` (contract section 9, function 9) drawn as elements, never as HTML: paragraphs, `#`
 * headings, `-`, `*` and numbered lists (each item keeps its own number), and `**bold**`. Anything else is shown as the text it is: a clause number
 * ("3.1."), a bracketed placeholder ("[Automatically populated]"), quotes and dashes. A line break inside a paragraph
 * stays a line break, so the version lines at the top of v1.0 ("Version: ...", "Effective Date: ...") stay one to a
 * line. The headings keep their order under the page's own title (an h2): the text's highest level is an h3, the next
 * an h4 and so on, so no level is skipped. No markdown library and no innerHTML: the text cannot add a link, a script
 * or a style.
 */

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: { number: number | null; text: string }[] }

export function agreementBlocks(markdown: string): Block[] {
  const blocks: Block[] = []
  let paragraph: string[] = []
  let list: { ordered: boolean; items: { number: number | null; text: string }[] } | null = null
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', lines: paragraph })
    paragraph = []
  }
  const endList = () => {
    if (list) blocks.push({ kind: 'list', ...list })
    list = null
  }
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim()
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(line)
    if (!line) { endParagraph(); endList(); continue }
    if (heading) {
      endParagraph(); endList()
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]!.replace(/#+$/, '').trim() })
    } else if (bullet || numbered) {
      endParagraph()
      const ordered = Boolean(numbered)
      const current = list as { ordered: boolean } | null
      if (current && current.ordered !== ordered) endList()
      list ??= { ordered, items: [] }
      list.items.push(numbered ? { number: Number(numbered[1]), text: numbered[2]! } : { number: null, text: bullet![1]! })
    } else if (list && /^\s{2,}/.test(raw)) {
      const items = (list as { items: { text: string }[] }).items
      items[items.length - 1]!.text += ` ${line}`
    } else {
      endList()
      paragraph.push(line)
    }
  }
  endParagraph(); endList()
  return blocks
}

/** Text with its line breaks kept as line breaks. */
function broken(text: string): ReactNode[] {
  return text.split('\n').map((line, at) => <Fragment key={at}>{at > 0 && <br />}{line}</Fragment>)
}

/** `**bold**`, which may run over a line break inside a paragraph, the rest as plain text. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part, index) =>
    /^\*\*[^*]+\*\*$/.test(part) ? <strong key={index}>{broken(part.slice(2, -2))}</strong>
      : <Fragment key={index}>{broken(part)}</Fragment>)
}

const HEADING_TAGS = ['h3', 'h4', 'h5', 'h6'] as const

export function AgreementText({ markdown }: { markdown: string }) {
  const blocks = agreementBlocks(markdown)
  // The levels the text uses, highest first: "#" and "###" become h3 and h4, never h2 and h4.
  const levels = [...new Set(blocks.flatMap(block => block.kind === 'heading' ? [block.level] : []))].sort((a, b) => a - b)
  return <div className="flex flex-col gap-3 text-sm leading-relaxed text-ink">
    {blocks.map((block, index) => {
      if (block.kind === 'heading') {
        const Tag = HEADING_TAGS[Math.min(levels.indexOf(block.level), HEADING_TAGS.length - 1)]!
        return <Tag key={index} className="m-0 mt-2 text-title-3 text-ink">{inline(block.text)}</Tag>
      }
      if (block.kind === 'list') {
        const Tag = block.ordered ? 'ol' : 'ul'
        return <Tag key={index} className={block.ordered ? 'm-0 list-decimal pl-6' : 'm-0 list-disc pl-6'}>
          {/* A numbered item keeps the number the text gives it, not the browser's count. */}
          {block.items.map((item, at) => <li key={at} value={item.number ?? undefined}>{inline(item.text)}</li>)}
        </Tag>
      }
      return <p key={index} className="m-0">{inline(block.lines.join('\n'))}</p>
    })}
  </div>
}
