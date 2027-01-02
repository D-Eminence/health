import { useState } from 'react'
import { Mail } from 'lucide-react'
import { supportHref, SUPPORT_EMAIL } from '../supportContact'
import { Button, Card, SectionHeader, cx } from '../kasuwa/ui'

const KINDS = [
  { value: 'feedback', label: 'Feedback', subject: 'Feedback on Health ID' },
  { value: 'complaint', label: 'Complaint', subject: 'Complaint about Health ID' },
  { value: 'review', label: 'Review', subject: 'My review of Health ID' },
] as const
type Kind = typeof KINDS[number]['value']

/**
 * Feedback and complaints (Patient ID review, 2026-11-28): a small part of the profile that sends the patient's
 * feedback, complaint or review to Health ID's customer care email, from their own email app. The email starts with its
 * subject and a short outline; nothing about the patient is put in it (no Health ID in an address), so it says only what
 * they write.
 */
export function FeedbackCard() {
  const [kind, setKind] = useState<Kind>('feedback')
  const chosen = KINDS.find(item => item.value === kind) ?? KINDS[0]
  const contact = supportHref()
  const href = contact.startsWith('mailto:')
    ? `${contact.split('?')[0]}?subject=${encodeURIComponent(chosen.subject)}&body=${encodeURIComponent('What happened, or what you’d like to tell us:\n\n\nWhen it happened (if it’s about something that happened):\n')}`
    : contact
  const address = contact.startsWith('mailto:') ? contact.slice('mailto:'.length).split('?')[0] : SUPPORT_EMAIL

  return <section aria-labelledby="profile-feedback" className="flex flex-col gap-3">
    <SectionHeader id="profile-feedback" title="Feedback and complaints" />
    <Card className="flex flex-col gap-4 p-5">
      <p className="m-0 text-body text-ink-2">Tell our customer care team what went well, what went wrong, or what we should change. We reply by email.</p>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-[0.8125rem] font-medium text-ink-2">What are you sending?</legend>
        <div className="flex flex-wrap gap-2">
          {KINDS.map(item => <label key={item.value} className={cx('inline-flex min-h-11 cursor-pointer items-center rounded-full px-4 text-sm font-medium ring-1 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand',
            kind === item.value ? 'bg-brand-soft text-brand-ink ring-brand-line' : 'bg-surface text-ink-2 ring-line-strong hover:bg-tray')}>
            <input type="radio" name="feedback-kind" value={item.value} checked={kind === item.value} onChange={() => setKind(item.value)} className="sr-only" />
            {item.label}</label>)}
        </div>
      </fieldset>
      <div className="flex flex-col items-start gap-1.5">
        <Button href={href} variant="primary" icon={Mail}>Email customer care</Button>
        <p className="m-0 text-caption text-ink-3 [overflow-wrap:anywhere]">Opens your email app, addressed to {address}.</p>
      </div>
    </Card>
  </section>
}
