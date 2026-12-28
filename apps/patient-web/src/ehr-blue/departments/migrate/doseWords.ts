import { PAPER_MARK } from './paperReading'

/*
 * One medicine's line, saying each amount and how often once. The reader gives a medicine twice over (hid-system
 * ocr-worker reading/prompt.ts, rules 4 and 6): "plain", a sentence in its own words that usually holds the amount and how
 * often ("Metformin 500 mg by mouth twice a day"), and the fields strength and frequency as the paper writes them ("500mg",
 * "bd"). Its contract (contract.ts) does not promise that the sentence holds them, nor that the two agree. Put side by side
 * they gave a line with both, and a person correcting the first amount saved the second one beside it.
 *
 * So a field is added only where the line doesn't already say it, however it writes it. Nothing is left out unless it is
 * known to be there: words not known here, or not matched, are added. Where the line says another amount, or another how
 * often, the field is said apart, "(also read: 500mg)", so a disagreement is seen and never reads as part of the dose.
 * Amounts are compared only: what is shown is always as it was read, never converted.
 */

type Kind = 'amount' | 'often' | 'other'
/** A part of what is written: what it says (`key`, the same however it is written) and where it stands. */
interface Part { readonly kind: Kind; readonly key: string; readonly at: number; readonly end: number; readonly bare?: boolean }

const UNITS: ReadonlyArray<readonly [string, string]> = [
  ['mcg', 'mcgs?|ug|[µμ]g|micrograms?'], ['mg', 'mgs?|milligram(?:me)?s?'], ['g', 'g|gms?|gram(?:me)?s?'],
  ['ml', 'mls?|cc|millilit(?:re|er)s?'], ['iu', 'i\\.?u\\.?|u|(?:international )?units?'], ['mmol', 'mmols?'], ['%', '%'],
  ['tablet', 'tab(?:let)?s?'], ['capsule', 'cap(?:sule)?s?'], ['drop', 'drops?|gtts?'], ['puff', 'puffs?'], ['spray', 'sprays?'],
  ['ampoule', 'amp(?:o?ule)?s?'], ['vial', 'vials?'], ['sachet', 'sachets?'], ['teaspoon', 'tsps?|teaspoons?'], ['tablespoon', 'tbsps?|tablespoons?'],
]
/** Weights are compared as milligrams, so "1 g" is "1000 mg". */
const MILLIGRAMS: Readonly<Record<string, number>> = { mcg: 0.001, mg: 1, g: 1_000 }
const FRACTIONS: Readonly<Record<string, number>> = { '½': 0.5, '¼': 0.25, '¾': 0.75 }
const NUMBER_WORDS: Readonly<Record<string, number>> = { half: 0.5, one: 1, two: 2, three: 3, four: 4, five: 5, once: 1, twice: 2, thrice: 3 }

const END = '(?![\\p{L}\\p{N}])'
const UNIT = `(?:${UNITS.map(([, written]) => written).join('|')})${END}`
const NUMBER = `(?:\\d*[½¼¾]|\\d[\\d.,]*\\d|\\d|(?:half|one|two|three|four|five)(?=\\s+${UNIT}))`
/** "500 mg", "5-10 mg", "10 mg/ml": a number, or two it lies between, with its unit where one is written. */
const one = (group: '(' | '(?:') =>
  `${group}${NUMBER})(?:\\s*(?:-|–|to)\\s*${group}${NUMBER}))?(?:\\s*-?\\s*${group}${UNIT})(?:\\s*(?:/|per)\\s*${group}kg|ml|hour|hr|h|min|day|dose)${END})?)?`
const ONE = new RegExp(one('('), 'giu')
/** Or several held together: "80/480 mg", "125 mg per 5 ml", "1/2 tab". */
const AMOUNT = new RegExp(`(?<![\\p{L}\\p{N}.,])${one('(?:')}(?:\\s*(?:/|per)\\s*${one('(?:')})*`, 'giu')
/** After a number, what makes it a length of time or a count of times, not an amount. */
const TIME = new RegExp(`^\\s*-?\\s*(?:days?|weeks?|months?|years?|hours?|hrs?|hrly|hourly|hly|h|times|x)${END}`, 'iu')

