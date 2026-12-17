import { describe, expect, it } from 'vitest'
import { APP_BOUNDARIES, APP_ROUTE_GRANTS, BoundaryViolationError, assertEndpointAllowed } from '../boundaries'
import { assertRegisteredBrowserRequest } from '../browser-routes'
import { HID_ENDPOINTS, findEndpoint } from '../registry'

/**
 * The Partner Hub (hid-system EARN-1, docs/PARTNER_HUB_CONTRACT.md merged as hid-system#360): partner-web's routes of
 * contract sections 8 and 9 under service `partners`, and the admin console's routes of section 10 under `admin`. Every
 * id of the contract's section 16 list is registered, proposed until hid-system serves it, but the one-time import
 * (`admin.partnerImport`, POST /imports): the owner chose to start fresh (Q-O8 A, 4 Dec), so no screen sends it.
 * Every id here is fictional.
 */
const MEMBER = 'a1000000-0000-4000-8000-0000000000a1'
const LEAD = 'b2000000-0000-4000-8000-0000000000b2'
const PARTNER = '/api/v1/commercial/partner'
const ADMIN = '/api/v1/admin/partners'

/** Contract sections 8 and 9: [id, method, path, public]. */
const PARTNER_ROUTES: readonly (readonly [string, string, string, boolean?])[] = [
  ['partners.invitationOpen', 'POST', `${PARTNER}/invitations/open`, true],
  ['partners.invitationAccept', 'POST', `${PARTNER}/invitations/accept`, true],
  ['partners.invitationAcceptSignedIn', 'POST', `${PARTNER}/invitations/accept-signed-in`, true],
  ['partners.me', 'GET', `${PARTNER}/me`],
  ['partners.agreement', 'GET', `${PARTNER}/agreement`],
  ['partners.agreementAccept', 'POST', `${PARTNER}/agreement/acceptances`],
  ['partners.overview', 'GET', `${PARTNER}/overview`],
  ['partners.members', 'GET', `${PARTNER}/members`],
  ['partners.member', 'GET', `${PARTNER}/members/:memberId`],
  ['partners.memberInvite', 'POST', `${PARTNER}/members`],
  ['partners.memberUpdate', 'PATCH', `${PARTNER}/members/:memberId`],
  ['partners.memberInvitationResend', 'POST', `${PARTNER}/members/:memberId/invitation`],
  ['partners.leads', 'GET', `${PARTNER}/leads`],
  ['partners.lead', 'GET', `${PARTNER}/leads/:leadId`],
  ['partners.leadCreate', 'POST', `${PARTNER}/leads`],
  ['partners.leadUpdate', 'PATCH', `${PARTNER}/leads/:leadId`],
  ['partners.services', 'GET', `${PARTNER}/services`],
  ['partners.categories', 'GET', `${PARTNER}/categories`],
  ['partners.earnings', 'GET', `${PARTNER}/earnings`],
  ['partners.transactions', 'GET', `${PARTNER}/transactions`],
  ['partners.payments', 'GET', `${PARTNER}/payments`],
  ['partners.payment', 'GET', `${PARTNER}/payments/:paymentId`],
  ['partners.teamPerformance', 'GET', `${PARTNER}/team-performance`],
  ['partners.activity', 'GET', `${PARTNER}/activity`],
  ['partners.report', 'GET', `${PARTNER}/reports/:kind`],
]

