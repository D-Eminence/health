import { formatPhone } from '@hid/ui/display'
import { PHONE_COUNTRIES } from './routes/enrollment/phoneCountries'
import { PlainError } from '@hid/http'
import { saysNoAllergy } from './oldTextsThatSayNone'

/**
 * hid-1.0 patient parity B3 (owner decisions of 2026-10-28, and the lead's for the wave): what the profile's coverage,
 * photo, contact details and health information read and send, as hid-system 0094 serves them on
 * staging-novu-ci-20261005. A backend before 0094 answers each route 404, which the portal takes as "not offered"
 * and shows nothing for.
 */

/** The blood groups the patient can choose, as hid-1.0 offered them (src/lib/utils.ts BLOOD_GROUPS). */
export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const
export type BloodGroup = typeof BLOOD_GROUPS[number]
/** hid-1.0's genotypes (src/lib/utils.ts GENOTYPES), and CC. */
export const GENOTYPES = ['AA', 'AS', 'AC', 'SS', 'SC', 'CC'] as const
export type Genotype = typeof GENOTYPES[number]

/** The most characters Identity keeps for the hospital and the HMO's name (as for the sign-up's hospital). */
export const COVERAGE_TEXT_LIMIT = 120
/** The most characters EHR keeps for each health text. */
export const HEALTH_TEXT_LIMIT = 1000

/**
 * The most bytes a JSON body the profile sends may take. Production's load balancer runs AWS WAF's common rule set,
 * whose SizeRestrictions_BODY rule refuses any request body over 8 KB (8,192 bytes) with a 403 before it reaches the
 * gateway, and the rule stays (the lead's decision). The photo and the health information are the bodies that can
 * grow past it: each is measured against this, with room to spare, and is not sent when it is over.
 */
export const EDGE_BODY_MAX_BYTES = 8000
/** The bytes `body` takes as the client sends it: JSON.stringify, as UTF-8. */
export const jsonBodyBytes = (body: unknown): number => new TextEncoder().encode(JSON.stringify(body)).byteLength

/** GET and PUT identity/me/profile-details. */
export interface ProfileDetails {
  hospitalCurrentlyUsing: string | null
  hmoName: string | null
  /**
   * Proposed (BACKEND-NEEDS.md §4, Patient ID review): the NHIA (National Health Insurance Authority) number and the
   * home address. Each is undefined where Identity doesn't serve it yet (the key is absent from the answer), and then
   * neither shown nor sent; null where it is served and empty.
   */
  nhiaNumber?: string | null
  residentialAddress?: string | null
  rowVersion: number
}

/** The NHIA number as people write it: letters, digits, spaces, "/" and "-", up to 30 characters. */
export const NHIA_NUMBER_LIMIT = 30
export const NHIA_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 /-]{3,29}$/
export const ADDRESS_LIMIT = 300

/** The six things the patient says about their health, each null when not stated. */
export interface HealthFields {
  bloodGroup: BloodGroup | null
  genotype: Genotype | null
  allergies: string | null
  currentMedications: string | null
  chronicConditions: string | null
  medicalNotes: string | null
}
export const HEALTH_FIELDS = ['bloodGroup', 'genotype', 'allergies', 'currentMedications', 'chronicConditions', 'medicalNotes'] as const
export const HEALTH_TEXT_FIELDS = ['allergies', 'currentMedications', 'chronicConditions', 'medicalNotes'] as const
export type HealthTextField = typeof HEALTH_TEXT_FIELDS[number]

/**
 * Proposed (BACKEND-NEEDS.md §3, Patient ID review): the patient's medical history, each free text like the four above.
 * Served once the health-profile answer carries every one of these keys; until then `history` is null and none is shown
 * or sent.
 */
export const HISTORY_FIELDS = ['currentCondition', 'pastMedicalHistory', 'surgicalHistory', 'familyHistory', 'immunizations'] as const
export type HistoryField = typeof HISTORY_FIELDS[number]
export type HistoryFields = Record<HistoryField, string | null>

/** GET and PUT ehr/me/health-profile: what the patient entered; rowVersion 0 and updatedAt null before the first save. */
export interface HealthProfile extends HealthFields {
  history?: HistoryFields | null
  rowVersion: number
  updatedAt: string | null
}

/** GET ehr/patients/:id/reported-health-profile: the same, for a clinician, without the version. */
export interface ReportedHealthProfile extends HealthFields {
  history?: HistoryFields | null
  updatedAt: string | null
}

