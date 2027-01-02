import { formatDateTime } from '@hid/ui/display'
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { isHidApiError, plainErrorText } from '@hid/http'
import { useSession } from '../session'
import { describedBy } from '../authSteps'
import { mayReadAsNone } from '../firstAllergy'
import type { ImportedHealthProfile } from '../importedRecords'
import {
  BLOOD_GROUPS, EDGE_BODY_MAX_BYTES, GENOTYPES, HEALTH_FIELDS, HEALTH_TEXT_FIELDS, HEALTH_TEXT_LIMIT, HISTORY_FIELDS, bloodGroupOf, genotypeOf,
  hasVisible, jsonBodyBytes, multiLine, saysFact, saysSomething, sentText, type BloodGroup, type Genotype, type HealthFields, type HealthProfile, type HealthTextField,
  type HistoryField, type HistoryFields,
} from '../profileParity'
import { saysNoAllergy } from '../oldTextsThatSayNone'
import { useActionFocus, useRetryFocus } from './actionFocus'
import { ItemName } from '../ItemName'
import { useShownOnceServed, type ProfileResource } from './ProfileCoverage'
import { ProfileSection } from './ProfileSection'
import { Alert, Button, Field, Select, Textarea } from '../kasuwa/ui'
import { Modal } from '../kasuwa/interactive'
import { LoadingRows } from '../kasuwa/parts'
import { Hint, LoadProblem, Problem, Saved } from './profileParts'

const CHECK_DETAILS = 'Check the details you entered and try again.'

/** What each health field is called, as hid-1.0's biodata named them; the sixth is its "Medical notes for my care team". */
export const HEALTH_LABELS: Readonly<Record<keyof HealthFields, string>> = {
  bloodGroup: 'Blood group', genotype: 'Genotype', allergies: 'Allergies', currentMedications: 'Current medications',
  chronicConditions: 'Long-term conditions', medicalNotes: 'Notes for my healthcare providers',
}

const TEXT_HINTS: Readonly<Record<HealthTextField, string>> = {
  allergies: 'Medicines, foods or other things you react to, and what happens.',
  currentMedications: 'Medicines you take now, with the dose if you know it.',
  chronicConditions: 'Like diabetes, high blood pressure, asthma or sickle cell.',
  medicalNotes: 'Anything else your healthcare providers should know.',
}

/** The medical history (Patient ID review), shown once EHR serves it (BACKEND-NEEDS.md §3). */
export const HISTORY_LABELS: Readonly<Record<HistoryField, string>> = {
  currentCondition: 'Current illness or diagnosis', pastMedicalHistory: 'Past medical history', surgicalHistory: 'Surgery history',
  familyHistory: 'Family medical history', immunizations: 'Immunisation history',
}
const HISTORY_HINTS: Readonly<Record<HistoryField, string>> = {
  currentCondition: 'What you’re being treated for now, if anything.',
  pastMedicalHistory: 'Illnesses or hospital stays you’ve had before, with the year if you know it.',
  surgicalHistory: 'Operations you’ve had, with the year and where, if you know them.',
  familyHistory: 'Conditions in your parents, brothers or sisters, like diabetes, high blood pressure or cancer.',
  immunizations: 'Vaccines you’ve had, like tetanus, hepatitis B, yellow fever or COVID-19, with the year if you know it.',
}
type TextKey = HealthTextField | HistoryField

/** Each text's limit, said under it (HE-14): the box stops taking more at 1,000 characters. */
const LIMIT_HINT = `Up to ${HEALTH_TEXT_LIMIT.toLocaleString('en-NG')} characters.`

/** The text that takes the most bytes once sent: the one to shorten when the save is too long to send. */
function longestText(draft: Draft, withHistory: boolean): TextKey {
  const bytes = (field: TextKey) => new TextEncoder().encode(sentText(draft[field]) ?? '').byteLength
  const fields: readonly TextKey[] = withHistory ? [...HEALTH_TEXT_FIELDS, ...HISTORY_FIELDS] : HEALTH_TEXT_FIELDS
  return fields.reduce((longest, field) => bytes(field) > bytes(longest) ? field : longest)
}

interface Draft {
  bloodGroup: BloodGroup | ''
  genotype: Genotype | ''
  allergies: string
  currentMedications: string
  chronicConditions: string
  medicalNotes: string
  currentCondition: string
  pastMedicalHistory: string
  surgicalHistory: string
  familyHistory: string
  immunizations: string
}

const ANSWERS: ReadonlyArray<keyof Draft> = [...HEALTH_FIELDS, ...HISTORY_FIELDS]
/** What an answer says, to compare two: as it is sent, so the spaces around it and the signs that aren't kept don't make it another one. */
const says = (draft: Draft, field: keyof Draft): string => sentText(multiLine(draft[field])) ?? ''
const sameAnswers = (a: Draft, b: Draft) => ANSWERS.every(field => says(a, field) === says(b, field))

const historyDraft = (history: HistoryFields | null | undefined) =>
  Object.fromEntries(HISTORY_FIELDS.map(field => [field, history?.[field] ?? ''])) as Record<HistoryField, string>

