import { describe, expect, it } from 'vitest'
import { BoundaryViolationError, assertEndpointAllowed } from '../boundaries'
import { HID_ENDPOINTS, findEndpoint } from '../registry'
import { BrowserRouteError, assertRegisteredBrowserRequest } from '../browser-routes'

/**
 * The patient sends their Health ID card by email, and whoever has the link opens it with a one-time code emailed to the
 * same address (hid-system PR #375, carried on in #481). The patient's three routes stay under identity/me; everything the
 * person who received it calls is under one gateway prefix, /api/v1/card-share/, so the view cookie can be scoped to it.
 * The link's secret is never in a path: it goes in POST bodies only.
 */
const PATIENT = [
  ['identity.myCardShares', 'GET', '/api/v1/identity/me/card-shares'],
  ['identity.myCardShares', 'POST', '/api/v1/identity/me/card-shares'],
  ['identity.myCardShareEnd', 'POST', '/api/v1/identity/me/card-shares/3f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f/end'],
] as const

const RECEIVER = [
  ['identity.cardShareAvailability', 'GET', '/api/v1/card-share/availability', 'identity'],
  ['identity.cardShareCode', 'POST', '/api/v1/card-share/code', 'identity'],
  ['identity.cardShareVerify', 'POST', '/api/v1/card-share/verify', 'identity'],
  ['identity.cardShareView', 'GET', '/api/v1/card-share/view', 'identity'],
  ['identity.cardShareEndView', 'POST', '/api/v1/card-share/end-view', 'identity'],
  ['identity.cardShareStop', 'POST', '/api/v1/card-share/stop', 'identity'],
  ['ehr.cardShareRecords', 'GET', '/api/v1/card-share/records', 'ehr'],
] as const

describe('sending the card by email, for the patient', () => {
  it.each(PATIENT)('%s %s is proposed, for a signed-in patient, and matched by its path', (name, method, path) => {
    expect(findEndpoint(name)).toMatchObject({ service: 'identity', status: 'proposed', auth: { kind: 'authenticated' } })
    expect(assertRegisteredBrowserRequest(method, path).name).toBe(name)
  })

  it('says the routes answer 404 NOT_FOUND while switched off, and what the patient sends', () => {
    const note = findEndpoint('identity.myCardShares')?.note ?? ''
    expect(note).toContain('PR #481')
    expect(note).toContain('INTERFACE_CONTRACT.md §59')
    expect(note).toContain('404 NOT_FOUND while off')
    expect(note).toContain('Idempotency-Key')
    expect(note).toMatch(/scope: card \| card_and_records/)
    expect(note).toMatch(/duration: 24h \| 7d/)
    // The body the backend's CreateCardShareDto allows, and nothing more: it refuses unknown fields.
    expect(note).toContain('{ email, label?, scope: card | card_and_records, duration: 24h | 7d }')
    expect(note).not.toContain('consentVersion')
  })

  it('names the refusals the backend sends, and when an earlier link to the same address ends', () => {
    const note = findEndpoint('identity.myCardShares')?.note ?? ''
    for (const code of ['VALIDATION_FAILED', 'CARD_SHARE_EMAIL_INVALID', 'CARD_SHARE_OWN_EMAIL', 'CARD_SHARE_DESTINATION_NOT_ALLOWED']) expect(note).toContain(code)
    for (const code of ['CARD_SHARE_DURATION_INVALID', 'CARD_SHARE_SCOPE_INVALID', 'CARD_SHARE_LABEL_INVALID']) expect(note).not.toContain(code)
    expect(note).toContain('ends (replacedId) only once the new link\'s email is accepted')
    expect(note).toContain('delivery pending')
  })
})