/** Contract section 10: [id, method, path, platform code(s)]. */
const ADMIN_ROUTES: readonly (readonly [string, string, string, readonly string[]])[] = [
  ['admin.partnerOverview', 'GET', `${ADMIN}/overview`, ['read']],
  ['admin.partnerMembers', 'GET', `${ADMIN}/members`, ['read']],
  ['admin.partnerMember', 'GET', `${ADMIN}/members/:memberId`, ['read']],
  ['admin.partnerMemberCreate', 'POST', `${ADMIN}/members`, ['manage']],
  ['admin.partnerMemberUpdate', 'PATCH', `${ADMIN}/members/:memberId`, ['manage']],
  ['admin.partnerInvitationResend', 'POST', `${ADMIN}/members/:memberId/invitation`, ['manage']],
  ['admin.partnerServices', 'GET', `${ADMIN}/services`, ['read']],
  ['admin.partnerServiceCreate', 'POST', `${ADMIN}/services`, ['manage']],
  ['admin.partnerServiceUpdate', 'PATCH', `${ADMIN}/services/:serviceId`, ['manage']],
  ['admin.partnerCategories', 'GET', `${ADMIN}/categories`, ['read']],
  ['admin.partnerCategoryCreate', 'POST', `${ADMIN}/categories`, ['manage']],
  ['admin.partnerCategoryUpdate', 'PATCH', `${ADMIN}/categories/:categoryId`, ['manage']],
  ['admin.partnerRules', 'GET', `${ADMIN}/commission-rules`, ['read']],
  ['admin.partnerRuleCreate', 'POST', `${ADMIN}/commission-rules`, ['manage']],
  ['admin.partnerRuleUpdate', 'PATCH', `${ADMIN}/commission-rules/:ruleId`, ['manage']],
  ['admin.partnerRuleRevisions', 'GET', `${ADMIN}/commission-rules/:ruleId/revisions`, ['read']],
  ['admin.partnerLeads', 'GET', `${ADMIN}/leads`, ['read']],
  ['admin.partnerLead', 'GET', `${ADMIN}/leads/:leadId`, ['read']],
  ['admin.partnerLeadCreate', 'POST', `${ADMIN}/leads`, ['manage']],
  ['admin.partnerLeadUpdate', 'PATCH', `${ADMIN}/leads/:leadId`, ['manage']],
  ['admin.partnerLeadLink', 'PUT', `${ADMIN}/leads/:leadId/customer-link`, ['manage']],
  ['admin.partnerLeadUnlink', 'DELETE', `${ADMIN}/leads/:leadId/customer-link`, ['manage']],
  ['admin.partnerCommissionPreview', 'POST', `${ADMIN}/commission-previews`, ['ledger']],
  ['admin.partnerTransactions', 'GET', `${ADMIN}/transactions`, ['read']],
  ['admin.partnerTransactionRecord', 'POST', `${ADMIN}/transactions`, ['ledger']],
  ['admin.partnerCommissions', 'GET', `${ADMIN}/commissions`, ['read']],
  ['admin.partnerAdjustmentRecord', 'POST', `${ADMIN}/commissions/:commissionId/adjustments`, ['ledger']],
  ['admin.partnerPayments', 'GET', `${ADMIN}/payments`, ['read']],
  ['admin.partnerPayment', 'GET', `${ADMIN}/payments/:paymentId`, ['read']],
  ['admin.partnerPaymentRecord', 'POST', `${ADMIN}/payments`, ['ledger']],
  ['admin.partnerPaymentReverse', 'POST', `${ADMIN}/payments/:paymentId/reversal`, ['ledger']],
  ['admin.partnerAgreements', 'GET', `${ADMIN}/agreements`, ['read']],
  ['admin.partnerAgreementPublish', 'POST', `${ADMIN}/agreements`, ['manage']],
  ['admin.partnerAgreementActivate', 'POST', `${ADMIN}/agreements/:version/activate`, ['manage']],
  ['admin.partnerAcceptances', 'GET', `${ADMIN}/acceptances`, ['read']],
  ['admin.partnerSettings', 'GET', `${ADMIN}/settings`, ['read']],
  ['admin.partnerSettingsUpdate', 'PUT', `${ADMIN}/settings`, ['manage']],
  ['admin.partnerActivity', 'GET', `${ADMIN}/activity`, ['read']],
  ['admin.partnerReport', 'GET', `${ADMIN}/reports/:kind`, ['read']],
]