/** POST identity/me/contact-changes for an email: the code went to the new address. */
export interface EmailChangeStarted {
  changeId: string
  maskedContact: string
  expiresInSeconds: number
  resendAfterSeconds: number
}

/** The same for a phone: changed at once, shown as not verified (production sends no SMS). */
export interface PhoneChanged {
  phone: string
  phoneVerified: boolean
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value)
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
/** A text as sent, or null for null, an empty one, or anything that is not text. */
const textOrNull = (value: unknown, limit: number): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.slice(0, limit) : null
const time = (value: unknown): string | null =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null

/** The coverage answer; one that is not one is refused, so a card never shows or saves against a wrong version. */
export function parseProfileDetails(value: unknown): ProfileDetails {
  const rowVersion = record(value) ? count(value.rowVersion) : null
  if (!record(value) || rowVersion === null) throw new Error('Your coverage details could not be read.')
  return {
    hospitalCurrentlyUsing: textOrNull(value.hospitalCurrentlyUsing, COVERAGE_TEXT_LIMIT),
    hmoName: textOrNull(value.hmoName, COVERAGE_TEXT_LIMIT),
    ...('nhiaNumber' in value ? { nhiaNumber: textOrNull(value.nhiaNumber, NHIA_NUMBER_LIMIT) } : {}),
    ...('residentialAddress' in value ? { residentialAddress: textOrNull(value.residentialAddress, ADDRESS_LIMIT) } : {}),
    rowVersion,
  }
}

function healthFields(value: Record<string, unknown>): HealthFields {
  return {
    bloodGroup: isOneOf(BLOOD_GROUPS, value.bloodGroup) ? value.bloodGroup : null,
    genotype: isOneOf(GENOTYPES, value.genotype) ? value.genotype : null,
    allergies: textOrNull(value.allergies, HEALTH_TEXT_LIMIT),
    currentMedications: textOrNull(value.currentMedications, HEALTH_TEXT_LIMIT),
    chronicConditions: textOrNull(value.chronicConditions, HEALTH_TEXT_LIMIT),
    medicalNotes: textOrNull(value.medicalNotes, HEALTH_TEXT_LIMIT),
  }
}

/** The medical history, or null where the answer doesn't carry it (not served yet). */
function historyFields(value: Record<string, unknown>): HistoryFields | null {
  if (!HISTORY_FIELDS.every(field => field in value)) return null
  return Object.fromEntries(HISTORY_FIELDS.map(field => [field, textOrNull(value[field], HEALTH_TEXT_LIMIT)])) as HistoryFields
}

/** The patient's health information; an answer that is not one is refused. */
export function parseHealthProfile(value: unknown): HealthProfile {
  const rowVersion = record(value) ? count(value.rowVersion) : null
  if (!record(value) || rowVersion === null) throw new Error('Your health information could not be read.')
  const history = historyFields(value)
  return { ...healthFields(value), ...(history ? { history } : {}), rowVersion, updatedAt: time(value.updatedAt) }
}

/** What a clinician reads: null when the answer is not one, or holds nothing the patient stated. */
export function parseReportedHealthProfile(value: unknown): ReportedHealthProfile | null {
  if (!record(value)) return null
  const fields = healthFields(value)
  const history = historyFields(value)
  if (HEALTH_FIELDS.every(field => fields[field] === null) && (!history || HISTORY_FIELDS.every(field => history[field] === null))) return null
  return { ...fields, ...(history ? { history } : {}), updatedAt: time(value.updatedAt) }
}

export function parseEmailChangeStarted(value: unknown): EmailChangeStarted {
  const changeId = record(value) && typeof value.changeId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value.changeId) ? value.changeId : null
  if (!record(value) || changeId === null) throw new PlainError('The code could not be sent. Try again.')
  return {
    changeId,
    maskedContact: textOrNull(value.maskedContact, 254) ?? 'your new email address',
    expiresInSeconds: count(value.expiresInSeconds) ?? 600,
    resendAfterSeconds: count(value.resendAfterSeconds) ?? 60,
  }
}

export function parsePhoneChanged(value: unknown, sent: string): PhoneChanged {
  const phone = record(value) && typeof value.phone === 'string' && value.phone.trim() !== '' ? value.phone.trim() : sent
  return { phone, phoneVerified: record(value) && value.phoneVerified === true }
}

/** Control characters other than a newline, which no profile text may hold. */
// eslint-disable-next-line no-control-regex -- the characters to drop are the control characters themselves
const CONTROL_BUT_NEWLINE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g
// eslint-disable-next-line no-control-regex -- as above, newlines included
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g

