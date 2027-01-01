import { startsWithKnownAllergy } from './knownAllergies'
import { saysNoAllergy } from './oldTextsThatSayNone'
import { answer, hasVisible, SAYS_NOTHING, saysSomething, withLines } from './profileParity'

/** A longer word with one slip in it, after its first letter: one letter left out, doubled or another, or two the wrong way round. */
const withSlip = (word: string) => [...word].slice(1).map((letter, index) => {
  const start = word.slice(0, index + 1), end = word.slice(index + 2)
  return `${start}(?:[\\p{L}\\p{N}]?|${letter}${letter})${end}${end && `|${start}${end.charAt(0)}${letter}${end.slice(1)}`}`
}).join('|')
/**
 * Words that say none or that all is well, or turn round what is said (Lane D's list), and the same as people type them: with
 * the key beside the right one, a letter too many or too few, a zero for an o, shortened, or as they are spoken ("nothin",
 * "neva", "widout"). One too many here only leads to "See list". "Nuts", "Nono", "Neem" and "Donut" are none of them.
 */
const NONE_OR_TURNED = [
  // "No" and "not". A short word before "known" can only be a "no".
  'n+[o0]+h?\\d*', '[bhjm][o0]', 'n[ipl9]', 'nah+', 'naa+h?', 'na[wy]', 'n+[oi0pl9]+t+', 'n?t', 'nto', 'no[ygr]', '[bjm][o0]t', 'h?ot (?:known|aller\\p{L}*)', 'ont', 'neither', '(?:[\\p{L}\\p{N}]{1,2}|n\\p{L}*|[bhjm][o0]ne) known',
  // "None", "nope", "nobody", "nil", "zero", "free".
  'n[oeu0pkl9]n+[erwsd34]{0,3}', 'n{1,2}[o0p]+e[sn]?', 'nne', 'n{1,2}one', '[hjm][o0]ne', 'onne', 'nane', 'n[o0][bhjm]e', 'n[o0]+p+[esrdw3]*', 'n[o0](?:one|body|where)', withSlip('nobody'),
  'n{1,2}[iuo]+[lk]+s?', '[bhjm]il', 'ni[op]', 'nada', 'z[ei]r[o0]s?', 'free',
  // "Nothing", "never", "hardly any", "at all".
  withSlip('nothing'), '[bhjm]othing', 'n[ou0]t{1,2}h?in[gk]?s?', 'nuf{1,2}ing?', 'nth(?:i?n?g|i?ng?)', withSlip('never'), '[bhjm]ever', 'ne[vb](?:er|ah?|r)', 'hardly', 'barely', 'rarely', 'seldom', 'at ?all',
  // NKDA and its like, N/A, and a letter that stands for no: "N", "X". Not N-acetylcysteine, or X-ray dye.
  'nk[dfmela]{0,3}s?', withSlip('nkda'), '[bhjm]kda', '[bhjmn][jkl]{1,2}a', 'n(?:a|ad|fa|ma)', '[bhjm]/a', 'n(?!-\\p{L}{3})', 'x(?![ -]?ray)', 'neg', withSlip('negative'), '[bhjm]egative', 'n[ea]g\\p{L}*tiv\\p{L}*', '\\p{L}*\\(?[-\u2212\u2013]\\)? ?ve',
  'absen\\p{L}*', 'den(?:y\\p{L}*|ied|ies|ials?)', 'unaware', '(?:un|in)(?:aller|applicable)\\p{L}*', 'false?',
  withSlip('without'), '[qes]?ithout', 'w(?:i?[td]?h?[ -]?out| ?/ ?o(?:ut)?)', 'except(?:ing|ion|ions)?', 'excluding', 'unless', 'apart', 'aside', 'but', 'can', withSlip('cannot'), 'ca?n{1,3}[o0]?t',
  'fine', 'fyn', 'ok(?:a?y|ey|eh)?', 'kk', 'good', 'well', 'healthy', 'normal', 'clear(?:ed)?', 'safe', 'al{0,2} ?right', 'god',
  // More ways to say that all is well. "Strong" only where a sentence ends, or of the body: "Strong perfume" is an allergy.
  'fit', 'sound health', 'perfect(?:ly)?', 'immune', 'hale', 'hearty', 'stable', 'excellent', 'kampe', 'gidigba', 'lafiya', 'alaafia', 'strong(?= body|[^\\p{L}\\p{N}]*$|[.!?])',
  'everything', 'anything', 'tolerat(?:e|es|ed|ing)', 'agree(?:s|d)?',
  // Thanks.
  'grace', 'thank(?:s|ful)?', 'jesus', 'allah', 'in ?sha?\\p{L}*al+ah', 'ma ?sha?\\p{L}*al+ah', 'alhamd\\p{L}*', 'lord', 'prais(?:e|es|ed|ing)', 'glory', 'h?al{1,2}elu[ijy]ah?', 'amen', 'bless(?:ed|ing|ings)?', 'jehovah', 'oluwa', 'olorun',
  'chukwu', 'chineke', 'nagode', 'imela', 'daalu', 'dieu',
  // That it isn't known. "Unknown" where more is said after it.
  'unsure', 'uncertain', 'untested', 'undiagnosed', 'unknown(?=[^\\p{L}\\p{N}]+[\\p{L}\\p{N}])',
  // A zero, or an o for one: "0 allergies", "O allergy only", "00 drug reactions".
  '[o0]+ (?:(?:known|drugs?|foods?|medicines?|medications?|other|such) ){0,2}(?:al{1,2}er?g\\p{L}*|reactions?|problems?)',
  // "None", "not", "except" and "I don't know" in Hausa, Yoruba, Igbo and French, only as they are spelled: "Kosai" and "PAS" are none of them.
  'babu', 'ba ni da', 'ba wani', 'ba komai', "a'a", 'ban sani', 'sai', 'ko si', 'rara', 'bee ko', 'ki ?i se', 'lai ?si', 'afi', 'ayafi', 'mba', 'enweghi', 'onweghi', 'o dighi', 'amaghi', 'ewezuga',
  'aucune?', 'pas (?:d|de|une)', 'rien', 'jamais', 'neant', 'sans', 'sauf', 'inconnue?', 'ne sais',
  // In one word: "noknown", "nonallergic", "notatall".
  'n[o0](?:n|ne|t)?(?:k[now]{2,}|al{1,2}[aeir]|any|drug|food|applicable|at?all)\\p{L}*',
  // Ending in n't, and without its apostrophe, or its t: "dont", "don t", "do nt", "dnt", "donot", "havnt", "didn".
  "\\p{L}*n't", '(?:do|du|doe?se?|did|d|ha?ve?|ha[sd]|is|are|was|were|would|could|should|must|need|might|ca|wo|ai)(?: ?n ?t|n|not)', 'd[oi0p9]{1,2}[nbmhj]{1,2}[trygf5]{1,2}', 'dotn?', 'odnt',
].join('|')
// No lookbehind: Safari before 16.4 can't read one, and this file is loaded with every page.
const SAYS_NONE_OR_TURNS = new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])(?:${NONE_OR_TURNED})(?![\\p{L}\\p{M}\\p{N}])`, 'u')
/**
 * Whether the start of a text about allergies, cut after a few letters, could read as no allergy: it holds one of those
 * words, and isn't only an answer that there is none. The words are looked for as written, and without the quote marks; an
 * accent on a letter makes no difference.
 */
export function mayReadAsNone(text: string): boolean {
  if (!saysSomething(text)) return false
  const plain = text.replace(/["`´‘’‚‛“”„ʹʻʼʽˈ′＇＂]/g, "'").normalize('NFKD').replace(/[\p{Cf}\p{M}]/gu, '').replace(/\s+/g, ' ').toLowerCase()
    .replace(/(^|[^\p{L}\p{N}])(\p{L}(?:\.\p{L})+)(?!\p{L})/gu, (_, before: string, letters: string) => before + letters.replaceAll('.', ''))
  return [plain, plain.replaceAll("'", ''), plain.replaceAll("'", ' ')].some(words => SAYS_NONE_OR_TURNS.test(words))
}

