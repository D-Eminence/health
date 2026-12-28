import { PAPER_MARK } from './paperReading'

/*
 * One medicine's line, saying its amount and how often once. The reader gives a medicine twice over (hid-system
 * ocr-worker reading/prompt.ts, rules 4 and 6): "plain", a sentence in its own words that usually holds the amount and how
 * often ("Metformin 500 mg by mouth twice a day"), and the fields strength and frequency as the paper writes them ("500mg",
 * "bd"). Its contract (contract.ts) does not promise that the sentence holds them, nor that the two agree. Put side by side
 * they gave a line with both, and a person correcting the first amount saved the second one beside it.
 *
 * So a field is left out only when it is known to say what the line says, no less and no more. That takes every part of
 * both: whatever is not read here for certain counts as different. A field that is different, or not known to be the same,
 * is said apart and whole, just as it was read: "(also read: 500mg)". Never a piece of it, which could say another amount.
 */

type Kind = 'amount' | 'often' | 'length' | 'word'
/** A part of what is written: what it says (`key`, the same however it is written) and where it stands. */
interface Part { readonly kind: Kind; readonly key: string; readonly at: number; readonly end: number; readonly bare?: boolean }

const UNITS: ReadonlyArray<readonly [string, string]> = [
  ['mcg', 'mcgs?|ug|[µμ]g|microg|micrograms?|microgrammes?'], ['mg', 'mgs?|milligram(?:me)?s?'], ['g', 'g|gms?|gram(?:me)?s?'],
  ['ml', 'mls?|cc|millilit(?:re|er)s?'], ['iu', 'i\\.?u\\.?|u|(?:international )?units?'], ['mmol', 'mmols?'], ['meq', 'meqs?'], ['%', '%'],
  ['tablet', 'tab(?:let)?s?'], ['capsule', 'cap(?:sule)?s?'], ['drop', 'drops?|gtts?'], ['puff', 'puffs?'], ['spray', 'sprays?'],
  ['ampoule', 'amp(?:o?ule)?s?'], ['vial', 'vials?'], ['sachet', 'sachets?'], ['teaspoon', 'tsps?|teaspoons?'], ['tablespoon', 'tbsps?|tablespoons?'],
]
/** Weights are compared as milligrams, so "1 g" is "1000 mg". */
const MILLIGRAMS: Readonly<Record<string, number>> = { mcg: 0.001, mg: 1, g: 1_000 }
const FRACTIONS: Readonly<Record<string, number>> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '1/2': 0.5, '1/4': 0.25, '3/4': 0.75 }
const NUMBER_WORDS: Readonly<Record<string, number>> = {
  a: 1, an: 1, half: 0.5, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  once: 1, twice: 2, thrice: 3,
}

const WORDED = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve'
const UNIT = `(?:${UNITS.map(([, written]) => written).join('|')})(?![\\p{L}\\p{N}])`
/**
 * An amount's number. One that can be read two ways is not among these: "05" (a lost point?), "1,5" (one and five?), or a
 * sign or a letter beside the digits.
 */
const NUMBER = '(?:[1-9]\\d*)?[½¼¾]|(?:1/2|1/4|3/4)(?=\\s*tab)|[1-9]\\d{0,2}(?:,\\d{3})+(?:\\.\\d+)?|(?:0|[1-9]\\d*)?[.·∙]\\d+|0,\\d+|0|[1-9]\\d*'
  + `|(?:(?:${WORDED})\\s+and\\s+a\\s+half|half(?:\\s+an?)?|an?|${WORDED})(?=\\s+${UNIT})`
/** "500 mg", "5-10 mg", "5 mg to 10 mg", "10 mg/ml": a number, or two it lies between, with its unit where one is written. */
const one = (group: '(' | '(?:') => `${group}${NUMBER})(?:\\s*-?\\s*${group}${UNIT}))?(?:\\s*(?:-|–|to)\\s*${group}${NUMBER})(?:\\s*-?\\s*${group}${UNIT}))?)?`
  + `(?:\\s*(?:/|per)\\s*${group}kg|ml|hour|hr|h|min|day|dose)(?![\\p{L}\\p{N}]))?`