/** A one-line value as typed, without control characters (a tab or a pasted line break becomes a space). */
export const oneLine = (value: string): string => value.replace(/[\t\r\n]+/g, ' ').replace(CONTROL, '')
/** A text area's value as typed: line breaks kept as newlines, a tab a space, other control characters dropped. */
export const multiLine = (value: string): string => value.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(CONTROL_BUT_NEWLINE, '')
/** What is sent for a field: its text trimmed, or null when nothing is left. */
export const sentText = (value: string): string | null => value.trim() === '' ? null : value.trim()

/**
 * What says that there is nothing, as somebody answers a question about their health (Lane D's list, and "NA"), or a text
 * without a single letter ("-", "?").
 */
const SAYS_NOTHING = new Set(['none', 'nil', 'no', 'nothing', 'nkda', 'nka', 'n/a', 'na', 'not applicable', 'unknown', 'not known', 'none known', 'no allergy',
  'no allergies', 'no known allergy', 'no known allergies', 'no known drug allergy', 'no known drug allergies', 'no allergies known'])
const answer = (text: string) => text.trim().replace(/\s*\.+$/, '').replace(/\s+/g, ' ').toLowerCase()
export const saysSomething = (text: string) => /\p{L}/u.test(text) && !SAYS_NOTHING.has(answer(text))