const COUNT = '(once|twice|thrice|(?:\\d|one|two|three|four|five)\\s*(?:x|times?))'
/** How often, as words and as papers shorten it; the first that fits is taken. */
const OFTEN: ReadonlyArray<readonly [RegExp, string | ((found: RegExpExecArray) => string)]> = ([
  [`${COUNT}\\s*(?:a|per|each|every|in a|/)?\\s*(day|dai|week|month)(?:ly)?`, found => `${numberOf(found[1]!.replace(/\s*(?:x|times?)$/i, ''))}/${/^dai$/i.test(found[2]!) ? 'day' : found[2]!.toLowerCase()}`],
  ['every\\s+other\\s+day|alternate\\s+days?|alt\\.?\\s+days?|eod', 'every 2 day'],
  ['every\\s+(\\d+)\\s*(day|week|month)s?', found => `every ${found[1]} ${found[2]!.toLowerCase()}`],
  ['(?:every|each|q)\\s*(\\d+)\\s*(?:hours?|hrs?|hourly|hrly|h)', found => `${found[1]} hourly`],
  ['(?<![\\d.,/–-]\\s*)(\\d+)\\s*-?\\s*(?:hourly|hrly|hly)', found => `${found[1]} hourly`],
  ['o\\.?d|daily|(?:every|each)\\s+day', '1/day'], ['b\\.?i?\\.?d', '2/day'], ['t\\.?d\\.?s|t\\.?i?\\.?d', '3/day'], ['q\\.?d\\.?s|q\\.?i\\.?d', '4/day'],
  ['weekly|every\\s+week', '1/week'], ['monthly|every\\s+month', '1/month'],
  ['nocte|nightly|at\\s+(?:night|bedtime)|(?:every|each)\\s+night', 'night'], ['mane|in\\s+the\\s+morning|(?:every|each)\\s+morning', 'morning'],
  ['p\\.?r\\.?n|(?:when|as|if|where)\\s+(?:needed|required|necessary)', 'as needed'], ['stat|at\\s+once|immediately', 'at once'],
  ['p\\.?c|after\\s+(?:food|meals?|eating)', 'after food'], ['a\\.?c|before\\s+(?:food|meals?|eating)', 'before food'],
] as ReadonlyArray<readonly [string, string | ((found: RegExpExecArray) => string)]>)
  .map(([written, key]) => [new RegExp(`(?<!\\p{L})(?:${written})${END}`, 'giu'), key] as const)

/** Words that say nothing by themselves. */
const JOINING = new Set(['a', 'an', 'the', 'of', 'and', 'to', 'by', 'for', 'per'])

function numberOf(written: string): number {
  const word = NUMBER_WORDS[written.toLowerCase()]
  if (word !== undefined) return word
  const fraction = FRACTIONS[written.at(-1)!]
  if (fraction !== undefined) return Number(written.slice(0, -1)) + fraction
  return Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(written) ? written.replaceAll(',', '') : written.replace(',', '.'))
}

/**
 * The keys an amount can be found by, its own first; `bare` when it has no unit. Each number has its own unit or, where
 * none is written, the next one's ("80/480 mg").
 */
function amountKeys(written: string): { readonly keys: readonly string[]; readonly bare: boolean } {
  let unit = ''
  const each = [...written.matchAll(ONE)].reverse().map(([, low, high, own, under]) => {
    if (own) unit = UNITS.find(([, words]) => new RegExp(`^(?:${words})$`, 'iu').test(own))![0] + (under ? `/${under.toLowerCase()}` : '')
    const digits = [low, high].filter(number => number !== undefined), numbers = digits.map(numberOf)
    // Not a number that can be compared ("1.2.3"): only the same writing is the same.
    if (numbers.some(Number.isNaN)) return { own: own ? unit : '', number: `${digits.join('-')}|`, key: `${digits.join('-')}|${unit}` }
    const weight = MILLIGRAMS[unit]
    return { own: own ? unit : '', number: `${numbers.join('-')}|`,
      key: weight ? `${numbers.map(number => Number((number * weight).toPrecision(12))).join('-')}|mg` : `${numbers.join('-')}|${unit}` }
  }).reverse()
  const [first, second] = each, whole = each.map(part => part.key).join('/')
  // A number written without its unit is found by the number. "125 mg/5 ml" says 125 mg too, but "80/480 mg" and
  // "1/2 tablet" say neither of their numbers alone.
  const also = !first?.own ? [] : !second ? [first.number] : second.own && second.own !== first.own ? [first.key, first.number] : []
  return { keys: [whole, ...also], bare: !unit }
}

