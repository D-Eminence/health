import { useCallback, useState } from 'react'
import { Pencil } from 'lucide-react'
import { Button, Card, DescriptionList, Field, Input } from '../../kasuwa/ui'
import { Switch } from '../../kasuwa/interactive'
import type { AdminActor } from '../api'
import { Page, Refresh } from '../ui'
import { partnerAdminApi } from './api'
import type { PartnerSettings } from './types'
import { canManage, FormDialog, HubView, moment, useHubResource, useWriteKey } from './ui'

/**
 * The hub's settings (contract section 10, functions 62 and 63; If-Match its version). There is no import of the
 * earlier hub's records: the owner chose to start fresh (Q-O8 A, 4 Dec), so the hub starts empty.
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
