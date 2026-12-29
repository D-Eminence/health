import { formatDateTime } from '@hid/ui/display'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { isHidApiError, plainErrorText } from '@hid/http'
import { useSession } from '../session'
import { describedBy } from '../authSteps'
import type { ImportedHealthProfile } from '../importedRecords'
import {
  BLOOD_GROUPS, EDGE_BODY_MAX_BYTES, GENOTYPES, HEALTH_FIELDS, HEALTH_TEXT_FIELDS, HEALTH_TEXT_LIMIT, HISTORY_FIELDS, bloodGroupOf, genotypeOf,
  jsonBodyBytes, multiLine, sentText, type BloodGroup, type Genotype, type HealthFields, type HealthProfile, type HealthTextField,
  type HistoryField, type HistoryFields,
} from '../profileParity'
import { useActionFocus, useRetryFocus } from './actionFocus'
import { ItemName } from '../ItemName'
import { useShownOnceServed, type ProfileResource } from './ProfileCoverage'
import { ProfileSection } from './ProfileSection'
import { Button, Field, Select, Textarea } from '../kasuwa/ui'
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

/** After a save refused as changed elsewhere: the latest saved, with each answer the patient changed kept as they typed it. */
function keepChanges(draft: Draft, before: Draft, latest: Draft): Draft {
  const merged = { ...latest } as Record<keyof Draft, string>
  for (const field of Object.keys(draft) as Array<keyof Draft>) if (draft[field] !== before[field]) merged[field] = draft[field]
  return merged as unknown as Draft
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

const historyDraft = (history: HistoryFields | null | undefined) =>
  Object.fromEntries(HISTORY_FIELDS.map(field => [field, history?.[field] ?? ''])) as Record<HistoryField, string>

const draftOf = (saved: HealthFields): Draft => ({
  bloodGroup: saved.bloodGroup ?? '', genotype: saved.genotype ?? '', allergies: saved.allergies ?? '',
  currentMedications: saved.currentMedications ?? '', chronicConditions: saved.chronicConditions ?? '', medicalNotes: saved.medicalNotes ?? '',
  ...historyDraft('history' in saved ? (saved as HealthProfile).history : null),
})

const imported = (text: string | undefined) => multiLine(text ?? '').slice(0, HEALTH_TEXT_LIMIT)
/** What of an old answer doesn't fit in its box: hid-1.0 had no limit. */
const restOf = (text: string | undefined) => multiLine(text ?? '').slice(HEALTH_TEXT_LIMIT).trim()
const OLD_TEXTS = { allergies: 'allergies', currentMedications: 'current_medications', chronicConditions: 'chronic_conditions', medicalNotes: 'medical_notes' } as const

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

const sameFields = (a: HealthFields, b: HealthFields) => HEALTH_FIELDS.every(field => a[field] === b[field])
/** The history is compared only where it is served. */
const sameHistory = (draft: Draft, history: HistoryFields | null) =>
  history === null || HISTORY_FIELDS.every(field => sentText(draft[field]) === history[field])

/** Where the form starts: what the patient saved, or, until they first save, what they kept in hid-1.0. */
const startOf = (saved: HealthProfile, fromHid1: ImportedHealthProfile | null): Draft =>
  neverSaved(saved) && fromHid1 ? draftFromImported(fromHid1) : draftOf(saved)

const CONFLICT = 'Your health information was changed somewhere else, so this wasn’t saved. '
  + 'The latest is shown, and your changes are kept. Check them, then save again.'
const TOO_LONG = 'This is too long to save. Shorten the longer answers, then save again.'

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
  // A save refused as changed elsewhere: the next reading keeps what the patient changed (HE-07).
  const [keepDraft, setKeepDraft] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfter = useActionFocus()
  const retryFocus = useRetryFocus(heading)

  // A new reading, or the hid-1.0 details arriving, starts the form again where it starts, unless the patient has
  // changed it meanwhile and it was not saved somewhere else.
  const [basis, setBasis] = useState({ saved, fromHid1 })
  if (saved !== basis.saved || fromHid1 !== basis.fromHid1) {
    const before = basis.saved === null ? null : startOf(basis.saved, basis.fromHid1)
    const untouched = draft === null || before === null || (sameFields(fieldsOf(draft), fieldsOf(before)) && HISTORY_FIELDS.every(field => draft[field] === before[field]))
    setBasis({ saved, fromHid1 })
    if (saved && keepDraft && draft && before) { setKeepDraft(false); setDraft(keepChanges(draft, before, startOf(saved, fromHid1))) }
    else if (saved && (untouched || saved.rowVersion !== basis.saved?.rowVersion)) setDraft(startOf(saved, fromHid1))
  }

  const seeded = saved !== null && neverSaved(saved) && fromHid1 !== null
  // A form started from hid-1.0 can be saved as it stands, even emptied: that is how the patient says "none".
  const history = saved?.history ?? null
  const changed = saved !== null && draft !== null && (seeded || !sameFields(fieldsOf(draft), saved) || !sameHistory(draft, history))
  const set = <K extends keyof Draft>(field: K, value: Draft[K]) => {
    setDraft(current => current ? { ...current, [field]: value } : current)
    setNotice(null)
    if (field === tooLong) setTooLong(null)
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!saved || !draft || busy || !changed) return
    const body = { ...fieldsOf(draft), ...(history ? historyOf(draft) : {}), expectedVersion: saved.rowVersion }
    // Production's edge refuses a body over 8 KB (EDGE_BODY_MAX_BYTES): long texts in a script of several bytes a
    // character can pass it, so such a save is not sent.
    if (jsonBodyBytes(body) > EDGE_BODY_MAX_BYTES) {
      // The longest answer is marked and takes focus, so the patient knows which to shorten. Nothing was sent, so
      // focus moves now, from the Save button it is on.
      const longest = longestText(draft, history !== null)
      setError(TOO_LONG); setNotice(null); setTooLong(longest)
      document.getElementById(`health-${longest}`)?.focus()
      return
    }
    setBusy(true); setError(null); setNotice(null); setTooLong(null)
    try {
      resource.replace(await api.saveHealthProfile(body))
      setNotice('Health information saved.')
      focusAfter(() => heading.current)
    } catch (cause) {
      if (isHidApiError(cause) && cause.code === 'VERSION_CONFLICT') {
        setError(CONFLICT); setKeepDraft(true)
        await resource.reload()
        focusAfter(() => heading.current)
        return
      }
      setError(plainErrorText(cause, 'Couldn’t save. Try again.', { statuses: { 400: CHECK_DETAILS, 422: CHECK_DETAILS } }))
      // The error is just above Save, which keeps focus (HE-06): the refusal does not say which answer it is about.
      focusAfter(() => document.getElementById('health-save'))
    } finally { setBusy(false) }
  }

  const when = savedOn(saved?.updatedAt ?? null)
  // A read that failed is said in the heading too: the card's alert is not seen while it is closed.
  return <ProfileSection id="health-information" title="Health information"
    state={resource.error ? 'Could not load' : pending ? 'Loading…' : when ? `Saved ${when}` : null} busy={resource.loading} headingRef={heading}>
    <Hint id="health-hint">{seeded ? 'Filled in from your old Health ID account. Check it, then save to keep it.' : 'Healthcare providers you share with see that you wrote this.'}</Hint>
    {resource.error && <LoadProblem what="your health information" error={resource.error} buttonRef={retryFocus.button}
      onRetry={() => retryFocus.retry(resource.reload)} name={<ItemName>loading your health information</ItemName>} />}
    <Saved>{notice}</Saved>
    {pending && <LoadingRows rows={2} label="Loading your health information" />}
    {saved && draft && <form className="flex flex-col gap-4" onSubmit={event => void save(event)}>
      <div className="grid grid-cols-2 gap-3">
        <Field label={HEALTH_LABELS.bloodGroup} htmlFor="health-bloodGroup">
          <Select id="health-bloodGroup" value={draft.bloodGroup}
            onChange={event => set('bloodGroup', event.target.value as Draft['bloodGroup'])}>
            <option value="">Not stated</option>
            {BLOOD_GROUPS.map(value => <option key={value} value={value}>{value}</option>)}
          </Select>
        </Field>
        <Field label={HEALTH_LABELS.genotype} htmlFor="health-genotype">
          <Select id="health-genotype" value={draft.genotype} onChange={event => set('genotype', event.target.value as Draft['genotype'])}>
            <option value="">Not stated</option>
            {GENOTYPES.map(value => <option key={value} value={value}>{value}</option>)}
          </Select>
        </Field>
      </div>
      {HEALTH_TEXT_FIELDS.map(field => {
        const rest = seeded && restOf(fromHid1.content[OLD_TEXTS[field]])
        return <Field key={field} label={HEALTH_LABELS[field]} htmlFor={`health-${field}`} hintId={`health-${field}-hint`}
          hint={`${TEXT_HINTS[field]} ${LIMIT_HINT}`}>
          <Textarea id={`health-${field}`} rows={3} maxLength={HEALTH_TEXT_LIMIT} value={draft[field]}
            onChange={event => set(field, multiLine(event.target.value).slice(0, HEALTH_TEXT_LIMIT))}
            aria-invalid={tooLong === field && error ? true : undefined}
            aria-describedby={describedBy(`health-${field}-hint`, rest && `health-${field}-rest`, tooLong === field && error && 'health-error')} />
          {rest && <div className="mt-1 text-[13px] text-ink">
            <p id={`health-${field}-rest`} className="m-0">Your old Health ID account has more here than fits. Shorten this so that everything important is in it, then save.</p>
            <details className="mt-1"><summary className="cursor-pointer font-medium">Show what doesn’t fit</summary>
              <p className="m-0 mt-1 max-h-60 overflow-y-auto break-words whitespace-pre-wrap">{rest}</p></details>
          </div>}
        </Field>
      })}
      {history && <fieldset className="m-0 flex flex-col gap-4 border-0 border-t border-line p-0 pt-4">
        <legend className="float-left mb-1 p-0 text-title-3 text-ink">Medical history</legend>
        {HISTORY_FIELDS.map(field => <Field key={field} label={HISTORY_LABELS[field]} htmlFor={`health-${field}`} hintId={`health-${field}-hint`} optional
          hint={`${HISTORY_HINTS[field]} ${LIMIT_HINT}`}>
          <Textarea id={`health-${field}`} rows={3} maxLength={HEALTH_TEXT_LIMIT} value={draft[field]}
            onChange={event => set(field, multiLine(event.target.value).slice(0, HEALTH_TEXT_LIMIT))}
            aria-invalid={tooLong === field && error ? true : undefined}
            aria-describedby={describedBy(`health-${field}-hint`, tooLong === field && error && 'health-error')} />
        </Field>)}
      </fieldset>}
      {error && <Problem id="health-error">{error}</Problem>}
      <Button id="health-save" type="submit" variant="primary" className="self-start" loading={busy} disabled={busy || !changed}>{busy ? 'Saving…' : 'Save health information'}</Button>
    </form>}
    {children}
  </ProfileSection>
}
