import { formatDate, formatDateTime, formatTimeOrDateTime } from '@hid/ui/display'
import { useId, type ReactNode, type Ref } from 'react'
import { Clock, Eye, FileText, Lock, Mail, NotebookPen, Stethoscope, Timer, UserRound } from 'lucide-react'
import { Alert, Card, CardHeader, cx, type Icon } from '../kasuwa/ui'
import { cardShareScopeLabel } from '../cardShares'
import { viewCloses, type CardRecordList, type CardRecords, type CardView } from '../cardView'
import { ImportedHistory } from '../ImportedHistory'
import { IMPORTED_HEALTH_FIELDS } from '../importedRecords'
import { HEALTH_FIELDS, withLines } from '../profileParity'
import { PATIENT_ENTRY_KIND_LABELS } from '../api'
import { visitClassLabel, visitStatusLabel } from '../plainLabels'
import { Face, OTHER_ALLERGIES, type CardData } from './SharedCard'
import { HEALTH_LOADING, HEALTH_UNAVAILABLE, printedHealth } from './profileSources'
import logoSrc from '../../../public-web/public/brand/logo.png'

/**
 * The card as a card link shows it (BACKEND-NEEDS.md §2): to the person who opened it with the right code (CardReceiver.tsx),
 * and to the patient in their own preview of it (CardLinkPreview.tsx). Read only: nothing here downloads, prints, changes
 * or sends anything.
 */
const HEALTH_LABELS: Readonly<Record<(typeof HEALTH_FIELDS)[number], string>> = {
  bloodGroup: 'Blood group', genotype: 'Genotype', allergies: 'Allergies', currentMedications: 'Medicines they take now',
  chronicConditions: 'Long-term conditions', medicalNotes: 'Other notes',
}
const IMPORTED_LABELS: Readonly<Record<(typeof IMPORTED_HEALTH_FIELDS)[number], string>> = {
  blood_group: 'Blood group', genotype: 'Genotype', allergies: 'Allergies', current_medications: 'Current medications',
  chronic_conditions: 'Long-term conditions', medical_notes: 'Medical notes',
}
/** After allergies that weren't stated and a part that couldn't be read, so nobody treating the patient from this page takes it for none (clinical wording, approved). */
const NOT_NONE = 'This does not mean there are none.'
const OTHERS = <dd className="m-0 mt-0.5 text-[13px] text-ink-2">{OTHER_ALLERGIES}</dd>
/** After a time, as in the email: the person who opens the card can be anywhere. */
const LAGOS = '(Lagos time)'
/** Under a list the backend cut at its newest 50. */
const NEWEST_ONLY = 'Only the newest 50 are shown.'

function Section({ title, icon, children }: { title: string; icon: Icon; children: ReactNode }) {
  return <Card><CardHeader as="h2" title={title} icon={icon} iconTone="brand" />{children}</Card>
}
/** A line of a section: on its own under the heading, or `below` what is listed. */
const Line = ({ below, children }: { below?: boolean; children: ReactNode }) => <p className={cx('m-0 px-5 pb-4 text-[13px] text-ink-3', !below && 'pt-3.5')}>{children}</p>
const Unread = ({ children }: { children: string }) => <div className="px-5 pt-4 pb-4"><Alert intent="error" size="sm">We couldn’t show {children}. {NOT_NONE}</Alert></div>

/** Until the patient has saved health information here, their own Home card shows what they had entered on their old account: so does the card they send. */
const olderHealth = (records: CardRecords) => records.healthNeverSaved ? records.importedHealthProfile?.content ?? null : null
const FROM_OLD = ', from their old Health ID account'
const OLDER_UNREAD = 'We couldn’t show the health information from their old Health ID account. This does not mean there is none.'

/**
 * What the front of the card prints, by the rules of the patient's own (profileSources.ts printedHealth): where one of
 * the three isn't known the front says so, as a blank card reads as if no allergy is recorded.
 */