describe('opening a card sent by email, for whoever has the link', () => {
  it.each(RECEIVER)('%s %s is proposed, public, and under the one card-share prefix', (name, method, path, service) => {
    expect(findEndpoint(name)).toMatchObject({ service, status: 'proposed', auth: { kind: 'public' } })
    expect(findEndpoint(name)?.path.startsWith('/api/v1/card-share/')).toBe(true)
    expect(assertRegisteredBrowserRequest(method, path).name).toBe(name)
  })

  it('has no photo route: the backend shares no photo', () => {
    expect(findEndpoint('identity.cardSharePhoto')).toBeUndefined()
    expect(() => assertRegisteredBrowserRequest('GET', '/api/v1/card-share/photo', undefined, 'download')).toThrow(BrowserRouteError)
    expect(findEndpoint('identity.cardShareVerify')?.note).toContain('sharedByFirstName')
    expect(findEndpoint('identity.cardShareVerify')?.note).not.toContain('hasPhoto')
  })

  it('stops the emails with the separate stop token at POST stop, and the old stop-emails route is gone', () => {
    const note = findEndpoint('identity.cardShareStop')?.note ?? ''
    expect(note).toContain('{ stopToken }')
    expect(note).toContain('204')
    expect(note.toLowerCase()).not.toContain('turnstile')
    expect(findEndpoint('identity.cardShareStopEmails')).toBeUndefined()
    expect(() => assertRegisteredBrowserRequest('POST', '/api/v1/card-share/stop-emails')).toThrow(BrowserRouteError)
  })

  it('names the records answer\'s health fields as ehr-api sends them', () => {
    expect(findEndpoint('ehr.cardShareRecords')?.note).toContain('{ bloodGroup, genotype, allergies, chronicConditions, medications, notes }')
  })

  it('says which lists of the records answer hold more than they show, and what an older record\'s file carries', () => {
    const note = findEndpoint('ehr.cardShareRecords')?.note ?? ''
    for (const key of ['encountersMore', 'notesMore', 'importedRecordsMore', 'patientEntriesMore', 'importedPaperRecords']) expect(note).toContain(key)
    expect(note).toContain('files { id, fileName, mediaType }')
    expect(note).toContain('current version alone')
  })

  it('says that records they added which were not read are null, not none, and that their files are never in it', () => {
    const note = findEndpoint('ehr.cardShareRecords')?.note ?? ''
    expect(note).toContain('documents always []')
    expect(note).toContain('null, which is not none')
  })

  it('says where the old account’s health information is until they save here, and how large a code request may be', () => {
    expect(findEndpoint('ehr.cardShareRecords')?.note).toContain('healthProfile is null, and importedHealthProfile')
    expect(findEndpoint('identity.cardShareCode')?.note).toContain('at most 4 KB')
  })

  it('says what locks and what ends a link', () => {
    expect(findEndpoint('identity.cardShareVerify')?.note).toContain('15 wrong tries on the link')
  })

  it('says a right code from another browser counts as wrong, and the wait is in the body', () => {
    const verify = findEndpoint('identity.cardShareVerify')?.note ?? ''
    expect(verify).toContain('another browser counts as wrong')
    expect(findEndpoint('identity.cardShareCode')?.note).toContain('CARD_SHARE_CODE_LIMITED { retryAfterSeconds }')
  })

  it('never takes the link\'s secret in a path, and no card-share path has a parameter', () => {
    for (const endpoint of HID_ENDPOINTS.filter(item => item.path.startsWith('/api/v1/card-share/'))) {
      expect(endpoint.path, endpoint.name).not.toContain(':')
    }
    expect(() => assertRegisteredBrowserRequest('GET', '/api/v1/card-share/view/abc')).toThrow(BrowserRouteError)
    expect(() => assertRegisteredBrowserRequest('GET', '/api/v1/identity/shared-cards/k3Jx9QpLm2Vt7RwYz5NcBd8FgHs4Ae6U')).toThrow(BrowserRouteError)
  })

  it('retires the old open read that carried the secret in its path', () => {
    expect(findEndpoint('identity.sharedCard')).toBeUndefined()
  })

  it('says one view per link (X-Card-View), no 401, and the same answer for unknown and ended links', () => {
    const verify = findEndpoint('identity.cardShareVerify')?.note ?? ''
    expect(verify).toContain('viewId')
    expect(findEndpoint('identity.cardShareView')?.note).toContain('X-Card-View')
    // One answer for every way a view ends, its link's own ending included.
    expect(findEndpoint('identity.cardShareView')?.note).toContain('410 CARD_SHARE_VIEW_ENDED')
    for (const name of ['identity.cardShareView', 'identity.cardShareEndView', 'ehr.cardShareRecords']) {
      expect(findEndpoint(name)?.note, name).not.toContain('CARD_SHARE_VIEW_CHANGED')
      expect(findEndpoint(name)?.note, name).not.toContain('CARD_SHARE_ENDED')
    }
    expect(findEndpoint('ehr.cardShareRecords')?.note).toContain('X-Card-View')
    expect(findEndpoint('identity.cardShareCode')?.note).toContain('410 CARD_SHARE_ENDED')
    expect(findEndpoint('identity.cardShareCode')?.note).toContain('card-share-code')
    for (const name of RECEIVER.map(([name]) => name)) expect(findEndpoint(name)?.note, name).toContain('never 401')
  })
})

describe('who may call them', () => {
  const names = [...new Set([...PATIENT.map(([name]) => name), ...RECEIVER.map(([name]) => name)])]

  it('is the patient portal alone', () => {
    for (const name of names) {
      expect(() => assertEndpointAllowed('patient-web', name), name).not.toThrow()
      for (const app of ['staff-web', 'admin-web', 'public-web'] as const) {
        expect(() => assertEndpointAllowed(app, name), `${app}: ${name}`).toThrow(BoundaryViolationError)
      }
    }
  })
})