const ONE = new RegExp(one('('), 'giu')

const COUNT = `(\\d{1,2}|${WORDED})`
/** A part ends where a word or a sentence does: "5" is not a part of "5.5", "5,5", "5-10" or "5OO". */
const ENDS = '(?=$|[\\s();]|[.:,](?=[\\s)]|$)|,(?!\\d)|(?<=\\p{L}),)'
/** What is known to say an amount, how often or how long, and what it says. The longest that fits is taken. */
const KNOWN = ([
  // Several held together too: "80/480 mg", "125 mg per 5 ml".
  ['amount', `${one('(?:')}(?:\\s*(?:/|per)\\s*${one('(?:')})*`, found => amountKey(found[0])],
  ['length', `(?:(?:for|x)\\s*)?${COUNT}\\s*(day|week|month|year)s?`, found => `${numberOf(found[1]!)} ${found[2]!}`],
  ['length', `(?:for|x)\\s*${COUNT}/(7|52|12)`, found => `${numberOf(found[1]!)} ${{ 7: 'day', 52: 'week', 12: 'month' }[found[2]!]}`],
  ['often', `(once|twice|thrice|${COUNT}\\s*(?:x|times?))\\s*(?:a|per|each|every|in a|/)?\\s*(day|dai|week|month)(?:ly)?`,
    found => `${numberOf(found[2] ?? found[1]!)}/${found[3] === 'dai' ? 'day' : found[3]!}`],
  ['often', 'every\\s+other\\s+day|(?:on\\s+)?alternate\\s+days?|alt\\.?\\s+days?|eod', 'every 2 day'],
  ['often', `(?:every|each|q)\\s*${COUNT}(?:\\s*(?:-|–|to)\\s*${COUNT})?\\s*(h|hr|hour|day|week|month)(?:s|ly)?`, found => every(found[1]!, found[2], found[3]!)],
  // "2 daily" may be two of them a day: it is only ever the same as itself.
  ['often', `${COUNT}(?:\\s*(?:-|–|to)\\s*${COUNT})?\\s*-?\\s*(hour|hr|h|dai|week|month)ly`, found => every(found[1]!, found[2], found[3]!)],
  ['often', 'o\\.?d\\.?|daily|(?:every|each)\\s+day', '1/day'], ['often', 'b\\.?i?\\.?d\\.?', '2/day'], ['often', 't\\.?d\\.?s\\.?|t\\.?i\\.?d\\.?', '3/day'],
  ['often', 'q\\.?d\\.?s\\.?|q\\.?i\\.?d\\.?', '4/day'], ['often', 'weekly|every\\s+week', '1/week'], ['often', 'monthly|every\\s+month', '1/month'],
  ['often', 'nocte|nightly|at\\s+bedtime|(?:(?:at|every|each)\\s+)?night', 'night'],
  ['often', 'mane|(?:(?:in\\s+the|every|each)\\s+)?morning', 'morning'], ['often', '(?:(?:in\\s+the|every|each)\\s+)?evening', 'evening'],
  ['often', '(?:at\\s+)?(?:noon|midday)', 'midday'], ['often', 'p\\.?r\\.?n\\.?|(?:when|as|if|where)\\s+(?:needed|required|necessary)', 'as needed'],
  ['often', 'stat|at\\s+once|immediately|straight\\s+away|now', 'at once'],
  ['often', 'p\\.?c\\.?|after\\s+(?:food|meals?|eating)', 'after food'], ['often', 'a\\.?c\\.?|before\\s+(?:food|meals?|eating)', 'before food'],
] as ReadonlyArray<readonly [Kind, string, string | ((found: RegExpExecArray) => string)]>)
  .map(([kind, written, key]) => [kind, new RegExp(`(?:${written})${ENDS}`, 'iuy'), key] as const)

/** Words that say nothing of the amount or how often, wherever they stand: joining words, the route, the form, food, a stop. */
const HARMLESS = new Set(('a an the and of by in into under - – — mouth oral orally po iv im sc vein muscle skin intravenous intravenously'
  + ' intramuscular intramuscularly subcutaneous subcutaneously injection injected infusion rectally topically tablet tablets tab tabs capsule'
  + ` capsules cap caps cream ointment gel syrup suspension solution inhaler with food meal meals stop stopped ${PAPER_MARK}`).split(/ (?!on paper|paper)/))