function frontOf(view: CardView, records: CardRecords | null, failed: boolean): CardData {
  const unknown = records !== null && ((['bloodGroup', 'genotype', 'allergies'] as const).some(field => records.healthProfileAbsent.includes(field))
    || (records.healthNeverSaved && records.unread.includes('importedHealthProfile')))
  const printed = printedHealth(records && !unknown ? records.healthProfile : null, records && !unknown ? olderHealth(records) ?? undefined : undefined)
  return { name: view.card.fullName, hid: view.card.healthId, verified: view.card.ninVerified, photoUrl: null,
    bloodGroup: printed.bloodGroup, genotype: printed.genotype, allergies: printed.allergies,
    healthNote: failed || unknown ? HEALTH_UNAVAILABLE : records === null ? HEALTH_LOADING : null }
}

/**
 * Blood group, genotype and allergies in full, under the card, as the patient wrote them: the card itself has room for the
 * first allergy only, and someone may treat the patient from this page. That none was stated is said only from a read that
 * worked, and from what was written.
 */
function CardFacts({ records, alone }: { records: CardRecords
  /** A card-only link: no records section says that the older account's part couldn't be read. */
  alone: boolean }) {
  const heading = useId()
  const health = records.healthProfile, older = olderHealth(records)
  const missing = (field: keyof NonNullable<CardRecords['healthProfile']>) => records.healthProfileAbsent.includes(field) ? 'Not available' : 'Not stated'
  const allergies = health?.allergies ?? (records.healthProfileAbsent.includes('allergies') ? 'Not available' : null)
  const row = (label: string, value: string) => <div className="px-4 py-2.5"><dt className="text-[13px] text-ink-3">{label}</dt>
    <dd className="m-0 text-sm font-medium whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{withLines(value)}</dd></div>
  const fact = (label: string, value: string | null | undefined, field: 'bloodGroup' | 'genotype', old: string | undefined) =>
    old ? row(label + FROM_OLD, old) : row(label, value ?? missing(field))
  return <section aria-labelledby={heading} className="overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
    <h2 id={heading} className="sr-only">Blood group, genotype and allergies</h2>
    <dl className="m-0 divide-y divide-line">
      {fact('Blood group', health?.bloodGroup, 'bloodGroup', older?.blood_group)}
      {fact('Genotype', health?.genotype, 'genotype', older?.genotype)}
      {older?.allergies ? row(`Allergies${FROM_OLD}`, older.allergies) : allergies !== null && row('Allergies', allergies)}
    </dl>
    {alone && records.healthNeverSaved && records.unread.includes('importedHealthProfile')
      && <div className="border-t border-line px-4 py-2.5"><Alert intent="error" size="sm">{OLDER_UNREAD}</Alert></div>}
    {allergies === null && !older?.allergies && <p className="m-0 border-t border-line px-4 py-2.5 text-sm font-medium text-ink">Allergies: not stated. {NOT_NONE}</p>}
    <p className="m-0 border-t border-line px-4 py-2.5 text-sm font-medium text-ink">{OTHER_ALLERGIES}</p>
    <p className="m-0 border-t border-line px-4 py-2.5 text-[13px] text-ink-2">Blood group, genotype and allergies were entered by the patient and have not been checked.</p>
  </section>
}

/**
 * The front of the card as the patient's own pages have it, the health facts on it in full, who shared it, what it shows
 * and until when, then (for a card-and-records link) each section, with a plain line where one is empty. The last line
 * names the address it was sent to, so a printout or screenshot says whose view it was. No photo: the backend shares
 * none, so the card shows initials, here and in the patient's preview alike.
 */
