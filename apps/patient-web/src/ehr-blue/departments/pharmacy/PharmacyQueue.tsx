import { Fragment, type ReactNode } from 'react'
import { ChevronRight, TriangleAlert } from 'lucide-react'
import { formatDate, formatTimeOrDateTime } from '@hid/ui/display'
import { Badge, cx, type Tone } from '../../../kasuwa/ui'
import type { PharmacyWorkItem } from '../../../staff/api'
import { isUrgent, PriorityBadge, QueuePatient } from '../parts/WorkQueue'
import { DrugTile } from './DrugTile'
import { drugOf, FORM_WORD } from './drugForm'
import {
  CONTACT_PATIENT, DOSE_MISSING, doseText, durationText, isWithdrawn, statusWord, stepText, type ChangedAfterNotice, type PharmacyStatus,
} from './pharmacyText'

/*
 * The pharmacy queue as large cards, one per prescription, made for a counter tablet and a phone. Each card leads with
 * the drug (its form drawn, its name large, strength and form under it), then the dose and how often with units (and how
 * long, when the prescriber said), then who it is for, smaller. A stat, as soon as possible or urgent prescription says
 * so beside its status. The whole card is one button that opens the picking view; its name is the medicine as
 * prescribed, and the rest of the card describes it.
 */

export interface PharmacyCardProps {
  readonly item: PharmacyWorkItem
  readonly buttonId: string
  readonly status: PharmacyStatus
  readonly tone: Tone
  /**
   * The dose or how often is missing on work not yet dispensed: "Can't dispense: dose missing". Only then is "Dose not
   * recorded" drawn as a warning: no dose and no unit (a cream, "as directed") is complete.
   */
  readonly missing: boolean
  readonly patientFallback: string
  /** When it was accepted, as the record says it: shown on hover; the card says how long it has waited. */
  readonly when: string
  /** Under the card, outside its button: what was said about it, where it came from. */
  readonly below?: ReactNode
  /** Beside the status: the bill (Paid, Unpaid ₦x) and stock (Out of stock), in words with an icon. */
  readonly badges?: ReactNode
  readonly onOpen: () => void
}

export function PharmacyCard({ item, buttonId, status, tone, missing, patientFallback, when, below, badges, onOpen }: PharmacyCardProps) {
  const { form, name, strength } = drugOf(item)
  const dose = doseText(item)
  const duration = durationText(item)
  const detailId = `${buttonId}-detail`
  // Withdrawn by the prescribing team before it was dispensed (0133): it waits no more. Why is said under the card.
  const withdrawn = isWithdrawn(item)
  // Received or accepted by a pharmacist (ORD-4), beside the status; nothing when the backend sends no step.
  const step = stepText(item)
  return (
    <li className={cx('@container flex min-w-0 flex-col overflow-hidden rounded-2xl bg-surface shadow-[var(--shadow-card)] ring-1',
      missing ? 'ring-warn/60' : 'ring-line')}>
      <button type="button" id={buttonId} onClick={onOpen} aria-label={item.medication.display} aria-describedby={detailId}
        className="flex w-full flex-1 cursor-pointer items-start gap-4 border-0 bg-transparent p-4 text-left text-ink transition-colors hover:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring-color)] @sm:p-5">
        <DrugTile form={form} />
        <span id={detailId} className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge size="sm" tone={tone}>{statusWord(status)}</Badge>
            {step ? <Badge size="sm" tone="neutral">{step}</Badge> : null}
            {isUrgent(item.priority) ? <PriorityBadge priority={item.priority} /> : null}
            {missing ? <span className="inline-flex items-center gap-1 rounded-md bg-warn-soft px-2 py-0.5 text-[12px] font-semibold text-warn-ink">
              <TriangleAlert className="size-3.5" aria-hidden />{DOSE_MISSING}</span> : null}
            {badges}
          </span>
          <span className="text-[19px] font-semibold leading-tight text-ink break-words @sm:text-[21px]"><Breakable text={name} /></span>
          <span className="text-[14px] text-ink-2">{[strength, FORM_WORD[form]].filter(Boolean).join(' · ')}</span>
          <span className="mt-1 text-[15px] font-medium text-ink tabular break-words">
            {dose ?? <span className={missing ? 'text-warn-ink' : 'text-ink-2'}>Dose not recorded</span>}
            <span className="text-ink-3"> · </span>
            {item.frequency?.trim() || <span className="text-warn-ink">How often not recorded</span>}
            {duration ? <><span className="text-ink-3"> · </span>for {duration}</> : null}
          </span>
          {item.instructions ? <span className="text-[13px] text-ink-2 break-words">{item.instructions}</span> : null}
          <span className="mt-2 flex flex-wrap items-end justify-between gap-x-3 gap-y-1 border-t border-line pt-2 text-[13px]">
            <span className="min-w-0"><span className="sr-only">For </span><QueuePatient patient={item.patient} fallback={patientFallback} /></span>
            <span className="text-ink-3 tabular" title={`Accepted ${when}`}>{item.dispensing || withdrawn ? `Accepted ${formatTimeOrDateTime(item.acceptedAt)}` : waitingText(item.acceptedAt)}</span>
          </span>
        </span>
        <ChevronRight className="mt-1 hidden size-5 shrink-0 text-ink-3 @sm:block" aria-hidden />
      </button>
      {below ? <div className="flex flex-col gap-2 border-t border-line px-4 py-3 @sm:px-5">{below}</div> : null}
    </li>
  )
}

/**
 * Under a dispensed card, a change the prescribing team made afterwards (Q132 A): in amber, as a caution, with when it
 * was made and the next step. The card keeps its place and its status; there is no Dismiss or Seen.
 */
export function ChangedAfterLine({ notice }: { readonly notice: ChangedAfterNotice }) {
  return (
    <p className="m-0 flex items-start gap-1.5 text-[13px] text-warn-ink break-words">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0"><strong className="font-semibold">{notice.text}</strong>
        <span className="block text-ink-2">{[notice.when ? `${notice.when}.` : '', CONTACT_PATIENT].filter(Boolean).join(' ')}</span></span>
    </p>
  )
}

/**
 * How long a prescription has waited, as a sentence: "Waiting 25 min", "Waiting 2 days", "Waiting since 8 Oct";
 * "Just accepted" in its first minute. Never "Waiting yesterday" or "Waiting 8 Oct".
 */
export function waitingText(acceptedAt: string, now = Date.now()): string {
  const at = Date.parse(acceptedAt)
  if (Number.isNaN(at)) return ''
  // How long, not when: minutes, hours, then whole days for a week; after that the day it was accepted, said by the
  // shared Lagos date helper.
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return 'Just accepted'
  if (seconds < 3600) return `Waiting ${Math.round(seconds / 60)} min`
  if (seconds < 86_400) return `Waiting ${Math.round(seconds / 3600)} h`
  if (seconds < 604_800) {
    const days = Math.round(seconds / 86_400)
    return `Waiting ${days} day${days === 1 ? '' : 's'}`
  }
  return `Waiting since ${formatDate(at)}`
}

/** The cards: one column on a phone, two on a counter tablet, three on a wide screen. */
export function PharmacyCards({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <ul aria-label={label} className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">{children}</ul>
}

/** A drug name that may wrap after a slash ("Artemether/ Lumefantrine"), never in the middle of a word. */
export function Breakable({ text }: { readonly text: string }) {
  const parts = text.split('/')
  return <>{parts.map((part, index) => <Fragment key={index}>{index > 0 ? <>/<wbr /></> : null}{part}</Fragment>)}</>
}
