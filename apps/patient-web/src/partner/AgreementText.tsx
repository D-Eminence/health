import type { ReactNode } from 'react'

/**
 * The agreement's `bodyMarkdown` (contract section 9, function 9) drawn as elements, never as HTML: paragraphs, `#`
 * headings (under the page's own heading, so one level down), `-`, `*` and numbered lists, and `**bold**`. Anything
 * else is shown as the text it is. No markdown library and no innerHTML: the text cannot add a link, a script or a style.
 */

type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }

export function agreementBlocks(markdown: string): Block[] {
  const blocks: Block[] = []
  let paragraph: string[] = []
  let list: { ordered: boolean; items: string[] } | null = null
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') })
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
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line)
    if (!line) { endParagraph(); endList(); continue }
    if (heading) {
      endParagraph(); endList()
      blocks.push({ kind: 'heading', level: Math.min(heading[1]!.length, 3) as 1 | 2 | 3, text: heading[2]!.replace(/#+$/, '').trim() })
    } else if (bullet || numbered) {
      endParagraph()
      const ordered = Boolean(numbered)
      const current = list as { ordered: boolean; items: string[] } | null
      if (current && current.ordered !== ordered) endList()
      list ??= { ordered, items: [] }
      list.items.push((bullet ?? numbered)![1]!)
    } else if (list && /^\s{2,}/.test(raw)) {
      const items = (list as { items: string[] }).items
      items[items.length - 1] += ` ${line}`
    } else {
      endList()
      paragraph.push(line)
    }
  }
  endParagraph(); endList()
  return blocks
}

/** `**bold**` within a line, the rest as plain text. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part, index) =>
    /^\*\*[^*]+\*\*$/.test(part) ? <strong key={index}>{part.slice(2, -2)}</strong> : part)
}

export function AgreementText({ markdown }: { markdown: string }) {
  return <div className="flex flex-col gap-3 text-sm leading-relaxed text-ink">
    {agreementBlocks(markdown).map((block, index) => {
      if (block.kind === 'heading') {
        const Tag = block.level === 1 ? 'h2' : block.level === 2 ? 'h3' : 'h4'
        return <Tag key={index} className="m-0 mt-2 text-title-3 text-ink">{inline(block.text)}</Tag>
      }
      if (block.kind === 'list') {
        const Tag = block.ordered ? 'ol' : 'ul'
        return <Tag key={index} className={block.ordered ? 'm-0 list-decimal pl-6' : 'm-0 list-disc pl-6'}>
          {block.items.map((item, at) => <li key={at}>{inline(item)}</li>)}
        </Tag>
      }
      return <p key={index} className="m-0">{inline(block.text)}</p>
    })}
  </div>
}