const draftOf = (saved: HealthFields): Draft => ({
  bloodGroup: saved.bloodGroup ?? '', genotype: saved.genotype ?? '', allergies: saved.allergies ?? '',
  currentMedications: saved.currentMedications ?? '', chronicConditions: saved.chronicConditions ?? '', medicalNotes: saved.medicalNotes ?? '',
  ...historyDraft('history' in saved ? (saved as HealthProfile).history : null),
})

/** An old answer longer than its box takes, whole: hid-1.0 had no limit. Null for one that fits, or that says nothing. */
function tooLongFor(text: string | undefined): string | null {
  const whole = multiLine(text ?? '').trim()
  return whole.length > HEALTH_TEXT_LIMIT && saysSomething(whole) ? whole : null
}
/** One that doesn't fit leaves its box empty: half a list looks like a whole one, and its last word may be cut in two. */
const imported = (text: string | undefined) => tooLongFor(text) === null ? multiLine(text ?? '').slice(0, HEALTH_TEXT_LIMIT) : ''

const ONLY_WHAT_YOU_WROTE = 'After you save, doctors and nurses see only what you wrote here.'
/**
 * Each text's name in hid-1.0, and what is said where the old one doesn't fit (Lane D's words): at the box, under the old
 * text, and before a save with its box empty, with what that save does to the old one. Only the old allergies reach
 * clinicians before the patient's first save.
 */
const OLD_TEXTS: Readonly<Record<HealthTextField, {
  name: keyof ImportedHealthProfile['content']; more: string; again: string; after: string; ask: string; yes: string; gone: string
}>> = {
  allergies: { name: 'allergies', more: 'kept more about your allergies than fits here',
    again: 'Write every allergy again in this box, in fewer words. Don’t leave one out.',
    after: 'Until you save, doctors and nurses still see the old text. After you save, they see only what you wrote here.',
    ask: 'Your old Health ID lists allergies. Save that you have none?', yes: 'Yes, I have none',
    gone: 'After you save, your old list of allergies no longer counts.' },
  currentMedications: { name: 'current_medications', more: 'kept more about your medicines than fits here',
    again: 'Write every medicine you take now in this box, with the dose if you know it. Don’t leave one out.', after: ONLY_WHAT_YOU_WROTE,
    ask: 'Your old Health ID lists medicines. Save that you take none?', yes: 'Yes, I take none',
    gone: 'After you save, your old list of medicines no longer counts.' },
  chronicConditions: { name: 'chronic_conditions', more: 'kept more about your long-term conditions than fits here',
    again: 'Write every condition again in this box, in fewer words. Don’t leave one out.', after: ONLY_WHAT_YOU_WROTE,
    ask: 'Your old Health ID lists long-term conditions. Save that you have none?', yes: 'Yes, I have none',
    gone: 'After you save, your old list of conditions no longer counts.' },
  medicalNotes: { name: 'medical_notes', more: 'kept more notes for your healthcare providers than fit here',
    again: 'Write everything again in this box, in fewer words.', after: ONLY_WHAT_YOU_WROTE,
    ask: 'Your old Health ID has notes for your healthcare providers. Save without any?', yes: 'Yes, save without notes',
    gone: 'After you save, your old notes no longer count.' },
}
/** The tick for the allergies is missing. Which of Lane D's two sentences is said goes by what stands in the box now. */
const NEEDS_TICK = 'needs-tick'
const needsTick = (allergies: string) => hasVisible(allergies)
  ? 'Tick “I have written every allergy I have.” under your allergies. Then save again.'
  : 'Write every allergy in the Allergies box, then tick “I have written every allergy I have.” If you have no allergy, leave the box empty and tick it. Then save again.'

/** A first draft from what the patient kept in hid-1.0 (free text there): a blood group or genotype only when it is one of the choices. */
export function draftFromImported(profile: ImportedHealthProfile): Draft {
  const content = profile.content
  return {
    bloodGroup: bloodGroupOf(content.blood_group) ?? '', genotype: genotypeOf(content.genotype) ?? '',
    allergies: imported(content.allergies), currentMedications: imported(content.current_medications),
    chronicConditions: imported(content.chronic_conditions), medicalNotes: imported(content.medical_notes),
    ...historyDraft(null),
  }
}

/** What is sent: each text trimmed, and null for anything left empty. */
const fieldsOf = (draft: Draft): HealthFields => ({
  bloodGroup: draft.bloodGroup || null, genotype: draft.genotype || null, allergies: sentText(draft.allergies),
  currentMedications: sentText(draft.currentMedications), chronicConditions: sentText(draft.chronicConditions),
  medicalNotes: sentText(draft.medicalNotes),
})
const historyOf = (draft: Draft): HistoryFields =>
  Object.fromEntries(HISTORY_FIELDS.map(field => [field, sentText(draft[field])])) as HistoryFields

/**
 * Whether the patient has never saved health information here: EHR answers rowVersion 0 until the first save. Once
 * saved, even with every field cleared, what is shown is the patient's own.
 */