function numberOf(written: string): number {
  const text = written.toLowerCase().trim()
  const word = NUMBER_WORDS[text.split(/\s/)[0]!]
  if (word !== undefined) return /half$/.test(text) && text !== 'half' ? word + 0.5 : word
  const fraction = FRACTIONS[text] ?? FRACTIONS[text.at(-1)!]
  if (fraction !== undefined) return FRACTIONS[text] ?? Number(text.slice(0, -1)) + fraction
  return Number(text.replace(/^0,/, '0.').replaceAll(',', '').replace(/[·∙]/, '.'))
}

/** "every 6 hour", "every 4-6 hour"; "2 daily" is left as it is. */
function every(low: string, high: string | undefined, unit: string): string {
  const count = [low, high].filter(number => number !== undefined).map(numberOf).join('-')
  return unit.toLowerCase() === 'dai' ? `${count} daily` : `every ${count} ${/^h/i.test(unit) ? 'hour' : unit.toLowerCase()}`
}

/** What an amount says: each number with its own unit or, where none is written, the next one's ("80/480 mg"). */
function amountKey(written: string): string {
  let unit = ''
  const named = (words: string) => UNITS.find(([, known]) => new RegExp(`^(?:${known})$`, 'iu').test(words))![0]
  const says = (number: string, own: string) => MILLIGRAMS[own] ? `${Number((numberOf(number) * MILLIGRAMS[own]!).toPrecision(12))} mg` : `${numberOf(number)} ${own}`
  return [...written.matchAll(ONE)].reverse().map(([, low, lowUnit, high, highUnit, under]) => {
    const last = high === undefined ? lowUnit : highUnit
    if (last) unit = named(last)
    return [high === undefined ? '' : `${says(low!, lowUnit ? named(lowUnit) : unit)} to `, says(high ?? low!, unit), under ? `/${under.toLowerCase()}` : ''].join('')
  }).reverse().join(' / ')
}

/** A word not known here keeps its capitals: "MU" is a million units and "mU" a thousandth of one. */
const wordKey = (word: string) => HARMLESS.has(word.toLowerCase()) || Object.hasOwn(NUMBER_WORDS, word.toLowerCase()) ? word.toLowerCase() : word

/** All a text says, part by part, in its order. A word, number or sign not known here is a part of its own, as written. */
function partsOf(text: string): Part[] {
  const parts: Part[] = []
  const add = (kind: Kind, key: string, at: number, written: string) =>
    parts.push({ kind, key: kind === 'word' ? wordKey(key) : key.toLowerCase(), at, end: at + written.length, ...(kind === 'amount' && !/[\p{L}%]/u.test(written) ? { bare: true } : {}) })
  for (let at = 0; at < text.length;) {
    if (text.startsWith(PAPER_MARK, at)) { add('word', PAPER_MARK, at, PAPER_MARK); at += PAPER_MARK.length; continue }
    const between = /[\s();:]|\.(?=[\s)]|$)|(?<=[^\s(]),/uy
    between.lastIndex = at
    if (between.test(text)) { at += 1; continue }
    let longest: { readonly kind: Kind; readonly key: string; readonly written: string } | null = null
    for (const [kind, written, key] of KNOWN) {
      written.lastIndex = at
      const found = written.exec(text)
      if (found && found[0].length > (longest?.written.length ?? 0)) longest = { kind, written: found[0], key: typeof key === 'string' ? key : key(found) }
    }
    const other = /(?:[^\s();,]|(?<!\p{L}),)+/uy
    other.lastIndex = at
    const word = longest?.written ?? other.exec(text)![0]
    add(longest?.kind ?? 'word', longest?.key ?? (word.replace(/[.:,]+$/, '') || word), at, word)
    at += word.length
  }
  return parts
}

/**
 * A medicine's sentence without the reader's own note of how often in other words, right after it ("bd (twice a day)" is
 * "bd"), so changing the one never leaves the other. An amount is never left out.
 */