/** What a text says, part by part, in the order it says it; and every key it can be found by. */
function partsOf(text: string): { readonly parts: readonly Part[]; readonly says: ReadonlyMap<string, Part> } {
  const parts: Part[] = []
  const says = new Map<string, Part>()
  // What is taken is blanked, so nothing is read twice and every place stays the same.
  let rest = text
  const take = (kind: Kind, keys: readonly string[], at: number, length: number, bare = false) => {
    const part: Part = { kind, key: keys[0]!, at, end: at + length, ...(bare ? { bare } : {}) }
    parts.push(part)
    for (const key of keys) if (!says.has(key) || says.get(key)!.bare) says.set(key, part)
    rest = rest.slice(0, at) + '\0'.repeat(length) + rest.slice(at + length)
  }
  for (let at = rest.indexOf(PAPER_MARK); at >= 0; at = rest.indexOf(PAPER_MARK)) take('other', [PAPER_MARK], at, PAPER_MARK.length)
  for (const [written, key] of OFTEN) {
    for (const found of [...rest.matchAll(written)]) take('often', [typeof key === 'string' ? key : key(found)], found.index, found[0].length)
  }
  for (const found of [...rest.matchAll(AMOUNT)]) {
    const { keys, bare } = amountKeys(found[0])
    const time = bare ? TIME.exec(rest.slice(found.index + found[0].length)) : null
    if (time) take('other', [`${found[0]}${time[0]}`.replace(/\s/g, '').toLowerCase()], found.index, found[0].length + time[0].length)
    else take('amount', keys, found.index, found[0].length, bare)
  }
  // Every other word, and any number not known above, is a part of its own, so it is never passed over.
  for (const found of [...rest.matchAll(/[\p{L}\p{N}]+/gu)]) {
    const word = found[0].toLowerCase()
    if (!JOINING.has(word)) take('other', [word], found.index, word.length)
  }
  return { parts: parts.sort((one, other) => one.at - other.at), says }
}

/**
 * A medicine's sentence without the reader's own note of the same thing in other words ("bd (twice a day)" is "bd"), so
 * changing the one never leaves the other. A number alone, "(20)", may be how many to give out: it stays.
 */
export function withoutRepeats(line: string): string {
  return line.replace(/\s*\(([^()]*)\)/g, (bracket, inside: string, at: number) => {
    const { parts } = partsOf(inside), before = partsOf(line.slice(0, at)).says
    return parts.length > 0 && parts.every(part => part.kind !== 'other' && !part.bare && before.has(part.key)) ? '' : bracket
  })
}

/**
 * The line of a medicine: `line` as it is, then its amount and how often as read, each only where the line doesn't say it
 * already. `name` is the medicine's own name, whose numbers ("Testamol 5") are no amount.
 */
export function withDose(line: string, name: string, strength: string, frequency: string): string {
  const { parts, says } = partsOf(line)
  const nameAt = name ? line.toLowerCase().indexOf(name.toLowerCase()) : -1
  const inName = (part: Part) => part.bare === true && nameAt >= 0 && part.at < nameAt + name.length && part.end > nameAt
  const outside = partsOf(nameAt < 0 ? line : `${line.slice(0, nameAt)} ${line.slice(nameAt + name.length)}`).says
  const said = (part: Part) => part.bare ? outside.has(part.key) : says.has(part.key)
  // Two amounts or more in one unit ("5mg mane 10mg nocte"): the line must say them, and their times, in the same order.
  const amounts = [strength, frequency].flatMap(field => partsOf(field).parts).filter(part => part.kind === 'amount').map(part => part.key)
  const several = amounts.some(one => amounts.some(other => other !== one && other.split('|').at(-1) === one.split('|').at(-1)))
  const places = (all: readonly Part[]) => all.filter(part => part.kind !== 'other' && said(part)).map(part => says.get(part.key)?.at ?? 0)
  const added: string[] = [], also: string[] = []
  for (const [kind, field] of [['amount', strength], ['often', frequency]] as const) {
    const all = partsOf(field).parts
    const turned = several && places(all).some((at, index, before) => index > 0 && at < before[index - 1]!)
    const missing = turned ? all : all.filter(part => !said(part))
    // Marks alone ("+++") are words of their own: there unless the line has them.
    if (all.length === 0 ? !field || line.includes(field) : missing.length === 0) continue
    if (!parts.some(part => part.kind === kind && !inName(part))) added.push(field)
    else also.push(missing.length === all.length ? field : missing.map(part => field.slice(part.at, part.end)).join(' '))
  }
  return [line, ...added].filter(Boolean).join(' ') + (also.length ? ` (also read: ${also.join(', ')})` : '')
}