export const neverSaved = (saved: HealthProfile): boolean => saved.rowVersion === 0

/** Where the form starts: what the patient saved, or, until they first save, what they kept in hid-1.0. */
const startOf = (saved: HealthProfile, fromHid1: ImportedHealthProfile | null): Draft =>
  neverSaved(saved) && fromHid1 ? draftFromImported(fromHid1) : draftOf(saved)

/** The same, to tell what was changed since then in another place: an old answer that doesn't fit its box counts whole. */
function beganWith(saved: HealthProfile, fromHid1: ImportedHealthProfile | null): Draft {
  const start = startOf(saved, fromHid1)
  if (!neverSaved(saved) || !fromHid1) return start
  return { ...start, ...Object.fromEntries(HEALTH_TEXT_FIELDS.map(field => [field, tooLongFor(fromHid1.content[OLD_TEXTS[field].name]) ?? start[field]])) }
}

/** Whether a text about allergies says more than that there is none, as the patient and the lists for old texts say that. */
const saysAllergy = (text: string) => saysSomething(text) && !saysNoAllergy(text)

/**
 * The latest saved, with each answer that the patient changed here kept as they typed it. `before` is what was saved when they
 * did, `none` the boxes they said to save empty, and `unsure` the saves of this page that had no answer. What one of those
 * says was not changed elsewhere, and what was written since then is a change too, also back to what was saved `before`.
 * Where the patient's allergies say none, and one was saved elsewhere, that one is shown: the none was said without it.
 */
function withLatest(draft: Draft, latest: Draft, known: { before: Draft; started: Draft; none: readonly HealthTextField[]; unsure: readonly Draft[]; maybeHere: readonly (keyof Draft)[] }) {
  const next: Record<keyof Draft, string> = { ...latest }, started: Record<keyof Draft, string> = { ...known.started }
  const maybeHere: Array<keyof Draft> = []
  let allergy = false
  for (const field of ANSWERS) {
    const typed = says(draft, field), before = says(known.before, field), now = says(latest, field)
    const sent = known.unsure.map(save => says(save, field)), fromHere = sent.includes(now)
    if (fromHere) started[field] = now
    // The same may have been written elsewhere: it is said before it goes, and for as long as it is there.
    if (now !== '' && (now === before ? known.maybeHere.includes(field) : fromHere)) maybeHere.push(field)
    if (field === 'allergies' && now !== before && !fromHere && !saysAllergy(typed) && saysAllergy(now)) allergy = true
    else if (typed !== before || sent.some(text => text !== typed) || (typed === '' && known.none.some(said => said === field))) next[field] = typed === now ? latest[field] : draft[field]
  }
  return { draft: next as unknown as Draft, started: started as unknown as Draft, allergy, maybeHere }
}

const CHANGED_ELSEWHERE = 'Your health information was changed somewhere else, so this wasn’t saved. '
const CONFLICT = `${CHANGED_ELSEWHERE}The latest is shown, and your changes are kept. Check them against what was saved, then save again.`
/** The same where nothing of the patient's is left to save, while the latest is read, and once that failed. */
const CONFLICT_LATEST = `${CHANGED_ELSEWHERE}The latest is shown.`
const READING = 'Loading the latest…'
const UNREAD = 'What you wrote is still here, but we couldn’t load the latest. Try again.'
/** Before these two where an earlier save from here had no answer: it may be that one which changed what is saved. */
const MAYBE_SAVED = 'We couldn’t tell if this was saved. '
const ALLERGY_ELSEWHERE = 'An allergy was saved from another place. It is shown now.'
/** The same for a text that may say that there is none ("No allergies at all"). */
const ALLERGY_ANSWER_ELSEWHERE = 'An answer about allergies was saved from another place. It is shown now.'
/** Refused, as an earlier save from here, which had no answer, was made all the same: nothing was changed elsewhere. */
const EARLIER_SAVED = 'Your earlier changes were saved. Save again to keep what you’ve changed since.'
const SAVED = 'Health information saved.'

/** What is said at the heading and at Save about another place, once the latest is shown. */
interface News {
  /** An allergy saved elsewhere took the place of a none: it stands in the box still, or the patient has changed that since. */
  allergy: 'shown' | 'changed' | null
  /** The latest is shown, and nothing of the patient's is left to save. */
  latest: boolean
  /** What is saved is, whole, an earlier save of this page's own. */
  earlier: boolean
}
const NO_NEWS: News = { allergy: null, latest: false, earlier: false }

/**
 * Whether all that was written is still there and only more was put in, in one place: whole words, or letters in one word, as
 * while typing. Spaces, lines and punctuation don't count. Other words pasted over the first may hold all its letters
 * ("Rice", then "Rash from insect bites, cassava, eggs"), so the words are compared. Where nothing was written, or only that
 * there is none, anything written is more than an addition: the tick was given for having no allergy.
 */