/** What somebody answers who doesn't know their blood group or genotype. Of an allergy it is something to be told. */
const NOT_KNOWN = new Set(['dont know', 'i dont know', 'not sure'])
/** The same for an old blood group or genotype, where a digit or a plus says something too: "0+", with a zero. */
export const saysFact = (text: string) => /[\p{L}\p{N}+]/u.test(text) && !SAYS_NOTHING.has(answer(text)) && !NOT_KNOWN.has(answer(text).replace(/['’]/g, ''))

/** Whether anything in it can be seen: not only spaces, characters that show nothing, or one of the letters and signs that are blank. */
export const hasVisible = (text: string) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(text.replace(/[\u115F\u1160\u2800\u3164\uFFA0]/g, ''))

/** A text with each of its line breaks as one that the page shows. */
export const withLines = (text: string): string => text.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n')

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

/**
 * The words of a heading, as a form or a patient writes one: "Allergies", "Drug allergy", "I am allergic to", "Foods I avoid".
 * None of them names what the allergy is to; nor do the true and false of an old account, or an "o" typed for a zero.
 */
const HEADING_WORD = new RegExp(`^(?:${[
  'al{1,2}er?g(?!ra$)\\p{L}*', 'react(?:s|ed|ing|ions?)?', 'sensitiv(?:e|ity|ities)', 'intoleran(?:t|ces?)', 'avoid(?:s|ed|ing)?', 'drugs?', 'foods?', 'medicines?', 'medications?', 'medical', 'meds?', 'environment(?:al)?',
  'things?', 'known', 'any', 'others?', 'following', 'below', 'list', 'history', 'patient', 'pt', 'my', 'me', 'i', 'im', 'm', 'you', 'your', 'he', 'she', 'his', 'her', 'am', 'is', 'are', 'was', 'do', 'does', 'have', 'has', 'had',
  'should', 'must', 'if', 'what', 'which', 'that', 'this', 'these', 'the', 'an', 'of', 'for', 'from', 'to', 'with', 'by', 'in', 'on', 'and', 'or', 'o', 'true', 'false',
].join('|')})$`, 'u')
const onlyHeading = (item: string) => {
  const words = item.toLowerCase().match(/\p{L}+/gu) ?? []
  return /[:\uFF1A]$/.test(item) || (words.length > 0 && words.every(word => HEADING_WORD.test(word)))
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
 * What the front of the Health ID card says of the allergies: the first one, and how many more there are; or null, for "See
 * list", where that could read as no allergy to somebody who has one. The front has room for about ten letters. So it is null
 * where the first one may read as none, or is only a heading, where one of them says that there is none, and where there is
 * nothing to read. So it is also where there are several lines and one of them may hold more than one allergy: a number too
 * low would hide one. A text that only says none is given as it is written.
 */
export function allergiesOnFront(text: string): { first: string; more: number } | null {
  if (!hasVisible(text)) return null
  if (onlySaysNone(text)) return { first: text.trim(), more: 0 }
  const items = allergyItems(text), first = items[0], whole = withLines(text).trim()
  if (whole.includes('\n') && /[,;]|\sand\s/i.test(whole)) return null
  if (first === undefined || !/\p{L}/u.test(first) || CODE.test(text) || onlyHeading(first) || mayReadAsNone(first) || items.some(onlySaysNone)) return null
  return { first: first.charAt(0).toUpperCase() + first.slice(1), more: items.length - 1 }
}

/**
 * A blood group hid-1.0 kept as free text ("O+", "o positive", "AB -ve", "O Rhesus negative", "Group O-positive"), as one of the choices, or null when it is
 * not one: the patient then chooses.
 */
export function bloodGroupOf(text: string | undefined): BloodGroup | null {
  if (!text) return null
  // A hyphen right before a word only joins it ("O-positive"); one that stands alone is a sign, and with another it isn't known which.
  const compact = text.toUpperCase().replace(/-(?=RH|POS|NEG)/g, '').replace(/^\s*(BLOOD\s*)?(GROUP|TYPE)?\s*:?/, '').replace(/\s+/g, '')
    .replace(/(RHESUS|RH\(?D?\)?)?(POSITIVE|POS|\+VE|\+)$/, '+').replace(/(RHESUS|RH\(?D?\)?)?(NEGATIVE|NEG|-VE|-)$/, '-')
  return isOneOf(BLOOD_GROUPS, compact) ? compact : null
}

/** A genotype hid-1.0 kept as free text ("as", "A S", "S/C", "HbSS"), as one of the choices, or null. A mark after it may mean "no" ("SS: -"): then the patient chooses. */
export function genotypeOf(text: string | undefined): Genotype | null {
  if (!text) return null
  const compact = text.trim().toUpperCase().replace(/[\s/:-]+(?=[A-Z])/g, '').replace(/^(HA?EMOGLOBIN|HB)?(GENOTYPE|GENO)?(HA?EMOGLOBIN|HB)?/, '')
  return isOneOf(GENOTYPES, compact) ? compact : null
}

/** An email shown masked: its first character, then the domain ("a•••@example.com"). */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  if (at <= 0) return '•••'
  return `${email.slice(0, 1)}•••${email.slice(at)}`
}

/**
 * A phone number shown masked, with its last four digits. A Nigerian number is masked as formatPhone shows it, dialled
 * at home (Q183 B): every digit after the trunk 0 but the last four is hidden, so a mobile is "0••• ••• 4567", a Lagos
 * landline "0• ••• 5678" and an Enugu one "0•• ••3 456" ("0••• ••• 5678" and "0•••• ••3 456" with the 20 put before
 * the area code in 2024). A foreign number keeps its country code when it is one the sign-up offers ("+1 •••• 0123").
 */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  if (digits.length < 6) return '••••'
  const last = digits.slice(-4)
  const shown = formatPhone(phone)
  if (/^0(?:\d{3} \d{3} \d{4}|\d \d{3} \d{4}|\d{2} \d{3} \d{3}|\d{4} \d{3} \d{3})$/.test(shown)) {
    let kept = 0
    const masked = [...shown.slice(1)].reverse().map(character => {
      if (character === ' ') return character
      kept += 1
      return kept <= 4 ? character : '•'
    })
    return `0${masked.reverse().join('')}`
  }
  const code = /^\(?\+/.test(phone.trim())
    ? PHONE_COUNTRIES.map(country => country.code).filter(candidate => digits.startsWith(candidate) && digits.length - candidate.length > 4)
      .sort((a, b) => b.length - a.length)[0]
    : undefined
  return code ? `+${code} •••• ${last}` : `•••• ${last}`
}

/**
 * The patient's country by its name ("Nigeria") where Health ID holds a two-letter code ("NG", as the preview's
 * patient has). hid-system's patients.country is free text (a promoted hid-1.0 account keeps what it had), so anything
 * else is shown as held, as is a code no country has: those ISO 3166-1 leaves for users to assign (AA, QM to QZ, XA to
 * XZ, ZZ), some of which the browser names anyway ("Pseudo-Accents", "Outlying Oceania", "Unknown Region"), and any
 * other the browser has no name for.
 */
export function countryName(country: string): string {
  const held = country.trim()
  if (!/^[a-z]{2}$/i.test(held)) return held
  const code = held.toUpperCase()
  if (/^(AA|Q[M-Z]|X[A-Z]|ZZ)$/.test(code)) return held
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }).of(code)
    return name && name !== code ? name : held
  } catch {
    return held
  }
}