/** What an old account kept in a form of its own, as it is written (importedRecords.ts). */
const CODE = /[{}[\]]/
/** Whether an allergy, or the whole text, only says that there is none, or that it isn't known. Over two lines it may be two answers. */
const onlySaysNone = (text: string) => !withLines(text.trim()).includes('\n') && (SAYS_NOTHING.has(answer(text)) || saysNoAllergy(text))

/**
 * Allergies as the patient wrote them, one per item: each line where there are lines, as nothing is split inside one; otherwise
 * split on commas, semicolons and an "and". A repeat, or one with only commas and dashes in it, isn't counted.
 */
function allergyItems(text: string): string[] {
  const whole = withLines(text).trim(), seen = new Set<string>()
  return (whole.includes('\n') ? whole.split('\n') : whole.split(/[,;]+|\s+and\s+/i)).map(item => item.trim().replace(/\s*[.,;]+$/, '')).filter(item => {
    const key = item.toLowerCase()
    if (!/[\p{L}\p{N}\p{S}]/u.test(item) || seen.has(key)) return false
    seen.add(key); return true
  })
}

/**
 * What joins two allergies, or an allergy and what it does, where nothing is split: on a line of its own among others, and in
 * the first one where all of them are on one line. "/" isn't there: "Artemether/lumefantrine" is one medicine (Lane D's list).
 */
const SEVERAL_ON_A_LINE = /[,;\u060C&+/|]|\.\s+\p{L}|\s(?:and|or|plus|also|with|et|da|ati|\u00E0ti|na)\s/iu
const SEVERAL_IN_ONE = /[&+|]|\s(?:or|plus|also|et|da|ati|\u00E0ti|na)\s/iu

/**
 * What the front of the Health ID card says of the allergies: the first one, and how many more there are; or null, for "See
 * list", where that could read as no allergy to somebody who has one. The front has room for about ten letters. So the first
 * one stands there only where it starts with a name from the list of known ones (knownAllergies.ts), whatever else is written:
 * a word nobody thought of leads to "See list". It is null too where the first one may read as none all the same ("Eggs: can eat
 * them"), where one of them says that there is none, and where a line may hold more than one: a number too low would hide
 * one. A text that only says none is given as it is written.
 */
export function allergiesOnFront(text: string): { first: string; more: number } | null {
  if (!hasVisible(text)) return null
  if (onlySaysNone(text)) return { first: text.trim(), more: 0 }
  const items = allergyItems(text), first = items[0], whole = withLines(text).trim()
  if (first === undefined || (whole.includes('\n') ? SEVERAL_ON_A_LINE.test(whole) : SEVERAL_IN_ONE.test(first))) return null
  if (CODE.test(text) || /[:\uFF1A]$/.test(first) || !startsWithKnownAllergy(first) || mayReadAsNone(first) || items.some(onlySaysNone)) return null
  return { first: first.charAt(0).toUpperCase() + first.slice(1), more: items.length - 1 }
}