function onlyAdds(before: string, after: string): boolean {
  const words = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? []
  const had = words(before), has = words(after)
  if (had.join('') === has.join('')) return true
  if (!saysSomething(before)) return false
  if (addedInOnePlace(had, has)) return true
  const changed = had.findIndex((word, at) => word !== has[at])
  return had.length === has.length && had.every((word, at) => at === changed || word === has[at]) && addedInOnePlace([...had[changed]!], [...has[changed]!])
}
/** Whether the second is the first with one piece put in: what they share at the start and at the end is all of the first. */
function addedInOnePlace(had: readonly string[], has: readonly string[]): boolean {
  if (has.length < had.length) return false
  let start = 0, end = 0
  while (start < had.length && had[start] === has[start]) start += 1
  while (end < had.length && had[had.length - 1 - end] === has[has.length - 1 - end]) end += 1
  return start + end >= had.length
}

const TOO_LONG = 'This is too long to save. Shorten the longer answers, then save again.'
/** The save was sent and no answer to it came, or none that can be read: it may have been made all the same. */
const UNSURE = 'We couldn’t tell if this was saved. Check your connection, then save again.'
const unanswered = (cause: unknown): boolean => !isHidApiError(cause) || [0, 408, 504].includes(cause.status) || ['REQUEST_TIMEOUT', 'INVALID_RESPONSE'].includes(cause.code)

function savedOn(value: string | null) {
  return formatDateTime(value) || null
}

/**
 * "Health information" on the profile (hid-1.0 parity B3, the owner's decision of 2026-10-28): blood group, genotype,
 * allergies, current medications, chronic conditions and medical notes, as the patient states them. It is kept in EHR
 * apart from what clinicians record; a clinician with access sees it marked "Reported by the patient". Until the
 * patient first saves here, the form starts from the details they kept in hid-1.0, which they save to keep here. Not
 * shown where EHR does not serve it (404).
 */
export function HealthInformationCard({ resource, fromHid1, contacts }: {
  resource: ProfileResource<HealthProfile | null>
  /** The patient's hid-1.0 health details (Novu's records answer), or null. */
  fromHid1: ImportedHealthProfile | null
  /**
   * The emergency contacts, after the form in the same section (the owner's decision of 2026-10-28). Where the health
   * information is not served (404) they are `alone`, and are the section themselves, or nothing where they are not
   * served either.
   */
  contacts?: (alone: boolean) => ReactNode
}) {
  const shown = useShownOnceServed(resource)
  // While the first read runs the section is shown loading, with the emergency contacts in it (HE-08), so the page does
  // not jump when it lands; only a 404 takes it away. Once not served, a later read again does not bring it back loading.
  const unserved = resource.data === null && resource.error === null && !resource.loading
  const [knownUnserved, setKnownUnserved] = useState(false)
  if (unserved && !knownUnserved) setKnownUnserved(true)
  if (shown || (!unserved && !knownUnserved)) {
    return <HealthInformationForm resource={resource} fromHid1={fromHid1} pending={!shown}>{contacts?.(false)}</HealthInformationForm>
  }
  return contacts?.(true) ?? null
}