const PARTNER_AUTH = ['auth.staffLogin', 'auth.session', 'auth.refresh', 'auth.logout', 'auth.otpStart', 'auth.otpVerify',
  'auth.otpComplete']

describe('Partner Hub registry (hid-system EARN-1, contract section 16)', () => {
  it('registers the 64 ids of section 16 the screens use, each proposed, with the contract’s path and method', () => {
    expect(PARTNER_ROUTES).toHaveLength(25)
    expect(ADMIN_ROUTES).toHaveLength(39)
    for (const [name, method, path, isPublic] of PARTNER_ROUTES) {
      expect(findEndpoint(name), name).toMatchObject({ service: 'partners', path, methods: [method], status: 'proposed',
        auth: { kind: isPublic ? 'public' : 'authenticated' } })
      expect(findEndpoint(name)?.note, name).toMatch(/not served by hid-system main/)
    }
    for (const [name, method, path, codes] of ADMIN_ROUTES) {
      expect(findEndpoint(name), name).toMatchObject({ service: 'admin', path, methods: [method], status: 'proposed',
        auth: { kind: 'authenticated' }, permissions: { [method]: codes.map(code => `platform.partner.${code}`) } })
      expect(findEndpoint(name)?.note, name).toMatch(/not served by hid-system main/)
    }
    const registered = HID_ENDPOINTS.filter(endpoint => endpoint.service === 'partners' || endpoint.name.startsWith('admin.partner'))
    expect(registered.map(endpoint => endpoint.name).sort())
      .toEqual([...PARTNER_ROUTES, ...ADMIN_ROUTES].map(([name]) => name).sort())
  })

  it('names each admin list’s own filters, as contract 6.4 and section 10 give them', () => {
    const filters = (name: string) => /Filters includeQa \([^)]*\), (.*), page, pageSize;/.exec(findEndpoint(name)?.note ?? '')?.[1]
    // The leads list takes onboardingStatus, categoryId and serviceId, and refuses status (400 VALIDATION_FAILED).
    expect(filters('admin.partnerLeads')).toMatch(/^memberId, onboardingStatus, categoryId, serviceId, q, from, to \(no status/)
    expect(filters('admin.partnerTransactions')).toBe('memberId, leadId, serviceId, q, from, to')
    expect(filters('admin.partnerCommissions')).toBe('memberId, paymentStatus, from, to')
    expect(filters('admin.partnerPayments')).toBe('memberId, q, from, to')
  })

  it('registers no import of the earlier hub (Q-O8 A: start fresh), so a browser cannot send one', () => {
    expect(findEndpoint('admin.partnerImport')).toBeUndefined()
    expect(HID_ENDPOINTS.filter(endpoint => endpoint.path.startsWith(`${ADMIN}/imports`))).toEqual([])
    expect(() => assertRegisteredBrowserRequest('POST', `${ADMIN}/imports`)).toThrow()
  })

  it('says the gate on every partner route but /me, the agreement and its acceptance', () => {
    const free = ['partners.invitationOpen', 'partners.invitationAccept', 'partners.invitationAcceptSignedIn', 'partners.me',
      'partners.agreement', 'partners.agreementAccept']
    for (const [name] of PARTNER_ROUTES) {
      const note = findEndpoint(name)?.note ?? ''
      if (free.includes(name)) expect(note, name).not.toMatch(/PARTNER_AGREEMENT_REQUIRED/)
      else expect(note, name).toMatch(/428 PARTNER_AGREEMENT_REQUIRED/)
      expect(note, name).toMatch(/503 UPSTREAM_UNAVAILABLE/)
    }
  })

  it('declares partner-web: no patient data, auth and partners only', () => {
    expect(APP_BOUNDARIES['partner-web']).toEqual({ app: 'partner-web',
      purpose: 'Health ID partners (aggregators): their facilities, team, earnings and payment history.',
      services: ['auth', 'partners'], handlesPhi: false })
    expect(APP_ROUTE_GRANTS['partner-web']).toEqual({ auth: PARTNER_AUTH })
  })

  it('lets partner-web sign in, refresh, sign out and recover, with no second factor, facility or patient sign-in', () => {
    for (const name of PARTNER_AUTH) expect(() => assertEndpointAllowed('partner-web', name), name).not.toThrow()
    for (const name of ['auth.staffMfaVerify', 'auth.facility', 'auth.patientLogin', 'auth.adminLogin', 'auth.googleExchange']) {
      expect(() => assertEndpointAllowed('partner-web', name), name).toThrow(BoundaryViolationError)
    }
  })

  it('keeps each side to its own routes', () => {
    for (const [name] of PARTNER_ROUTES) {
      expect(() => assertEndpointAllowed('partner-web', name), name).not.toThrow()
      for (const app of ['staff-web', 'patient-web', 'admin-web', 'public-web'] as const) {
        expect(() => assertEndpointAllowed(app, name), `${app} ${name}`).toThrow(BoundaryViolationError)
      }
    }
    for (const [name] of ADMIN_ROUTES) {
      expect(() => assertEndpointAllowed('admin-web', name), name).not.toThrow()
      expect(() => assertEndpointAllowed('partner-web', name), name).toThrow(BoundaryViolationError)
    }
    for (const name of ['ehr.patientSummary', 'identity.patientSearch', 'commercial.bills', 'admin.overview']) {
      if (findEndpoint(name)) expect(() => assertEndpointAllowed('partner-web', name), name).toThrow(BoundaryViolationError)
    }
  })

  it('tells one address apart by its method', () => {
    expect(assertRegisteredBrowserRequest('GET', `${PARTNER}/members`).name).toBe('partners.members')
    expect(assertRegisteredBrowserRequest('POST', `${PARTNER}/members`).name).toBe('partners.memberInvite')
    expect(assertRegisteredBrowserRequest('GET', `${PARTNER}/members/${MEMBER}`).name).toBe('partners.member')
    expect(assertRegisteredBrowserRequest('PATCH', `${PARTNER}/members/${MEMBER}`).name).toBe('partners.memberUpdate')
    expect(assertRegisteredBrowserRequest('POST', `${PARTNER}/members/${MEMBER}/invitation`).name)
      .toBe('partners.memberInvitationResend')
    expect(assertRegisteredBrowserRequest('GET', `${PARTNER}/leads/${LEAD}`).name).toBe('partners.lead')
    expect(assertRegisteredBrowserRequest('PATCH', `${PARTNER}/leads/${LEAD}`).name).toBe('partners.leadUpdate')
    expect(assertRegisteredBrowserRequest('GET', `${PARTNER}/agreement`).name).toBe('partners.agreement')
    expect(assertRegisteredBrowserRequest('POST', `${PARTNER}/agreement/acceptances`).name).toBe('partners.agreementAccept')
    expect(assertRegisteredBrowserRequest('PUT', `${ADMIN}/leads/${LEAD}/customer-link`).name).toBe('admin.partnerLeadLink')
    expect(assertRegisteredBrowserRequest('DELETE', `${ADMIN}/leads/${LEAD}/customer-link`).name).toBe('admin.partnerLeadUnlink')
    expect(assertRegisteredBrowserRequest('GET', `${ADMIN}/members`).name).toBe('admin.partnerMembers')
    expect(assertRegisteredBrowserRequest('POST', `${ADMIN}/members`).name).toBe('admin.partnerMemberCreate')
    expect(() => assertRegisteredBrowserRequest('DELETE', `${PARTNER}/members/${MEMBER}`)).toThrow()
    expect(() => assertRegisteredBrowserRequest('DELETE', `${PARTNER}/leads/${LEAD}`)).toThrow()
  })
})
