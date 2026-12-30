import { BLOOD_GROUPS } from '../../../../ehr-blue/departments/outreach/screening'

/*
 * outreach-api's rule for "Outcome or advice" once a campaign has ended (contract 48.9), written again from the contract and
 * apart from the page's own (screening.ts), for the stand-in and the comparison in the tests.
 */
const HAS_GROUP = /\bblood\s*(?:group|type)|\bgroup\s*:?\s*(?:ab|a|b|o)\s*(?:[+\u2212-]|positive|negative)/i
const GENOTYPE = /^Genotype: (?:AA|AS|AC|SS|SC|CC|Not known)\.(?: |$)/

function split(text: string) {
  const genotype = GENOTYPE.exec(text)?.[0] ?? ''
  const rest = text.slice(genotype.length)
  const group = BLOOD_GROUPS.find(one => rest === `Blood group: ${one}.` || rest.startsWith(`Blood group: ${one}. `))
  return { genotype: genotype.trim(), group, words: group ? rest.slice(`Blood group: ${group}. `.length) : rest }
}
const kept = (saved: string, sent: string) => !saved || saved === sent || ['', '.', ',', ';'].some(sign => sent.startsWith(`${saved}${sign} `) && sent.length > saved.length + sign.length + 1)

/** Whether `sent` is the saved text, or it with something added; both without spaces at the ends, and several made one. */
export function outcomeAccepted(saved: string, sent: string): boolean {
  if (kept(saved, sent)) return true
  const [was, now] = [split(saved), split(sent)]
  if (was.genotype !== now.genotype || !now.group || now.group === was.group || (was.group && was.group !== 'Not known')) return false
  return !HAS_GROUP.test(was.words) && !HAS_GROUP.test(now.words) && kept(was.words, now.words)
}
