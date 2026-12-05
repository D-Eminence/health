import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { Pencil, Upload } from 'lucide-react'
import { Button, Card, DescriptionList, Field, Input } from '../../kasuwa/ui'
import { Switch } from '../../kasuwa/interactive'
import type { AdminActor } from '../api'
import { Page, Refresh, Table } from '../ui'
import { partnerAdminApi } from './api'
import type { ImportAnswer, PartnerSettings } from './types'
import { canLedger, canManage, FormCheck, FormDialog, HubView, money, moment, useHubResource, useWriteKey } from './ui'

/**
 * The hub's settings (contract section 10, functions 62 and 63; If-Match its version) and, once, bringing in the
 * earlier hub's records (function 66, section 15): the file the import script wrote, sent as it is. Loading it needs
 * both `platform.partner.ledger` and `platform.partner.manage`.
 */

export function PartnerSettingsPage({ actor }: { actor: AdminActor }) {
  const resource = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.settings(signal), []), 'The settings could not be loaded.')
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const manage = canManage(actor)

  return <Page eyebrow="Partners" title="Partner Hub settings" description="How the Partner Hub names itself, where partners write to, and whether they must accept the agreement."
    action={<>
      <Refresh onClick={resource.reload} disabled={resource.loading} />
      {manage && resource.data ? <Button variant="primary" icon={Pencil} onClick={() => setEditing(true)}>Edit settings</Button> : null}
    </>}>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <HubView resource={resource}>{value => <Card className="p-4 sm:p-5">
      <DescriptionList items={[
        ['Name partners see', value.organizationName], ['Support email', value.supportEmail], ['Currency', value.currency === 'NGN' ? 'Naira' : value.currency],
        ['Agreement', value.agreementRequired ? 'Partners must accept it before they use the hub' : 'Not asked for'],
        ['Last changed', moment(value.updatedAt)],
      ]} />
    </Card>}</HubView>
    {editing && resource.data && <SettingsDialog settings={resource.data} onClose={() => setEditing(false)}
      onSaved={() => { setEditing(false); setNotice('The settings are saved.'); resource.reload() }} />}
    {manage && canLedger(actor) && !resource.closed ? <ImportSection /> : null}
  </Page>
}

function SettingsDialog({ settings, onClose, onSaved }: { settings: PartnerSettings; onClose: () => void; onSaved: () => void }) {
  const writeKey = useWriteKey()
  const [name, setName] = useState(settings.organizationName)
  const [email, setEmail] = useState(settings.supportEmail)
  const [required, setRequired] = useState(settings.agreementRequired)
  async function save() {
    await partnerAdminApi.updateSettings(settings, { organizationName: name.trim(), supportEmail: email.trim(), agreementRequired: required },
      { key: writeKey.key() })
    writeKey.done()
    onSaved()
  }
  return <FormDialog title="Edit settings" submitLabel="Save settings" onClose={onClose} onSubmit={save}
    fallback="The settings could not be saved. Try again.">{fields => <>
    <Field label="Name partners see" htmlFor="settings-name" error={fields.organizationName}>
      <Input id="settings-name" required maxLength={200} value={name} onChange={event => setName(event.target.value)} /></Field>
    <Field label="Support email" htmlFor="settings-email" error={fields.supportEmail}>
      <Input id="settings-email" type="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></Field>
    <Switch checked={required} onChange={setRequired} label="Partners must accept the agreement"
      description="Turned off, partners use the hub without accepting it. Leave it on unless Health ID’s lawyers say otherwise." />
  </>}</FormDialog>
}

/** The file the import script writes (section 15.2), as much of it as this page reads. */
interface ImportFile {
  documentSha256: string
  document: { format: string; exportedAt?: string } & Record<string, unknown>
}
const IMPORT_LIMIT_BYTES = 1_048_576
const IMPORT_PARTS = ['categories', 'services', 'members', 'leads', 'rules', 'transactions', 'commissions', 'adjustments', 'payments',
  'allocations', 'events'] as const
const PART_WORDS: Readonly<Record<(typeof IMPORT_PARTS)[number], string>> = {
  categories: 'Kinds of facility', services: 'Services', members: 'Partners', leads: 'Facilities', rules: 'Rates', transactions: 'Sales',
  commissions: 'Commissions', adjustments: 'Adjustments', payments: 'Payments', allocations: 'Payment lines', events: 'Activity',
}

