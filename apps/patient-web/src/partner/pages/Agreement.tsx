import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { isHidApiError } from '@hid/http'
import { useDocumentTitle } from '../../authSteps'
import { Alert, Button, Card, EmptyState } from '../../kasuwa/ui'
import { LoadingRows } from '../../kasuwa/parts'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { AgreementText } from '../AgreementText'
import { usePartner, usePartnerSession } from '../session'
import { day, PartnerPage, usePartnerRead, useWriteKey } from '../ui'
import { partnerProblem } from '../words'

/**
 * The partner agreement (contract sections 9 and 13): the current version's text, and Accept, which sends its version
 * and `bodySha256` so only the text read is accepted. Until it is accepted every other page of the hub is closed (428),
 * so the hub opens here. Decline signs out. While no version is active (v1.0 is seeded inactive until the owner
 * activates an approved one), it says so and nothing can be accepted yet.
 */
export function AgreementPage() {
  useDocumentTitle(`Partner agreement · ${PARTNER_PRODUCT_NAME}`)
  const { me, reload } = usePartner()
  const { signOut } = usePartnerSession()
  const navigate = useNavigate()
  const load = useCallback(() => partnerApi.agreement(), [])
  const agreement = usePartnerRead(load, 'the agreement')
  const writeKey = useWriteKey()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const required = me.agreement.required
  const noneYet = me.agreement.reason === 'NO_ACTIVE_AGREEMENT'
    || (isHidApiError(agreement.failure) && agreement.failure.code === 'NO_ACTIVE_AGREEMENT')

  async function accept() {
    if (!agreement.data || busy) return
    setBusy(true); setProblem(null)
    try {
      await partnerApi.acceptAgreement(agreement.data, writeKey.key())
      writeKey.done()
      await reload()
      navigate('/', { replace: true })
    } catch (caught) {
      // A new version, or text that is no longer the version's: show the current text again.
      if (isHidApiError(caught) && ['AGREEMENT_NOT_CURRENT', 'AGREEMENT_HASH_MISMATCH'].includes(caught.code)) {
        writeKey.done()
        agreement.reload()
      }
      if (isHidApiError(caught) && caught.code === 'AGREEMENT_ALREADY_ACCEPTED') {
        writeKey.done()
        await reload()
        navigate('/', { replace: true })
        return
      }
      setProblem(partnerProblem(caught, 'We couldn’t record your acceptance. Try again.'))
    } finally { setBusy(false) }
  }

  if (noneYet) {
    return <PartnerPage title="Partner agreement">
      <Card><EmptyState title="No agreement is ready yet" description="Health ID will email you when the partner agreement is ready to accept."
        action={<Button onClick={() => void signOut()}>Sign out</Button>} /></Card>
    </PartnerPage>
  }

  const text = agreement.data
  const accepted = !required && me.agreement.acceptedVersion !== null
  return <PartnerPage title="Partner agreement"
    description={required ? 'Read the agreement and accept it to open the Partner Hub.' : undefined}>
    {accepted && <Alert intent="success" size="sm">You accepted version {me.agreement.acceptedVersion} of the agreement.</Alert>}
    {agreement.loading && !text ? <LoadingRows label="Loading the agreement" />
      : agreement.error && !text ? <Alert intent="error" title="Couldn’t load the agreement"
        action={<div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={agreement.reload}>Try again</Button>
          {/* While it is required this page is the whole hub, with no other way out: Sign out stays offered. */}
          {required && <Button size="sm" onClick={() => void signOut()}>Sign out</Button>}
        </div>}>{agreement.error}</Alert>
        : text ? <Card className="flex flex-col gap-4 p-5 sm:p-6">
          <div>
            <h2 className="m-0 text-title-2 text-ink">{text.title}</h2>
            <p className="m-0 mt-1 text-[13px] text-ink-3">Version {text.version} · In effect from {day(text.effectiveOn)}</p>
          </div>
          <AgreementText markdown={text.bodyMarkdown} />
        </Card> : null}
    {problem && <Alert intent="error" size="sm">{problem}</Alert>}
    {required && text && <div className="flex flex-wrap justify-end gap-2">
      <Button onClick={() => void signOut()} disabled={busy}>Decline and sign out</Button>
      <Button variant="primary" loading={busy} disabled={busy} onClick={() => void accept()}>Accept the agreement</Button>
    </div>}
  </PartnerPage>
}