export function withoutRepeats(line: string): string {
  return line.replace(/\s*\(([^()]*)\)/g, (bracket, inside: string, at: number) => {
    const note = partsOf(inside), before = partsOf(line.slice(0, at)).slice(-note.length)
    return note.length > 0 && note.every((part, index) => part.kind === 'often' && part.key === before[index]?.key) ? '' : bracket
  })
}

const same = (these: readonly string[], those: readonly string[]) => these.length === those.length && these.every((key, index) => key === those[index])

/** A medicine's line, and what was read of its amount and how often that the line is not known to say. */
interface Dose {
  readonly line: string
  /** `other`: the line has its own words for the same thing, so this may be another amount or time. */
  readonly also: ReadonlyArray<{ readonly own: 'amount' | 'often'; readonly text: string; readonly other: boolean }>
}

/**
 * The line of a medicine: `line` as it is, then its amount and how often as read, unless the line is known to say the
 * same. `name` is the medicine's own name, whose numbers ("Testamol 5") are no amount.
 */
export function doseOf(line: string, name: string, strength: string, frequency: string): Dose {
  const nameAt = name ? line.toLowerCase().indexOf(name.toLowerCase()) : -1
  const inName = (part: Part) => nameAt >= 0 && part.at >= nameAt && part.end <= nameAt + name.length
  const fields = ([{ own: 'amount', text: strength }, { own: 'often', text: frequency }] as const).filter(field => field.text)
    .map(field => ({ ...field, parts: partsOf(field.text) }))
  const read = fields.flatMap(field => field.parts)
  const has = (parts: readonly Part[], { kind, key }: Part) => parts.some(part => part.kind === kind && part.key === key)
  // An amount in the name ("5% Dextrose", "Testamol 5mg") may be the one read, or not.
  const all = partsOf(line).filter(part => !inName(part) || (part.kind === 'amount' && !part.bare)), says = all.filter(part => !inName(part) || has(read, part))
  const keys = (parts: readonly Part[], ...kinds: Kind[]) => parts.filter(part => kinds.includes(part.kind)).map(part => part.key)
  // Plain words at the start are the medicine's name. After the first number, sign or time, a word not known here may say more.
  const start = says.findIndex(part => part.kind !== 'word' || (!HARMLESS.has(part.key) && (Object.hasOwn(NUMBER_WORDS, part.key) || !/^[\p{L}'’/-]+$/u.test(part.key))))
  const unsure = says.some((part, index) => start >= 0 && index >= start && part.kind === 'word' && !HARMLESS.has(part.key) && !has(read, part))
    // On an eye medicine "OD" may be the right eye.
    || /(?<!\p{L})eyes?(?!\p{L})/iu.test(line)
  // With two amounts or more, which goes with which time matters: all of it must be said, in the same order.
  const several = keys(says, 'amount').length > 0 && Math.max(keys(says, 'amount').length, keys(read, 'amount').length) > 1
  const kindsRead = (['amount', 'often'] as const).filter(kind => read.some(part => part.kind === kind))
  const agrees = (kind: Kind) => several ? same(keys(says, ...kindsRead), keys(read, ...kindsRead)) : same(keys(says, kind).sort(), keys(read, kind).sort())
  const added: string[] = [], also: Array<Dose['also'][number]> = []
  for (const { own, text, parts } of fields) {
    const said = parts.length > 0 && parts.every(part => part.kind === 'amount' || part.kind === 'often' ? agrees(part.kind) : has(says, part))
    if (said && !unsure) continue
    if (!unsure && !all.some(part => part.kind === own || parts.some(({ kind }) => kind !== 'word' && kind === part.kind))) added.push(text)
    else also.push({ own, text, other: all.some(part => part.kind === own && !inName(part)) })
  }
  return { line: [line, ...added].filter(Boolean).join(' '), also }
}

/** A line with what else was read after it, in the one form it is shown and saved in. */
export function withAlso(line: string, also: Dose['also']): string {
  return line + (also.length ? ` (also read: ${also.map(({ text }) => text).join(', ')})` : '')
}