export function CardShareView({ view, records, recordsFailed = false, recordsProblem, headingRef, banner, close }: {
  view: CardView; records: CardRecords | null; recordsFailed?: boolean
  /** The patient's preview: what it needs could not be read, said with its own Try again. */
  recordsProblem?: ReactNode
  headingRef?: Ref<HTMLHeadingElement>; banner?: ReactNode
  /** The button that closes the card, in the bar that stays at the top of the page. */
  close?: ReactNode
}) {
  const first = view.sharedBy
  const withRecords = view.scope === 'card_and_records'
  const facts: Array<[string, string, Icon]> = [
    ['Shared by', first, UserRound], ['Access', 'Read only', Lock], ['Shows', cardShareScopeLabel(view.scope), Eye],
    ['Until', `${formatDateTime(view.expiresAt)} ${LAGOS}`, Clock], ['This page closes', `${formatTimeOrDateTime(viewCloses(view))} ${LAGOS}`, Timer], ['Each open', `${first} is told`, Mail],
  ]
  return <div className="min-h-svh bg-canvas">
    <header className="sticky top-0 z-20 border-b border-line bg-surface">
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-3 px-4">
        <img src={logoSrc} alt="Health ID" className="h-6 w-auto" />
        <div className="flex min-w-0 items-center gap-3"><span className="truncate text-[12px] text-ink-3">Read only</span>{close}</div>
      </div>
    </header>
    {banner}
    <main className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 lg:grid-cols-[380px_minmax(0,1fr)] lg:items-start">
      <div className="mx-auto flex w-full max-w-[480px] min-w-0 flex-col gap-4 lg:max-w-none">
        <h1 ref={headingRef} tabIndex={-1} className="m-0 scroll-mt-20 text-title-2 [overflow-wrap:anywhere] text-ink outline-none">{view.card.fullName}’s Health ID card</h1>
        <Face card={frontOf(view, records, recordsFailed || recordsProblem !== undefined)} />
        {recordsProblem !== undefined ? withRecords ? null : recordsProblem
          : recordsFailed ? <Alert intent="error" size="sm">We couldn’t load blood group, genotype and allergies. Close the card and open the link again.</Alert>
          : records ? <CardFacts records={records} alone={!withRecords} />
          : <p role="status" className="m-0 text-sm text-ink-3">Loading blood group, genotype and allergies…</p>}
        <dl className="m-0 grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-line ring-1 ring-line [&>div:last-child:nth-child(odd)]:col-span-2">
          {facts.map(([label, value, I]) => <div key={label} className="bg-surface px-4 py-3">
            <dt className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase"><I className="size-3.5" aria-hidden />{label}</dt>
            <dd className="m-0 mt-1 text-sm font-medium [overflow-wrap:anywhere] text-ink">{value}</dd></div>)}
        </dl>
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        {withRecords && (recordsProblem ? recordsProblem
          : recordsFailed ? <Alert intent="error" size="sm">We couldn’t load the records. Close the card and open the link again.</Alert>
          : !records ? <p role="status" className="m-0 text-sm text-ink-3">Loading records…</p>
          : <><p className="m-0 text-sm text-ink-2">Diagnoses, prescriptions, lab results and vital signs kept by hospitals are not shown here.</p>
            <CardRecordSections records={records} /></>)}
        <p className="m-0 flex gap-1.5 text-[12px] text-ink-3"><Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>Read only. Opened from an email sent to {view.recipientHint}. {first} can see each time this page is opened.</span></p>
        {close && <p className="m-0 text-[12px] text-ink-3">On a shared computer, press Close at the top when you’re done.</p>}
      </div>
    </main>
  </div>
}

