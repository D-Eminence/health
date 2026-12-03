import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { lagosDay } from '@hid/ui/display'
import { Button, Field, Input, Select, Textarea } from '../../kasuwa/ui'
import { AgreementText } from '../../partner/AgreementText'
import { MEMBER_TYPE_WORDS } from '../../partner/words'
import type { AdminActor } from '../api'
import { Page, Pager, Refresh, Table, pageNumber, useUrlFilters } from '../ui'
import { partnerAdminApi, PARTNER_PAGE_SIZE } from './api'
import type { AgreementVersion } from './types'
import { canManage, day, FormCheck, FormDialog, HubView, moment, useHubResource, useWriteKey } from './ui'

/**
 * The partner agreement (contract sections 10 and 13, functions 58 to 61): its versions, publishing a new one and
 * activating it, and who accepted which. Nobody gets past the agreement page on earn. until a version is active, and a
 * version that needs accepting again sends every partner back to it.
 */

export function PartnerAgreementsPage({ actor }: { actor: AdminActor }) {
  const versions = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.agreements(signal), []), 'The agreement could not be loaded.')
  const [filters, setFilters] = useUrlFilters(['version', 'page'] as const)
  const page = pageNumber(filters.page)
  const acceptances = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.acceptances({ version: filters.version || undefined, page }, signal),
    [filters.version, page]), 'The acceptances could not be loaded.')
  const [publishing, setPublishing] = useState(false)
  const [activating, setActivating] = useState<AgreementVersion | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const manage = canManage(actor)

  return <Page eyebrow="Partners" title="Partner agreement" description="The agreement partners accept before they use the Partner Hub."
    action={<>
      <Refresh onClick={() => { versions.reload(); acceptances.reload() }} disabled={versions.loading} />
      {manage && !versions.closed ? <Button variant="primary" icon={Plus} onClick={() => setPublishing(true)}>Publish new version</Button> : null}
    </>}>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <HubView resource={versions} empty={value => value.items.length === 0} emptyTitle="No version published yet.">{value => <>
      {!value.currentVersion && <p className="m-0 text-sm text-ink-2">No version is active yet, so no partner can get past the agreement page.</p>}
      <Table headings={['Version', 'Effective', 'Accept again', 'Status', '']}>
        {value.items.map(item => <tr key={item.version}>
          <td><strong>{item.version}</strong><small>{item.title}</small></td>
          <td>{day(item.effectiveOn)}<small>Published {moment(item.publishedAt)}</small></td>
          <td>{item.requiresReacceptance ? 'Every partner accepts it again' : 'No'}</td>
          <td>{item.version === value.currentVersion ? 'Current' : item.isActive ? 'Active' : 'Not active yet'}</td>
          <td>{manage && !item.isActive ? <Button size="sm" onClick={() => setActivating(item)} aria-label={`Activate version ${item.version}`}>Activate</Button> : null}</td>
        </tr>)}
      </Table>
    </>}</HubView>
    {!versions.closed && <section aria-labelledby="partner-acceptances-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="partner-acceptances-title" className="m-0 text-title-3 text-ink">Who accepted</h2>
        <Field label="Version" htmlFor="partner-acceptances-version">
          <Select id="partner-acceptances-version" value={filters.version} onChange={event => setFilters({ version: event.target.value, page: '' })}>
            <option value="">Every version</option>
            {(versions.data?.items ?? []).map(item => <option key={item.version} value={item.version}>{item.version}</option>)}
          </Select>
        </Field>
      </div>
      <HubView resource={acceptances} empty={value => value.items.length === 0} emptyTitle="No partner has accepted yet.">{value => <>
        <Table headings={['Partner', 'Version', 'Accepted']}>
          {value.items.map(row => <tr key={row.id}>
            <td><Link to={`/admin/partners/members/${encodeURIComponent(row.memberId)}`}><strong>{row.memberName}</strong></Link>
              <small>{MEMBER_TYPE_WORDS[row.memberTypeAtAcceptance]}</small></td>
            <td>{row.version}</td><td>{moment(row.acceptedAt)}</td>
          </tr>)}
        </Table>
        <Pager page={value.page} pageSize={value.pageSize || PARTNER_PAGE_SIZE} total={value.total} disabled={acceptances.loading}
          onPage={next => setFilters({ page: next > 1 ? String(next) : '' })} />
      </>}</HubView>
    </section>}
    {publishing && <PublishDialog onClose={() => setPublishing(false)}
      onSaved={text => { setPublishing(false); setNotice(text); versions.reload() }} />}
    {activating && <ActivateDialog version={activating} onClose={() => setActivating(null)}
      onSaved={text => { setActivating(null); setNotice(text); versions.reload() }} />}
  </Page>
}

function PublishDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (text: string) => void }) {
  const writeKey = useWriteKey()
  const [version, setVersion] = useState('')
  const [title, setTitle] = useState('Health ID partner agreement')
  const [effectiveOn, setEffectiveOn] = useState(lagosDay())
  const [body, setBody] = useState('')
  const [again, setAgain] = useState(false)
  const [preview, setPreview] = useState(false)

  async function save() {
    if (!version.trim()) throw new FormCheck('Give the version a number, for example 1.1.', 'version')
    if (!body.trim()) throw new FormCheck('Write the agreement.', 'bodyMarkdown')
    await partnerAdminApi.publishAgreement({ version: version.trim(), title: title.trim(), effectiveOn, bodyMarkdown: body,
      requiresReacceptance: again }, { key: writeKey.key() })
    writeKey.done()
    onSaved(`Version ${version.trim()} is published. Partners see it once you activate it.`)
  }

  return <FormDialog title="Publish a new version" submitLabel="Publish" onClose={onClose} onSubmit={save} size="lg"
    description="A published version is not shown to partners until it is activated. It can’t be changed once published."
    fallback="The version could not be published. Try again.">{fields => <>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Version" htmlFor="agreement-version" error={fields.version} hint="For example 1.1.">
        <Input id="agreement-version" required maxLength={20} value={version} onChange={event => setVersion(event.target.value)} /></Field>
      <Field label="Effective from" htmlFor="agreement-effective" error={fields.effectiveOn}>
        <Input id="agreement-effective" type="date" required value={effectiveOn} onChange={event => setEffectiveOn(event.target.value)} /></Field>
    </div>
    <Field label="Title" htmlFor="agreement-title" error={fields.title}>
      <Input id="agreement-title" required maxLength={200} value={title} onChange={event => setTitle(event.target.value)} /></Field>
    <Field label="The agreement" htmlFor="agreement-body" error={fields.bodyMarkdown}
      hint="Start a heading with #, a list item with -. Partners see it exactly as written.">
      <Textarea id="agreement-body" rows={10} value={body} onChange={event => setBody(event.target.value)} /></Field>
    <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={again} onChange={event => setAgain(event.target.checked)} />
      Every partner must accept this version again</label>
    {body.trim() && <div className="flex flex-col gap-2">
      <Button size="sm" className="self-start" onClick={() => setPreview(value => !value)} aria-expanded={preview}>
        {preview ? 'Hide how partners see it' : 'Show how partners see it'}</Button>
      {preview && <div className="rounded-lg bg-subtle p-4 ring-1 ring-line"><AgreementText markdown={body} /></div>}
    </div>}
  </>}</FormDialog>
}

function ActivateDialog({ version, onClose, onSaved }: { version: AgreementVersion; onClose: () => void; onSaved: (text: string) => void }) {
  const writeKey = useWriteKey()
  async function save() {
    await partnerAdminApi.activateAgreement(version.version, { key: writeKey.key() })
    writeKey.done()
    onSaved(`Version ${version.version} is active.`)
  }
  return <FormDialog title={`Activate version ${version.version}?`} submitLabel="Activate" size="sm" onClose={onClose} onSubmit={save}
    fallback="The version could not be activated. Try again.">{() =>
    <p className="m-0 text-sm text-ink-2">{version.requiresReacceptance
      ? 'Every partner is asked to accept it before they can use the Partner Hub again.'
      : 'Partners who have not accepted an agreement yet are asked to accept this one.'} This can’t be undone.</p>}
  </FormDialog>
}