function HealthInformationForm({ resource, fromHid1, pending, children }: {
  resource: ProfileResource<HealthProfile | null>; fromHid1: ImportedHealthProfile | null; pending: boolean; children?: ReactNode
}) {
  const { api } = useSession()
  const saved = resource.data
  const [draft, setDraft] = useState<Draft | null>(() => saved ? startOf(saved, fromHid1) : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // The answer to shorten when the save was too long to send (HE-14).
  const [tooLong, setTooLong] = useState<TextKey | null>(null)
  // What is known of another place that saves the same answers (HE-07): what each was when this page started or last saved,
  // the boxes the patient said to save empty, this page's saves that had no answer, and its own save, as it was answered.
  const [started, setStarted] = useState<Draft | null>(() => saved ? beganWith(saved, fromHid1) : null)
  const [none, setNone] = useState<readonly HealthTextField[]>([])
  const [unsure, setUnsure] = useState<readonly Draft[]>([])
  const [own, setOwn] = useState<HealthProfile | null>(null)
  // The boxes whose saved text may be from a save of this page that had no answer, or from another place.
  const [maybeHere, setMaybeHere] = useState<readonly (keyof Draft)[]>([])
  // A save refused as changed elsewhere, until a newer version than the one it was made against is shown.
  const [refused, setRefused] = useState<{ version: number; sent: Draft; reading: boolean } | null>(null)
  const [news, setNews] = useState<News>(NO_NEWS)
  // The latest that was said at Save to be changed somewhere else: until then nothing of it is replaced.
  const [told, setTold] = useState<Draft | null>(null)
  const shownAt = useRef(-Infinity)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfter = useActionFocus()
  const retryFocus = useRetryFocus(heading)

  // A new reading, or the hid-1.0 details arriving, starts the form again where it starts, unless the patient has changed it
  // meanwhile: what they changed then stays, and what was saved in another place is shown for the rest. Once something is saved
  // the hid-1.0 details no longer count: where they arrive after that, nothing here changes.
  const [basis, setBasis] = useState({ saved, fromHid1 })
  if (saved !== basis.saved || fromHid1 !== basis.fromHid1) {
    const before = basis.saved === null ? null : startOf(basis.saved, basis.fromHid1)
    setBasis({ saved, fromHid1 })
    const answered = saved === own && saved !== basis.saved, newer = answered || saved?.rowVersion !== basis.saved?.rowVersion
    if (saved && (newer || neverSaved(saved))) {
      const latest = startOf(saved, fromHid1)
      const untouched = before !== null && draft !== null && sameAnswers(draft, before) && none.length === 0 && unsure.length === 0 && !busy && !refused
      let settled: string | null = null
      if (!draft || !before || !started || untouched || answered) {
        setDraft(latest); setStarted(beganWith(saved, fromHid1)); setNews(NO_NEWS); setTold(null); setMaybeHere([])
      } else if (newer) {
        const merged = withLatest(draft, latest, { before, started, none, unsure, maybeHere }), earlier = unsure.some(sent => sameAnswers(sent, latest))
        setDraft(merged.draft); setStarted(merged.started); setMaybeHere(merged.maybeHere)
        setNews({ allergy: merged.allergy ? 'shown' : null, latest: false, earlier })
        if (earlier && error === UNSURE) {
          if (sameAnswers(merged.draft, latest)) setNotice(SAVED)
          else settled = EARLIER_SAVED
        }
      }
      if (newer) {
        // What was not known, or was asked of the old text, is settled.
        setNone([]); setUnsure([])
        if (error === UNSURE || error === NEEDS_TICK) setError(settled)
      }
    }
  } else if (refused && saved && draft && saved.rowVersion !== refused.version) {
    // The latest is shown after a refusal: what is said goes by what is left to save.
    setRefused(null); setTold(draftOf(saved))
    if (!sameAnswers(draft, draftOf(saved))) setError(news.earlier ? EARLIER_SAVED : CONFLICT)
    else if (news.earlier || sameAnswers(refused.sent, draftOf(saved))) setNotice(SAVED)
    else if (news.allergy === null) setNews({ ...news, latest: true })
  }

  const seeded = saved !== null && neverSaved(saved) && fromHid1 !== null
  // A form started from hid-1.0 can be saved as it stands, even emptied: that is how the patient says "none".
  const history = saved?.history ?? null
  // So can one whose last save had no answer: something else may be saved by now than what stands here.
  const changed = saved !== null && draft !== null && (seeded || unsure.length > 0 || !sameAnswers(draft, draftOf(saved)))
  // Until the first save clinicians read the old allergies whole, and from then on what is saved. So where they don't fit,
  // nothing is saved until the patient says that they wrote every one (of the text the tick was given for).
  const [ticked, setTicked] = useState<string | null>(null)
  // A box left empty where the old answer didn't fit, or where an old allergy stood: asked before it is saved as none, one at a time.
  const [asking, setAsking] = useState<{ field: HealthTextField; answered: readonly HealthTextField[] } | null>(null)
  const askedAt = useRef(0)
  const backTo = useRef<HealthTextField | null>(null)
  useLayoutEffect(() => {
    if (asking || !backTo.current) return
    document.getElementById(`health-${backTo.current}`)?.focus()
    backTo.current = null
  }, [asking])
  const old = (field: HealthTextField) => seeded ? tooLongFor(fromHid1.content[OLD_TEXTS[field].name]) : null
  // An old allergy that fits starts in its box. Taken out of it, it is asked about too: the first save ends the old list.
  // What the card prints as an allergy is asked about, so that the page asks of no less than the card shows.
  const oldAllergy = seeded && old('allergies') === null ? multiLine(fromHid1.content.allergies ?? '').trim() : ''
  const askedAbout = oldAllergy !== '' && !saysNoAllergy(oldAllergy)
  const asks = (field: HealthTextField) => old(field) !== null || (field === 'allergies' && askedAbout)
  // While a save is on its way nothing changes: its answer replaces what stands here. The text boxes are read-only, so that
  // they keep the focus and can be read; a select can't be, and is turned off (a save never starts from one); the tick, where
  // Enter starts a save, says that it can't be changed and keeps the focus.
  const set = <K extends keyof Draft>(field: K, value: Draft[K]) => {
    if (busy) return
    // The tick was for what stood there: the patient ticks again once they take some of it out, or write where nothing was.
    if (field === 'allergies' && draft && !onlyAdds(draft.allergies, value)) setTicked(null)
    setDraft(current => current ? { ...current, [field]: value } : current)
    setNotice(null)
    if (news.latest || (field === 'allergies' && news.allergy)) setNews({ ...news, latest: false, allergy: field === 'allergies' && news.allergy ? 'changed' : news.allergy })
    if (field === tooLong) setTooLong(null)
  }

  // The answer to shorten is marked and takes focus, so the patient knows which. Nothing was sent, so focus moves now, from
  // the Save button it is on.
  const tooLongAt = (field: TextKey) => {
    setError(TOO_LONG); setNotice(null); setTooLong(field)
    document.getElementById(`health-${field}`)?.focus()
  }

  /** The heading, as the place for the focus. It is brought onto the screen as well: on a wide page Safari stays where it was. */
  const toHeading = () => {
    const at = heading.current
    queueMicrotask(() => { if (at && document.activeElement === at) at.scrollIntoView?.({ block: 'center' }) })
    return at
  }

  /**
   * Reads the latest after a refusal. Then to what is said about it: the heading, where an allergy came or nothing of the
   * patient's is left to save; otherwise Save, as the heading shows the time of the other save, as if this one was saved.
   */
  const readLatest = async (failedAt: () => HTMLElement | null = () => null) => {
    setRefused(now => now && { ...now, reading: true })
    await resource.reload()
    setRefused(now => now && { ...now, reading: false })
    shownAt.current = performance.now()
    focusAfter(() => {
      const save = document.querySelector<HTMLButtonElement>('#health-save:not(:disabled)')
      const to = document.getElementById('health-news') ? toHeading() : failedAt() ?? save ?? toHeading()
      // Safari keeps the focus on Save while it is off. On again in this render, it would hold it, far below what is said.
      if (save && to !== save && document.activeElement === save) save.blur()
      return to
    })
  }

  const save = async (answered: readonly HealthTextField[] = []) => {
    setAsking(null)
    if (!saved || !draft || busy || refused?.reading || !changed) return
    // Just after the latest was shown, the second of two quick presses, by mouse, finger or key, would save over what was not read yet.
    if (performance.now() - shownAt.current < 700) return
    // A newer reading that no save asked for may have put the other text, or an allergy in place of a none, far above Save. It is
    // said there before anything is sent over it, and the next press saves.
    if (ANSWERS.some(field => (other(field) !== null || (field === 'allergies' && news.allergy === 'shown')) && (!told || says(told, field) !== says(draftOf(saved), field)))) {
      setTold(draftOf(saved)); setError(CONFLICT); setNotice(null); setTooLong(null)
      shownAt.current = performance.now()
      if (news.allergy === 'shown') toHeading()?.focus()
      return
    }
    setRefused(null); setNews(NO_NEWS)
    const pasted = HEALTH_TEXT_FIELDS.find(field => (sentText(draft[field]) ?? '').length > HEALTH_TEXT_LIMIT)
    if (pasted) { tooLongAt(pasted); return }
    // Save keeps the focus: the reason stands beside it.
    if (old('allergies') !== null && ticked !== old('allergies')) { setError(NEEDS_TICK); setNotice(null); setTooLong(null); return }
    const empty = HEALTH_TEXT_FIELDS.find(field => asks(field) && !saysSomething(draft[field]) && !answered.includes(field))
    if (empty) { setError(null); setNotice(null); setTooLong(null); askedAt.current = performance.now(); setAsking({ field: empty, answered }); return }
    const body = { ...fieldsOf(draft), ...(history ? historyOf(draft) : {}), expectedVersion: saved.rowVersion }
    // Production's edge refuses a body over 8 KB (EDGE_BODY_MAX_BYTES): long texts in a script of several bytes a
    // character can pass it, so such a save is not sent.
    if (jsonBodyBytes(body) > EDGE_BODY_MAX_BYTES) {
      tooLongAt(longestText(draft, history !== null))
      return
    }
    setBusy(true); setError(null); setNotice(null); setTooLong(null); setNone(answered)
    try {
      const row = await api.saveHealthProfile(body)
      setOwn(row); resource.replace(row)
      setNotice(SAVED)
      focusAfter(toHeading)
    } catch (cause) {
      if (isHidApiError(cause) && cause.code === 'VERSION_CONFLICT') {
        // Answered: the boxes can be written in again while the latest is read.
        setBusy(false)
        setRefused({ version: saved.rowVersion, sent: draft, reading: true })
        await readLatest()
        return
      }
      if (unanswered(cause) || (isHidApiError(cause) && cause.status >= 500)) setUnsure(saves => [...saves, draft])
      setError(unanswered(cause) ? UNSURE : plainErrorText(cause, 'Couldn’t save. Try again.', { statuses: { 400: CHECK_DETAILS, 422: CHECK_DETAILS } }))
      // The error is just above Save, which keeps focus (HE-06): the refusal does not say which answer it is about.
      focusAfter(() => document.getElementById('health-save'))
    } finally { setBusy(false) }
  }

  /** To the box that was left empty, to write in it. After the question has given focus back to Save, which opened it. */
  const goBack = (field: HealthTextField) => { backTo.current = field; setAsking(null) }
  /** The second press of a double one on Save, or one too soon to have read the question: it neither answers nor closes it. */
  const tooSoon = () => performance.now() - askedAt.current < 700

  // An old blood group or genotype that isn't one of the choices is said beside it: the first save would lose it unseen.
  const oldFact = (text: string | undefined, choice: string | null) =>
    seeded && text && saysFact(text) && !choice ? <span className="[overflow-wrap:anywhere]">Your old Health ID has “{text.trim()}”. Choose yours if you know it.</span> : null
  const notAChoice = {
    bloodGroup: oldFact(fromHid1?.content.blood_group, bloodGroupOf(fromHid1?.content.blood_group)),
    genotype: oldFact(fromHid1?.content.genotype, genotypeOf(fromHid1?.content.genotype)),
  }
  /** What is said under a box that differs from what was saved in another place since this page started. */
  const other = (field: keyof Draft): string | null => {
    if (!saved || neverSaved(saved) || !draft || !started) return null
    const now = says(draftOf(saved), field), typed = says(draft, field)
    const maybe = maybeHere.includes(field)
    if (now === typed || (now === says(started, field) && !maybe)) return null
    const yours = field === 'bloodGroup' || field === 'genotype' ? 'your choice' : 'your text'
    if (now === '') return `This was left empty somewhere else. If you save now, ${yours} is saved.`
    return `${maybe ? 'Saved now' : 'Saved somewhere else'}: “${now}”. If you save now, ${typed === '' ? 'it is removed' : `${yours} replaces it`}.`
  }
  const otherLine = (field: keyof Draft) => {
    const text = other(field)
    return text && <p id={`health-${field}-elsewhere`} className="m-0 text-[0.8125rem] [overflow-wrap:anywhere] whitespace-pre-wrap text-ink">{text}</p>
  }
  const otherId = (field: keyof Draft) => other(field) && `health-${field}-elsewhere`
  // What stands at Save. Once nothing is left to save, nothing asks to save again.
  const said = refused ? `${unsure.length > 0 ? MAYBE_SAVED : CHANGED_ELSEWHERE}${refused.reading ? READING : UNREAD}`
    : error === NEEDS_TICK ? needsTick(draft?.allergies ?? '')
      : (error === CONFLICT || error === EARLIER_SAVED) && !changed ? null : error
  const when = savedOn(saved?.updatedAt ?? null)
  // A read that failed is said in the heading too: the card's alert is not seen while it is closed.
  return <ProfileSection id="health-information" title="Health information"
    state={resource.error ? 'Could not load' : pending ? 'Loading…' : when ? `Saved ${when}` : null} busy={resource.loading} headingRef={heading}>
    {/* By the heading, where the focus goes: the allergy, and that the rest wasn't saved yet. */}
    {(news.allergy === 'shown' || news.latest) && <Alert id="health-news" intent="warning" size="sm" title={news.allergy !== 'shown' ? undefined : mayReadAsNone(saved?.allergies ?? '') ? ALLERGY_ANSWER_ELSEWHERE : ALLERGY_ELSEWHERE}>
      {news.latest ? CONFLICT_LATEST : said === CONFLICT ? CONFLICT : null}</Alert>}
    <Hint id="health-hint">{seeded ? `Filled in from your old Health ID account${HEALTH_TEXT_FIELDS.some(field => old(field) !== null) ? ', where it fits' : ''}. Check it, then save to keep it.` : 'Healthcare providers you share with see that you wrote this.'}</Hint>
    {resource.error && <LoadProblem what="your health information" error={resource.error} buttonRef={retryFocus.button}
      onRetry={() => { if (refused) void readLatest(() => retryFocus.button.current); else retryFocus.retry(resource.reload) }} name={<ItemName>loading your health information</ItemName>} />}
    <Saved>{notice}</Saved>
    {pending && <LoadingRows rows={2} label="Loading your health information" />}
    {saved && draft && <form className="flex flex-col gap-4" onSubmit={(event: FormEvent) => { event.preventDefault(); void save() }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label={HEALTH_LABELS.bloodGroup} htmlFor="health-bloodGroup" hintId="health-bloodGroup-old" hint={notAChoice.bloodGroup}>
          <Select id="health-bloodGroup" value={draft.bloodGroup} disabled={busy} aria-describedby={describedBy(notAChoice.bloodGroup && 'health-bloodGroup-old', otherId('bloodGroup'))}
            onChange={event => set('bloodGroup', event.target.value as Draft['bloodGroup'])}>
            <option value="">Not stated</option>
            {BLOOD_GROUPS.map(value => <option key={value} value={value}>{value}</option>)}
          </Select>
          {otherLine('bloodGroup')}
        </Field>
        <Field label={HEALTH_LABELS.genotype} htmlFor="health-genotype" hintId="health-genotype-old" hint={notAChoice.genotype}>
          <Select id="health-genotype" value={draft.genotype} disabled={busy} aria-describedby={describedBy(notAChoice.genotype && 'health-genotype-old', otherId('genotype'))}
            onChange={event => set('genotype', event.target.value as Draft['genotype'])}>
            <option value="">Not stated</option>
            {GENOTYPES.map(value => <option key={value} value={value}>{value}</option>)}
          </Select>
          {otherLine('genotype')}
        </Field>
      </div>
      {HEALTH_TEXT_FIELDS.map(field => {
        const whole = old(field), words = OLD_TEXTS[field], length = draft[field].trim().length, over = length > HEALTH_TEXT_LIMIT
        // Nor is one that was pasted there cut once the old text is gone: it is said to be too long until it fits.
        const uncut = whole !== null || draft[field].length > HEALTH_TEXT_LIMIT
        return <Field key={field} label={HEALTH_LABELS[field]} htmlFor={`health-${field}`} hintId={`health-${field}-hint`}
          hint={`${TEXT_HINTS[field]} ${LIMIT_HINT}`}>
          {whole && <p id={`health-${field}-old`} className="m-0 text-[0.8125rem] text-ink">Your old Health ID {words.more}. All of it is shown below. <strong>{words.again}</strong></p>}
          {/* The old text stands under this box, to copy from: a paste is not cut without a word there, but said to be too long. */}
          <Textarea id={`health-${field}`} rows={3} maxLength={uncut ? undefined : HEALTH_TEXT_LIMIT} value={draft[field]} readOnly={busy}
            onChange={event => set(field, uncut ? multiLine(event.target.value) : multiLine(event.target.value).slice(0, HEALTH_TEXT_LIMIT))}
            aria-invalid={tooLong === field && error ? true : undefined}
            aria-describedby={describedBy(otherId(field), `health-${field}-hint`, whole && `health-${field}-old`, over && `health-${field}-over`, tooLong === field && error && 'health-error',
              field === 'allergies' && error === NEEDS_TICK && 'health-error')} />
          {otherLine(field)}
          {over && <p id={`health-${field}-over`} className="m-0 text-[0.8125rem] font-medium text-danger-ink">
            {`This has ${length.toLocaleString('en-NG')} characters. Up to ${HEALTH_TEXT_LIMIT.toLocaleString('en-NG')} can be saved.`}</p>}
          {whole && <div className="flex flex-col gap-2 rounded-md p-3 text-[0.8125rem] text-ink ring-1 ring-line">
            {/* All of it, however long: in a box that scrolls its end would be easy to miss. */}
            <section aria-label={`${HEALTH_LABELS[field]} on your old Health ID`} className="rounded-sm bg-subtle p-2 break-words whitespace-pre-wrap">{whole}</section>
            <p className="m-0">{words.after}</p>
            {field === 'allergies' && <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"><input id="health-allergies-every" type="checkbox"
              className="size-5 shrink-0 accent-[var(--color-brand-fill)]" checked={ticked === whole} aria-disabled={busy || undefined}
              aria-describedby={error === NEEDS_TICK ? 'health-error' : undefined}
              onChange={event => { if (busy) return; setTicked(event.target.checked ? whole : null); if (error === NEEDS_TICK) setError(null) }} />I have written every allergy I have.</label>}
          </div>}
        </Field>
      })}
      {history && <fieldset className="m-0 flex flex-col gap-4 border-0 border-t border-line p-0 pt-4">
        <legend className="float-left mb-1 p-0 text-title-3 text-ink">Medical history</legend>
        {HISTORY_FIELDS.map(field => <Field key={field} label={HISTORY_LABELS[field]} htmlFor={`health-${field}`} hintId={`health-${field}-hint`} optional
          hint={`${HISTORY_HINTS[field]} ${LIMIT_HINT}`}>
          <Textarea id={`health-${field}`} rows={3} maxLength={HEALTH_TEXT_LIMIT} value={draft[field]} readOnly={busy}
            onChange={event => set(field, multiLine(event.target.value).slice(0, HEALTH_TEXT_LIMIT))}
            aria-invalid={tooLong === field && error ? true : undefined}
            aria-describedby={describedBy(otherId(field), `health-${field}-hint`, tooLong === field && error && 'health-error')} />
          {otherLine(field)}
        </Field>)}
      </fieldset>}
      {/* Read out at the heading where it stands there too. */}
      {said && <Problem id="health-error" alert={news.allergy === null}>{said}</Problem>}
      {/* Enter held down would save over what was not read yet. */}
      <Button id="health-save" type="submit" variant="primary" className="self-start" loading={busy || refused?.reading} disabled={busy || !changed}
        onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault() }}>{busy ? 'Saving…' : 'Save health information'}</Button>
    </form>}
    {/* Not after a save made somewhere else meanwhile: the old answers no longer count then. Each question is its own dialog, so that it is read out. */}
    {asking && asks(asking.field) && <Modal key={asking.field} open size="sm" onClose={() => { if (!tooSoon()) goBack(asking.field) }} title={OLD_TEXTS[asking.field].ask}
      describedBy={describedBy(asking.field === 'allergies' && old('allergies') === null && 'health-ask-old', 'health-ask-gone')}
      footer={<><Button onClick={event => {
        if (event.detail > 1 || (event.detail > 0 && tooSoon())) return
        void save([...asking.answered, asking.field])
      }}>{OLD_TEXTS[asking.field].yes}</Button>
        <Button variant="primary" onClick={event => { if (event.detail === 0 || !tooSoon()) goBack(asking.field) }}>Go back</Button></>}>
      {/* One that fits stood only in the box, which is empty now. */}
      {asking.field === 'allergies' && old('allergies') === null
        && <p id="health-ask-old" className="m-0 mb-3 text-body [overflow-wrap:anywhere] whitespace-pre-wrap text-ink">Your old Health ID has “{oldAllergy}”.</p>}
      <p id="health-ask-gone" className="m-0 text-body text-ink">{OLD_TEXTS[asking.field].gone}</p>
    </Modal>}
    {children}
  </ProfileSection>
}