/** Reads the chosen file; null with words when it is not the import script's file. */
function readImport(text: string, size: number): { file: ImportFile } | { problem: string } {
  if (size > IMPORT_LIMIT_BYTES) return { problem: 'The file is larger than 1 MB, so it can’t be loaded here. Ask the owner.' }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return { problem: 'This is not the import script’s file. Choose the file it wrote.' } }
  const value = parsed as Partial<ImportFile> | null
  if (!value || typeof value.documentSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.documentSha256)
    || typeof value.document !== 'object' || value.document === null || value.document.format !== 'hid-partner-hub-import/1') {
    return { problem: 'This is not the import script’s file. Choose the file it wrote.' }
  }
  return { file: value as ImportFile }
}

function ImportSection() {
  const writeKey = useWriteKey()
  const [file, setFile] = useState<ImportFile | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [answer, setAnswer] = useState<ImportAnswer | null>(null)
  const count = (part: string) => Array.isArray(file?.document[part]) ? (file.document[part] as unknown[]).length : 0
  const names = new Map(((file?.document.members ?? []) as { id?: string; fullName?: string }[])
    .flatMap(member => member.id ? [[member.id, member.fullName || 'A partner'] as const] : []))

  async function choose(chosen: File | undefined) {
    setFile(null); setProblem(null); setAnswer(null)
    if (!chosen) return
    const read = readImport(await chosen.text(), chosen.size)
    if ('problem' in read) setProblem(read.problem); else { setFile(read.file); writeKey.done() }
  }

  async function load() {
    if (!file) throw new FormCheck('Choose the file first.')
    setAnswer(await partnerAdminApi.importHub({ documentSha256: file.documentSha256, document: file.document }, { key: writeKey.key() }))
    writeKey.done()
    setConfirming(false)
  }

  return <section aria-labelledby="partner-import-title" className="admin-panel flex flex-col gap-3">
    <div className="admin-panel-head"><div><h2 id="partner-import-title">Bring in the earlier hub’s records</h2>
      <p>Once only, before any real partner exists: the file the import script wrote, exactly as it wrote it.</p></div></div>
    <Field label="Import file" htmlFor="partner-import-file">
      <input id="partner-import-file" type="file" accept="application/json,.json" className="text-sm"
        onChange={event => void choose(event.target.files?.[0])} />
    </Field>
    {problem && <p role="alert" className="m-0 text-sm text-danger-ink">{problem}</p>}
    {file && !answer && <>
      <p className="m-0 text-sm text-ink-2">The file holds:</p>
      <ul className="m-0 grid gap-1 pl-5 text-sm sm:grid-cols-2">{IMPORT_PARTS.map(part => <li key={part}>{PART_WORDS[part]}: {count(part)}</li>)}</ul>
      <Button variant="primary" icon={Upload} className="self-start" onClick={() => setConfirming(true)}>Load these records</Button>
    </>}
    {answer && <div className="flex flex-col gap-3">
      <p role="status" className="admin-success m-0">The earlier hub’s records are in. Check each partner’s totals against the earlier hub.</p>
      <ul className="m-0 grid gap-1 pl-5 text-sm sm:grid-cols-2">{IMPORT_PARTS.map(part => <li key={part}>{PART_WORDS[part]}: {answer.imported[part]}</li>)}</ul>
      {answer.agentsUnderInactiveMaster.length > 0 && <div className="flex flex-col gap-1 text-sm">
        <p className="m-0 font-medium text-ink">Move these field agents first: their master partner is not active, so they can’t sign in or be invited.</p>
        <ul className="m-0 pl-5">{answer.agentsUnderInactiveMaster.map(id => <li key={id}>
          <Link to={`/admin/partners/members/${encodeURIComponent(id)}`}>{names.get(id) ?? 'A field agent'}</Link></li>)}</ul>
      </div>}
      <Table headings={['Partner', 'Facilities', 'Earned', 'Paid', 'Still to pay']}>
        {answer.totals.map(row => <tr key={row.memberId}>
          <td><Link to={`/admin/partners/members/${encodeURIComponent(row.memberId)}`}>{names.get(row.memberId) ?? 'A partner'}</Link></td>
          <td>{row.facilities}<small>{row.onboarded} onboarded</small></td>
          <td>{money(row.earnedKobo)}</td><td>{money(row.paidKobo)}</td><td>{money(row.outstandingKobo)}</td>
        </tr>)}
      </Table>
    </div>}
    {confirming && <FormDialog title="Load the earlier hub’s records?" submitLabel="Load records" size="sm" onClose={() => setConfirming(false)}
      onSubmit={load} fallback="The records could not be loaded. Nothing was changed. Try again.">{() =>
      <p className="m-0 text-sm text-ink-2">Everything in the file is loaded together, or nothing is. It can only be done once. Partners are not invited:
        resend each one’s invitation afterwards.</p>}
    </FormDialog>}
  </section>
}