function CardRecordSections({ records }: { records: CardRecords }) {
  const health = records.healthProfile
  const imported = records.importedHealthProfile
  const unread = (part: CardRecordList) => records.unread.includes(part)
  return <>
    <Section title="Visits" icon={Stethoscope}>{unread('encounters') ? <Unread>visits</Unread> : records.encounters.length === 0 ? <Line>No visits yet.</Line>
      : <ul className="m-0 list-none divide-y divide-line p-0">{records.encounters.map(visit => <li key={visit.id} className="px-5 py-3">
        {/* Where a hospital's scanned papers are kept, listed among the visits but not one: the day they were added, no status. */}
        <p className="m-0 text-sm font-medium text-ink">{visit.importedPaperRecords === true ? 'Imported paper records' : visitClassLabel(visit.encounterType)}</p>
        <p className="m-0 text-[13px] text-ink-3">{visit.importedPaperRecords === true ? `Added ${formatDate(visit.startedAt)}`
          : [visitStatusLabel(visit.status), formatDate(visit.startedAt)].filter(Boolean).join(' · ')}</p></li>)}</ul>}
      {records.encountersMore && <Line below>{NEWEST_ONLY}</Line>}</Section>
    <Section title="Clinical notes" icon={NotebookPen}>{unread('notes') ? <Unread>clinical notes</Unread> : records.notes.length === 0 ? <Line>No signed notes yet.</Line>
      : <ul className="m-0 list-none divide-y divide-line p-0">{records.notes.map(note => <li key={note.id} className="px-5 py-3">
        <p className="m-0 text-sm font-medium text-ink">{note.title || 'Note'}</p>
        <p className="m-0 text-[13px] text-ink-3">{formatDate(note.signedAt)}</p>
        <p className="m-0 mt-1 text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere] text-ink-2">{note.content}</p></li>)}</ul>}
      {records.notesMore && <Line below>{NEWEST_ONLY}</Line>}</Section>
    {unread('importedRecords') && <Alert intent="error" size="sm">We couldn’t show older records. {NOT_NONE}</Alert>}
    {records.importedRecords.length > 0 && <Card className="p-5"><ImportedHistory records={records.importedRecords} limit={records.limit} />
      {records.importedRecordsMore && <p className="m-0 mt-2 text-[13px] text-ink-3">{NEWEST_ONLY}</p>}</Card>}
    <Section title="Health information they entered" icon={UserRound}>{!health && records.healthProfileAbsent.length === 0 ? <Line>They haven’t entered any.</Line>
      : <dl className="m-0 divide-y divide-line px-5 pb-2">{HEALTH_FIELDS.map(field => <div key={field} className="py-2.5">
        <dt className="text-[13px] text-ink-3">{HEALTH_LABELS[field]}</dt>
        <dd className="m-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{health?.[field]
          ?? (records.healthProfileAbsent.includes(field) ? 'Not available' : field === 'allergies' ? `Not stated. ${NOT_NONE}` : 'Not stated')}</dd>{field === 'allergies' && OTHERS}</div>)}</dl>}</Section>
    {unread('importedHealthProfile') && <Alert intent="error" size="sm">{OLDER_UNREAD}</Alert>}
    {imported && <Section title="From their old Health ID account" icon={FileText}>
      <dl className="m-0 divide-y divide-line px-5 pb-2">{IMPORTED_HEALTH_FIELDS.filter(field => imported.content[field]).map(field => <div key={field} className="py-2.5">
        <dt className="text-[13px] text-ink-3">{IMPORTED_LABELS[field]}</dt>
        <dd className="m-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{withLines(imported.content[field]!)}</dd>{field === 'allergies' && OTHERS}</div>)}</dl></Section>}
    <Section title="Records they added" icon={FileText}>
      <p className="m-0 px-5 pt-3.5 pb-2 text-[13px] text-ink-3">Added by the patient. Not checked by a health worker. Photos and files they added are not shown here.</p>
      {unread('patientEntries') ? <Unread>the records they added</Unread> : records.patientEntries.length === 0 ? <Line below>They haven’t added any.</Line>
        : <ul className="m-0 list-none divide-y divide-line p-0">{records.patientEntries.map(entry => <li key={entry.id} className="px-5 py-3">
          <p className="m-0 text-sm font-medium [overflow-wrap:anywhere] text-ink">{entry.title}</p>
          <p className="m-0 text-[13px] text-ink-3">{[PATIENT_ENTRY_KIND_LABELS[entry.kind], entry.facilityName, formatDate(entry.occurredOn)].filter(Boolean).join(' · ')}</p>
          {entry.notes && <p className="m-0 mt-1 text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere] text-ink-2">{entry.notes}</p>}
        </li>)}</ul>}
      {records.patientEntriesMore && <Line below>{NEWEST_ONLY}</Line>}
    </Section>
  </>
}
