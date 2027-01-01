/**
 * The mock gateway's answers, shared by the Node server (server.mjs) and the
 * in-page preview shim (browser-shim.mjs). Sample data only. UI work only.
 */
export const CSRF = 'mock-csrf'
const options = { facility: 'blue', cardShares: false }
/**
 * `facility`: 'blue' (Demo Hospital, blue EHR), 'classic', or 'outreach' (a fictional outreach group, open sign-up on
 * outreach.). `cardShares`: serve the routes of the card by email, off unless asked for (MOCK_CARD_SHARES=1, or
 * ?cardShares=1 in the preview), as it is off everywhere.
 */
export function configure(next) { Object.assign(options, next) }

const now = () => new Date()
const iso = (offsetMs = 0) => new Date(now().getTime() + offsetMs).toISOString()
const DAY = 86_400_000
const MIN = 60_000

// ---------------------------------------------------------------- patient --
const patientSession = () => ({
  actor: { kind: 'patient', subject: 'subject-demo', patientId: 'patient-demo', accountId: 'account-demo', authenticationMethod: 'local' },
  expiresAt: iso(30 * DAY),
})

const patient = {
  me: {
    patientId: 'patient-demo', hid: 'HID-ADA2345', firstName: 'Adaeze', lastName: 'Okafor', fullName: 'Adaeze Okafor',
    dateOfBirth: '1991-03-04', gender: 'female', country: 'NG', state: 'Lagos', assuranceState: 'NIN_VERIFIED',
    accessPinConfigured: false, version: 1, ninVerified: true, email: 'adaeze@example.test', emailVerified: true,
    phone: '+2348031234567', phoneVerified: true, hasPhoto: false,
  },
  profileDetails: { hospitalCurrentlyUsing: 'Lagos University Teaching Hospital', hmoName: 'Hygeia HMO', rowVersion: 1 },
  healthProfile: {
    bloodGroup: 'O+', genotype: 'AA', allergies: 'Penicillin, sulfa drugs and peanuts', currentMedications: null, chronicConditions: null,
    medicalNotes: null, rowVersion: 1, updatedAt: '2026-10-20T07:00:00.000Z',
  },
  records: {
    encounters: [
      { id: 'enc-1', facilityId: 'f-1', encounterType: 'outpatient_visit', status: 'completed', startedAt: '2026-10-20T09:00:00Z', endedAt: '2026-10-20T10:00:00Z' },
      { id: 'enc-2', facilityId: 'f-2', encounterType: 'outpatient_visit', status: 'completed', startedAt: '2026-08-02T14:00:00Z', endedAt: '2026-08-02T14:40:00Z' },
    ],
    notes: [{ id: 'note-1', encounterId: 'enc-1', facilityId: 'f-1', noteType: 'consultation', title: 'Malaria review', status: 'signed', revisionNo: 1, content: 'Fever resolving. Continue ACT, review in one week.', signedAt: '2026-10-20T10:05:00Z' }],
    vitals: [{ id: 'v-1', encounterId: 'enc-1', facilityId: 'f-1', recordedAt: '2026-10-20T09:10:00Z', heightCm: 168, weightKg: 64, temperatureC: 37.8, pulseBpm: 88, respiratoryRate: 18, systolicMmhg: 118, diastolicMmhg: 76, oxygenSaturationPercent: 98, source: 'manual' }],
    diagnoses: [{ id: 'd-1', encounterId: 'enc-1', facilityId: 'f-1', codeSystem: 'ICD-10', code: 'B54', display: 'Malaria, unspecified', clinicalStatus: 'active', verificationStatus: 'confirmed', onsetAt: '2026-10-19T00:00:00Z', abatementAt: null, notes: null }],
    prescriptions: [{ id: 'p-1', encounterId: 'enc-1', facilityId: 'f-1', medicationCodeSystem: null, medicationCode: null, medicationDisplay: 'Artemether/Lumefantrine 80/480 mg', doseQuantity: 1, doseUnit: 'tablet', routeCode: 'oral', frequency: 'twice daily', instructions: 'Take with food for 3 days', startsOn: '2026-10-20', endsOn: '2026-10-23', status: 'active' }],
    labRequests: [{ id: 'l-1', encounterId: 'enc-1', facilityId: 'f-1', testCodeSystem: 'LOINC', testCode: '32700-7', testDisplay: 'Malaria smear', priority: 'routine', status: 'completed', specimenTypeCode: 'blood', clinicalInformation: null, externalOrderReference: null, createdAt: '2026-10-20T09:20:00Z' }],
    documents: [{ id: 'doc-1', encounterId: 'enc-1', facilityId: 'f-1', fileName: 'malaria-smear-result.pdf', mediaType: 'application/pdf', sizeBytes: 20480, classification: 'lab_report', status: 'available', createdAt: '2026-10-20T11:00:00Z' }],
    limit: 50,
  },
  accessHistory: () => ({ items: [
    ...shared.map(share => ({ consentGrantId: share.consentGrantId, scope: share.scope, purpose: 'patient-share', status: 'active', startsAt: share.startsAt, expiresAt: share.expiresAt, reason: null, facilityName: share.facilityName, clinicianName: share.clinicianName, patientRevocable: true, shareLevel: share.level, shareDuration: share.duration })),
    { consentGrantId: 'g-1', scope: 'read', purpose: 'direct-care', status: ended.has('g-1') ? 'revoked' : 'active', startsAt: iso(-2 * DAY), expiresAt: iso(28 * DAY), reason: null, facilityName: 'Lagos General Hospital', patientRevocable: true, shareLevel: 'clinical_review', shareDuration: '30d' },
    { consentGrantId: 'g-2', scope: 'read', purpose: 'direct-care', status: 'expired', startsAt: iso(-90 * DAY), expiresAt: iso(-60 * DAY), reason: null, facilityName: 'Reddington Clinic', patientRevocable: false },
  ] }),
  accessRequests: () => [
    { accessRequestId: 'r-1', facilityId: 'f-3', facilityName: 'Ikeja Medical Centre', scope: 'read', reason: 'Follow-up consultation', status: decided.get('r-1') ?? 'pending', requestedDurationMinutes: 60, requestedAt: iso(-30 * MIN), approvedAt: null, deniedAt: null, deniedReason: null },
  ],
  notifications: () => [
    { id: 'n-1', notificationCode: 'ACCESS_REQUEST_RECEIVED', resourceType: 'access-request', resourceId: 'r-1', metadata: {}, readAt: null, createdAt: iso(-30 * MIN) },
    { id: 'n-2', notificationCode: 'RECORDS_OPENED', resourceType: 'record-access', resourceId: null, metadata: { facilityName: 'Lagos General Hospital' }, readAt: null, createdAt: iso(-1 * DAY) },
    { id: 'n-3', notificationCode: 'SECURITY_PASSWORD_CHANGED', resourceType: 'account', resourceId: null, metadata: {}, readAt: iso(-3 * DAY), createdAt: iso(-3 * DAY) },
  ],
  accessLog: () => ({ events: [
    { id: 'e-1', at: iso(-1 * DAY), action: 'viewed', actorKind: 'clinician', actorName: 'Dr Bello', facilityName: 'Lagos General Hospital' },
    { id: 'e-2', at: iso(-2 * DAY), action: 'access_granted', actorKind: 'patient', actorName: 'You', facilityName: 'Lagos General Hospital' },
  ], nextBefore: null }),
}

/*
 * What the patient did in this preview, kept in memory for the page's life (never stored): a decided request, an ended
 * grant, a share. The bodies are not read here, so a share goes to the first sample clinician for 7 days.
 */
const decided = new Map()
const ended = new Set()
const shared = []
const SHARE_PROVIDERS = [
  { membershipId: 'm-1', clinicianName: 'Dr Tunde Bello', role: 'doctor', facilityName: 'Lagos General Hospital', organizationName: 'Lagos State Health Service', newOnHealthId: false },
  { membershipId: 'm-2', clinicianName: 'Dr Amaka Eze', role: 'doctor', facilityName: 'Ikeja Medical Centre', organizationName: '', newOnHealthId: true },
  { membershipId: 'm-3', clinicianName: 'Nurse Bisi Adeyemi', role: 'nurse', facilityName: 'Reddington Clinic', organizationName: '', newOnHealthId: false },
]

function patientRoute(method, path) {
  if (method !== 'GET') {
    if (/^\/identity\/me\/notifications\/[^/]+\/read$/.test(path)) return [200, { id: path.split('/')[4], readAt: iso() }]
    const decision = path.match(/^\/identity\/access-requests\/([^/]+)\/(approve|deny)$/)
    if (decision) { decided.set(decision[1], decision[2] === 'approve' ? 'approved' : 'denied'); return [200, { accessRequestId: decision[1], status: decided.get(decision[1]) }] }
    const revoke = path.match(/^\/identity\/me\/consent-grants\/([^/]+)\/revoke$/)
    if (revoke) { ended.add(revoke[1]); const i = shared.findIndex(x => x.consentGrantId === revoke[1]); if (i >= 0) shared.splice(i, 1); return [200, { consentGrantId: revoke[1], status: 'revoked', replayed: false }] }
    if (path === '/identity/me/share-providers/search') return [200, { items: SHARE_PROVIDERS }]
    if (path === '/identity/me/shares') {
      const p = SHARE_PROVIDERS[0]
      const share = { consentGrantId: `s-${shared.length + 1}`, membershipId: p.membershipId, scope: 'read_records', level: 'view_only', duration: '7d', startsAt: iso(), expiresAt: iso(7 * DAY), clinicianName: p.clinicianName, facilityName: p.facilityName, replacedConsentGrantId: null }
      shared.push(share)
      return [201, share]
    }
    return null
  }
  switch (path) {
    case '/identity/me': return [200, patient.me]
    case '/identity/me/profile-details': return [200, patient.profileDetails]
    case '/ehr/me/health-profile': return [200, patient.healthProfile]
    case '/ehr/me/records': return [200, patient.records]
    case '/identity/me/access-history': return [200, patient.accessHistory()]
    case '/identity/me/access-requests': return [200, patient.accessRequests()]
    case '/identity/me/notifications': return [200, patient.notifications()]
    case '/identity/me/notifications/unread-count': return [200, { unread: 2 }]
    case '/identity/me/access-log': return [200, patient.accessLog()]
    case '/identity/me/share-invitations': return [200, { items: [], limits: { maxOpen: 20, maxNewPerDay: 5, remainingToday: 5 } }]
    case '/identity/me/emergency-contacts/availability': return [200, { delivery: true, channels: ['sms', 'email'] }]
    case '/identity/me/emergency-contacts': return [200, [
      { contactId: 'a0000000-0000-4000-8000-000000000001', name: 'Chidi Okafor', relationship: 'sibling', channel: 'sms', destinationHint: '+234•••••567', status: 'verified', verifiedAt: '2026-10-01T00:00:00Z', notifyOnEmergencyAccess: true, eligibleForEmergencyNotification: true, version: 1, pendingVerification: null, lastNotification: null },
    ]]
    case '/identity/me/account-deletion': return [200, { waitingPeriodSeconds: 1209600, confirmationTtlSeconds: 600, request: null }]
    case '/identity/me/imported-notifications': return [200, []]
    default: return null
  }
}

// --------------------------------------------------------------- provider --
const DEMO_FACILITY_ID = '98d00002-0000-4000-8000-000000000001' // blue EHR demo facility
const CLASSIC_FACILITY_ID = 'f0000000-0000-4000-8000-000000000001'
const STAFF_PERMISSIONS = [
  'identity.patient.read', 'identity.registration.write', 'identity.registration.approve', 'identity.patient.assisted_registration',
  'identity.consent.read', 'identity.consent.write', 'identity.break-glass.write', 'identity.patient-access-pin.verify', 'audit.read',
  'ehr.encounter.read', 'ehr.encounter.write', 'ehr.note.read', 'ehr.note.write', 'ehr.vital.read', 'ehr.vital.write',
  'ehr.diagnosis.read', 'ehr.diagnosis.write', 'ehr.prescription.read', 'ehr.prescription.write', 'ehr.lab-request.read',
  'ehr.lab-request.write', 'ehr.document.read', 'ehr.document.write', 'ehr.imported-history.read', 'ehr.record-chat.use',
  'lab.work-item.read', 'lab.work-item.accept', 'lab.accession.create', 'lab.accession.read', 'lab.specimen.collect',
  'lab.specimen.receive', 'lab.specimen.reject', 'lab.execution.read', 'lab.execution.start', 'lab.execution.complete',
  'lab.result.enter', 'lab.result.verify', 'lab.result.release', 'lab.result.correct', 'lab.result.released.read',
  'pharmacy.work-item.read', 'pharmacy.work-item.accept', 'pharmacy.dispensing.create', 'pharmacy.dispensing.read', 'pharmacy.dispensing.reverse',
  'ocr.job.read', 'ocr.job.write', 'ocr.validation.write', 'ocr.patient.confirm', 'ocr.publication.write',
  'outreach.registration.read', 'outreach.registration.write', 'outreach.campaign.read', 'outreach.campaign.write',
  'billing.subscription.read', 'billing.subscription.manage',
  // Point of care (docs/POINT_OF_CARE_SPEC.md; proposed): so Payments, Price list, End of day and Payment setup show.
  'billing.settings.manage', 'billing.catalogue.read', 'billing.catalogue.manage', 'billing.bill.read', 'billing.bill.create',
  'billing.bill.defer', 'billing.payment.record', 'billing.payment.confirm', 'billing.payment.void', 'billing.payment.waive',
  'billing.shift.manage', 'billing.shift.own', 'pharmacy.walk-in.create', 'pharmacy.stock.read', 'pharmacy.stock.manage', 'lab.walk-in.create',
  'lab.result.share',
]
const OUTREACH_GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const staffFacility = () => {
  const classic = options.facility === 'classic'
  // Open sign-up on outreach.: the demo login is the organiser of a fictional outreach group, outreach permissions only.
  if (options.facility === 'outreach') {
    return {
      id: OUTREACH_GROUP_ID, membershipId: 'member-demo-1', organizationId: 'org-outreach-demo', name: 'Ajegunle Health Volunteers',
      code: 'OUT-DEMO', roles: ['outreach_organiser'], isPrimary: true,
      permissions: ['outreach.registration.read', 'outreach.registration.write', 'outreach.campaign.read', 'outreach.campaign.write',
        'outreach.sensitive-test.read', 'outreach.sensitive-test.write'],
    }
  }
  return {
    id: classic ? CLASSIC_FACILITY_ID : DEMO_FACILITY_ID,
    membershipId: 'member-demo-1', organizationId: 'org-demo',
    name: classic ? 'Ikeja Clinic' : 'Demo Hospital', code: classic ? 'IKJ' : 'DEMO-H',
    roles: ['doctor'], permissions: STAFF_PERMISSIONS, isPrimary: true,
  }
}
const staffSession = () => {
  const facility = staffFacility()
  return {
    actor: { kind: 'staff', id: 'staff-demo-1', email: 'demo.clinician@example.test', displayName: 'Dr Tunde Bello', roles: facility.roles, permissions: [], facilities: [facility], facility },
    expiresAt: iso(30 * DAY), facilitySelection: 'selected',
  }
}
const DEMO_PATIENT_ID = 'a0000000-0000-4000-8000-000000000001'
const TODAY_VISIT = { id: 'enc-today', patientId: DEMO_PATIENT_ID, facilityId: '98d00002-0000-4000-8000-000000000001', encounterType: 'ambulatory', status: 'in-progress', startedAt: iso(-40 * MIN), chiefComplaint: 'Fever and headache for three days', rowVersion: 1 }
const TODAY_VITALS = { id: 'v-today', patientId: DEMO_PATIENT_ID, encounterId: 'enc-today', createdAt: iso(-30 * MIN), recordedAt: iso(-30 * MIN), status: 'final', systolicMmhg: 132, diastolicMmhg: 84, pulseBpm: 104, temperatureC: 38.6, respiratoryRate: 20, oxygenSaturationPercent: 97, weightKg: 64, heightCm: 168, source: 'manual' }

// Pharmacy's queue, as GET /pharmacy/work-items sends it today: this facility's own work carries no `patient` (only routed
// work does: BACKEND-NEEDS.md), no priority, no image and no quantity. Dispensings made here are kept for the session.
const pharmacyDispensed = new Map([['rx-6', { id: 'disp-6', reversed: false, version: 1 }]])
const pharmacyPaperItems = []
const pharmacyItems = () => [
  { id: 'rx-1', patientId: DEMO_PATIENT_ID, version: 1, acceptedAt: iso(-25 * MIN), medication: { display: 'Amoxicillin 500 mg capsules' }, doseQuantity: 1, doseUnit: 'capsule', routeCode: 'oral', frequency: 'three times daily', instructions: 'For 7 days. Finish the course.' },
  { id: 'rx-2', patientId: 'a0000000-0000-4000-8000-000000000002', version: 1, acceptedAt: iso(-18 * MIN), medication: { display: 'Paracetamol 120 mg/5 ml syrup' }, doseQuantity: 5, doseUnit: 'ml', routeCode: 'oral', frequency: 'every 6 hours when needed', instructions: 'For fever. No more than 4 doses in 24 hours.' },
  { id: 'rx-3', patientId: 'a0000000-0000-4000-8000-000000000003', version: 1, acceptedAt: iso(-12 * MIN), medication: { display: 'Salbutamol 100 mcg inhaler' }, doseQuantity: 2, doseUnit: 'puffs', routeCode: 'inhaled', frequency: 'when needed for wheeze', instructions: null },
  { id: 'rx-4', patientId: DEMO_PATIENT_ID, version: 1, acceptedAt: iso(-9 * MIN), medication: { display: 'Ceftriaxone 1 g injection' }, doseQuantity: 1, doseUnit: 'g', routeCode: 'iv', frequency: 'once daily', instructions: 'For 5 days on the ward.' },
  { id: 'rx-5', patientId: 'a0000000-0000-4000-8000-000000000004', version: 1, acceptedAt: iso(-6 * MIN), medication: { display: 'Metformin 500 mg tablets' }, doseQuantity: null, doseUnit: null, routeCode: 'oral', frequency: '', instructions: null },
  { id: 'rx-6', patientId: 'a0000000-0000-4000-8000-000000000005', version: 2, acceptedAt: iso(-2 * 60 * MIN), medication: { display: 'Hydrocortisone 1% cream' }, doseQuantity: 1, doseUnit: 'thin layer', routeCode: 'topical', frequency: 'twice daily', instructions: 'To the rash only.' },
  { id: 'rx-7', patientId: 'a0000000-0000-4000-8000-000000000006', version: 1, acceptedAt: iso(-3 * MIN), medication: { display: 'Artemether/Lumefantrine 80/480 mg' }, doseQuantity: 1, doseUnit: 'tablet', routeCode: 'oral', frequency: 'twice daily', instructions: 'With food, for 3 days.' },
  // Paper prescriptions entered at the pharmacy (POINT_OF_CARE_SPEC §4, not a counter sale): queued here to pick.
  ...pharmacyPaperItems,
].map(item => {
  const done = pharmacyDispensed.get(item.id)
  return { ...item, version: done ? item.version + 1 : item.version, dispensing: done ? { id: done.id, reversed: done.reversed } : null,
    bill: pharmacyBills[item.id] ?? null, stock: pharmacyStock[item.id] ?? null }
})
// POINT_OF_CARE_SPEC §3 and §5 (proposed, not served yet): each work item's bill summary and the stock on hand, so the
// preview shows Paid, Unpaid, Part paid, Bill follows and Out of stock. Pharmacy/lab work-item fields only.
const pharmacyBills = {
  'rx-1': { billId: 'bill-rx-1', status: 'paid', dueKobo: 0, receiptNumber: 'R-000388' },
  'rx-2': { billId: 'bill-rx-2', status: 'unpaid', dueKobo: 120_000, receiptNumber: null },
  'rx-3': { billId: 'bill-rx-3', status: 'unpaid', dueKobo: 450_000, receiptNumber: null },
  'rx-4': { billId: 'bill-rx-4', status: 'deferred', dueKobo: 850_000, receiptNumber: null },
  'rx-5': { billId: 'bill-rx-5', status: 'unpaid', dueKobo: 150_000, receiptNumber: null },
  'rx-6': { billId: 'bill-rx-6', status: 'paid', dueKobo: 0, receiptNumber: 'R-000371' },
  'rx-7': { billId: 'bill-rx-7', status: 'part_paid', dueKobo: 200_000, receiptNumber: null },
}
const pharmacyStock = {
  'rx-1': { onHand: 240, unit: 'capsules' }, 'rx-2': { onHand: 18, unit: 'bottles' }, 'rx-3': { onHand: 0, unit: 'inhalers' },
  'rx-4': { onHand: 30, unit: 'vials' }, 'rx-5': { onHand: 600, unit: 'tablets' }, 'rx-6': { onHand: 12, unit: 'tubes' },
  'rx-7': { onHand: 4, unit: 'packs' },
}

// Outreach: one active registration campaign this membership belongs to, and the cases registered in the field. Each
// case carries `phone` and `operationalNotes` (null when none was given), as production's Outreach sends them.
const outreachLinked = new Set(['oc-3'])
// Campaign management (hid-system#222, 0111): the demo membership is camp-1's admin. What is created, opened, closed or
// added lasts until the mock restarts.
const outreachCampaignStore = [
  { id: 'camp-1', name: 'Ajegunle health week', status: 'active', services: ['registration', 'vitals'], startsAt: iso(-3 * DAY), endsAt: iso(4 * DAY), rowVersion: 2 },
  { id: 'camp-2', name: 'Makoko school screening', status: 'planned', services: ['vitals', 'referral'], startsAt: iso(10 * DAY), endsAt: null, rowVersion: 1 },
]
const outreachCampaigns = () => outreachCampaignStore.map(campaign => ({ ...campaign }))
const outreachMemberStore = new Map([
  ['camp-1', [
    { id: 'cm-1', campaignId: 'camp-1', membershipId: 'member-demo-1', role: 'admin', createdAt: iso(-4 * DAY) },
    { id: 'cm-2', campaignId: 'camp-1', membershipId: 'member-demo-7', role: 'enumerator', createdAt: iso(-4 * DAY) },
  ]],
  ['camp-2', [{ id: 'cm-3', campaignId: 'camp-2', membershipId: 'member-demo-7', role: 'admin', createdAt: iso(-1 * DAY) }]],
])
// The facility's active staff, by name, as 0111's outreach.campaign_staff names them.
const outreachFacilityStaff = [
  { membershipId: 'member-demo-1', name: 'Dr Tunde Bello' },
  { membershipId: 'member-demo-7', name: 'Nurse Bisi Adeyemi' },
  { membershipId: 'member-demo-8', name: 'Musa Ibrahim' },
  { membershipId: 'member-demo-9', name: 'Funmi Adeyemi' },
]
const outreachProblem = (status, code, detail) => [status, { type: 'about:blank', title: code, status, code, detail }]
/** Outreach campaign management as hid-system#222 serves it, for the demo membership. */
function outreachCampaignRoute(method, path, { body, headers } = {}) {
  const base = '/outreach/registration-cases/campaigns'
  if (method === 'GET' && path === `${base}/governance`) {
    // Health ID never verifies an outreach group (owner decision Q38): any group not paused is 'unverified'.
    return [200, { rule: 'campaign_admins', organiserStatus: options.facility !== 'outreach' ? 'not_outreach_group'
      : outreachGroupState.status === 'suspended' ? 'suspended' : 'unverified' }]
  }
  const match = new RegExp(`^${base}/([^/]+)/(staff|status|members)$`).exec(path)
  const campaign = match ? outreachCampaignStore.find(entry => entry.id === decodeURIComponent(match[1])) : undefined
  if (match && !campaign) return outreachProblem(404, 'OUTREACH_CAMPAIGN_NOT_FOUND', 'The Outreach campaign was not found')
  const members = campaign ? outreachMemberStore.get(campaign.id) ?? [] : []
  const role = members.find(member => member.membershipId === 'member-demo-1')?.role ?? null
  if (method === 'GET' && match?.[2] === 'staff') {
    const people = !role ? [] : outreachFacilityStaff
      .map(person => ({ ...person, campaignRole: members.find(member => member.membershipId === person.membershipId)?.role ?? null }))
      .filter(person => role === 'admin' || person.campaignRole)
    return [200, { yourRole: role, people }]
  }
  if (method === 'GET' && match?.[2] === 'members') return [200, members]
  if (method !== 'POST') return null
  if (path === base) {
    if (!body) return NO_BODY()
    if (body.endsAt && Date.parse(body.endsAt) <= Date.parse(body.startsAt)) return outreachProblem(400, 'OUTREACH_CAMPAIGN_DATES_INVALID', 'An Outreach campaign must end after it starts')
    const created = { id: `camp-${outreachCampaignStore.length + 1}-${Date.now().toString(36)}`, name: String(body.name).trim(), status: 'planned',
      services: [...new Set(body.services ?? [])], startsAt: body.startsAt, endsAt: body.endsAt ?? null, rowVersion: 1 }
    outreachCampaignStore.unshift(created)
    outreachMemberStore.set(created.id, [{ id: `cm-${created.id}`, campaignId: created.id, membershipId: 'member-demo-1', role: 'admin', createdAt: iso() }])
    return [201, { ...created }]
  }
  if (!match) return null
  if (role !== 'admin') return outreachProblem(403, 'OUTREACH_CAMPAIGN_ADMIN_REQUIRED', 'Only this Outreach campaign\'s admins can change it')
  if (!body) return NO_BODY()
  if (match[2] === 'status') {
    const expected = Number(String(headers?.get?.('if-match') ?? '').replace(/^W\//, '').replace(/"/g, ''))
    if (expected !== campaign.rowVersion) return outreachProblem(412, 'VERSION_CONFLICT', 'The Outreach campaign changed; reload before retrying')
    if (campaign.status === 'closed') return outreachProblem(409, 'OUTREACH_CAMPAIGN_CLOSED', 'A closed Outreach campaign cannot be reopened')
    if (body.status === 'active' && Date.parse(campaign.startsAt) > Date.now()) return outreachProblem(409, 'OUTREACH_CAMPAIGN_NOT_STARTED', 'The Outreach campaign cannot become active before its start time')
    campaign.status = body.status
    campaign.rowVersion += 1
    return [200, { ...campaign }]
  }
  if (match[2] === 'members') {
    const person = outreachFacilityStaff.find(entry => entry.membershipId === body.membershipId)
    if (!person) return outreachProblem(422, 'OUTREACH_STAFF_NOT_AVAILABLE', 'That person is not an active staff member at this facility')
    if (members.some(member => member.membershipId === person.membershipId)) return outreachProblem(409, 'OUTREACH_CAMPAIGN_MEMBER_EXISTS', 'The staff member is already in this Outreach campaign')
    const added = { id: `cm-${campaign.id}-${members.length + 1}`, campaignId: campaign.id, membershipId: person.membershipId, role: body.role, createdAt: iso() }
    outreachMemberStore.set(campaign.id, [...members, added])
    return [201, added]
  }
  return null
}
// --------------------------------------------- open sign-up on outreach. --
// Owner decisions of 11 November 2026: the organiser sign-up (details, email code, terms, password), "Start an outreach
// group" for a signed-in login, the team's invitations, accepting one, and support's list. No Health ID check before a
// group's campaigns go live (decision Q38). Fictional data only; what is made lasts until the mock restarts. The demo
// code is 123456.
const OUTREACH_TERMS = '2026-11-01'
const outreachGroupState = { status: 'active' }
const outreachSignups = new Map()
const outreachInvitationStore = [
  { invitationId: 'b1000000-0000-4000-8000-000000000002', name: 'Chinedu Eze', email: 'chinedu@example.test', status: 'pending', expiresAt: iso(6 * DAY), createdAt: iso(-3 * 60 * MIN), acceptedAt: null },
]
// Who has joined (identity.list_outreach_team's members); invitations are listed while pending only.
const outreachTeamMembers = [
  { membershipId: 'member-demo-1', name: 'Funke Ade', email: 'funke@example.test', roleCode: 'outreach_organiser', status: 'active', joinedAt: iso(-5 * 60 * MIN) },
  { membershipId: 'b2000000-0000-4000-8000-000000000001', name: 'Bisi Adeyemi', email: 'bisi@example.test', roleCode: 'outreach_volunteer', status: 'active', joinedAt: iso(-1 * DAY) },
]
/** Registrations whose person's details support deleted at their request. */
const outreachRedacted = new Set()
const outreachOrganiserStore = [
  { organizationId: 'org-outreach-demo', facilityId: OUTREACH_GROUP_ID, version: 1, displayName: null, groupName: 'Ajegunle Health Volunteers', kind: 'group',
    registrationNumber: 'IT123456', organiserName: 'Funke Ade', organiserEmail: 'funke@example.test', phone: '+2348012345678', termsVersion: OUTREACH_TERMS,
    createdAt: iso(-5 * 60 * MIN), suspendedAt: null, suspensionReason: null, campaigns: 1, activeCampaigns: 0, members: 2, pendingInvitations: 1 },
  { organizationId: 'org-outreach-demo-2', facilityId: '0e7c0000-0000-4000-8000-000000000002', version: 2, displayName: 'Makoko Youth Health Club', groupName: 'Makoko Youth Health Club', kind: 'group',
    registrationNumber: null, organiserName: 'Tobi Bello', organiserEmail: 'tobi@example.test', phone: '+2348098765432', termsVersion: OUTREACH_TERMS,
    createdAt: iso(-9 * DAY), suspendedAt: null, suspensionReason: null, campaigns: 3, activeCampaigns: 1, members: 6, pendingInvitations: 0 },
]
/** identity-api's list: `status` active, suspended or all (the default), each row with its status and label. */
const outreachOrganiserRows = (status) => outreachOrganiserStore.map(row => {
  const rowStatus = row.suspendedAt ? 'suspended' : 'active'
  return { ...row, status: rowStatus, label: rowStatus === 'suspended' ? 'Paused' : 'Unverified organiser' }
}).filter(row => status !== 'active' && status !== 'suspended' ? true : row.status === status)

function outreachSignupRoute(method, path, { body } = {}) {
  const signup = '/identity/outreach-organisers'
  if (method === 'GET' && (path === `${signup}/availability` || path === `${signup}/for-my-account/availability`)) {
    return [200, { open: true, termsVersion: OUTREACH_TERMS }]
  }
  if (method === 'POST' && path === signup) {
    if (!body?.email || !body?.groupName) return outreachProblem(400, 'VALIDATION_FAILED', 'Complete every field.')
    if (/hospital|ministry/i.test(body.groupName)) return outreachProblem(422, 'OUTREACH_ORGANISER_NAME_NOT_ALLOWED', 'Choose another group name.')
    const challengeId = 'c0de0000-0000-4000-8000-000000000001'
    // As Identity: the same answer whatever the email's account, so it says nothing about who has a login. An email with
    // a login (here @demo-hospital.example, staff, or @patient.example, a patient) gets an email saying what to do and
    // no code, so no sign-up starts.
    if (!/@(demo-hospital|patient)\.example$/i.test(body.email)) outreachSignups.set(challengeId, { ...body, verified: false })
    return [200, { accepted: true, challengeId, expiresInSeconds: 600, resendAfterSeconds: 60 }]
  }
  if (method === 'POST' && path === `${signup}/verify-email`) {
    const found = outreachSignups.get(body?.challengeId)
    if (!found) return outreachProblem(401, 'OUTREACH_ORGANISER_SIGNUP_SESSION_INVALID', 'Start again.')
    if (body.code !== '123456') return outreachProblem(400, 'OTP_INVALID', 'That code is not right.')
    found.verified = true
    return [200, { verified: true }]
  }
  if (method === 'POST' && path === `${signup}/activate`) {
    if (body?.termsVersion !== OUTREACH_TERMS || body?.acceptTerms !== true) return outreachProblem(409, 'OUTREACH_ORGANISER_TERMS_REQUIRED', 'The organiser terms have changed. Reload.')
    return [200, { activated: true, organizationId: 'org-outreach-demo', facilityId: OUTREACH_GROUP_ID, accountId: 'staff-demo-1', organiserStatus: 'active', label: 'Unverified organiser',
      actor: staffSession().actor, expiresAt: iso(15 * MIN) }]
  }
  if (method === 'POST' && path === `${signup}/for-my-account`) {
    if (body?.termsVersion !== OUTREACH_TERMS || body?.acceptTerms !== true) return outreachProblem(409, 'OUTREACH_ORGANISER_TERMS_REQUIRED', 'The organiser terms have changed. Reload.')
    return [201, { started: true, organizationId: 'org-outreach-demo', facilityId: OUTREACH_GROUP_ID, membershipId: 'member-outreach-1', organiserStatus: 'active',
      label: 'Unverified organiser' }]
  }
  const invitations = '/identity/outreach-invitations'
  if (method === 'GET' && path === invitations) {
    return [200, { members: outreachTeamMembers, invitations: outreachInvitationStore.filter(entry => entry.status === 'pending') }]
  }
  if (method === 'POST' && path === invitations) {
    if (!body?.email || !body?.name) return outreachProblem(400, 'VALIDATION_FAILED', 'Enter their name and email.')
    const email = String(body.email).toLowerCase()
    if (outreachTeamMembers.some(entry => entry.email === email)) return outreachProblem(409, 'OUTREACH_INVITEE_ALREADY_MEMBER', 'This person is already in your team.')
    // Identity does not replay an invitation: the same person again while one waits is refused, and no second email goes.
    if (outreachInvitationStore.some(entry => entry.email === email && entry.status === 'pending')) {
      return outreachProblem(409, 'OUTREACH_INVITATION_ALREADY_SENT', 'This person already has an invitation waiting.')
    }
    const created = { invitationId: `b1000000-0000-4000-8000-${String(outreachInvitationStore.length + 1).padStart(12, '0')}`, name: body.name,
      email: String(body.email).toLowerCase(), status: 'pending', expiresAt: iso(7 * DAY), createdAt: iso(), acceptedAt: null }
    outreachInvitationStore.unshift(created)
    return [201, { invitationId: created.invitationId, expiresAt: created.expiresAt, deliveryOutcome: 'accepted', replayed: false }]
  }
  if (method === 'POST' && path === `${invitations}/accept/with-login`) {
    if (!body?.invitationId || !body?.token || !body?.email || !body?.password) return outreachProblem(400, 'VALIDATION_FAILED', 'Enter the email and password.')
    if (body.password === 'wrong-password') return outreachProblem(401, 'AUTHENTICATION_REQUIRED', 'Invalid credentials')
    return [200, { accepted: true, facilityId: OUTREACH_GROUP_ID, membershipId: 'b2000000-0000-4000-8000-000000000002', roleCode: 'outreach_volunteer',
      actor: staffSession().actor, expiresAt: iso(15 * MIN) }]
  }
  if (method === 'POST' && (path === `${invitations}/accept` || path === `${invitations}/signed-in/accept`)) {
    // By link only: the email carries no code.
    if (!body?.invitationId || !body?.token || 'code' in body || 'email' in body) return outreachProblem(400, 'VALIDATION_FAILED', 'Open the link from the email again.')
    // An invitation sent to a patient's Health ID login (here, an invitation id ending ...0009): it can't help a group.
    if (String(body.invitationId).endsWith('000000000009')) return outreachProblem(409, 'OUTREACH_INVITATION_PATIENT_LOGIN', 'This email is a patient’s Health ID login.')
    // As Identity: the answer does not name the group.
    return [200, { accepted: true, facilityId: OUTREACH_GROUP_ID, membershipId: 'b2000000-0000-4000-8000-000000000002', roleCode: 'outreach_volunteer' }]
  }
  return null
}

/** The version a support command names, from If-Match (W/"3", "3" or 3) or body.version, as identity-api reads it. */
function adminOutreachVersion(headers, body) {
  const header = String(headers?.get?.('if-match') ?? '').trim().replace(/^W\//, '').replace(/^"|"$/g, '')
  const version = header ? Number(header) : body?.version ?? Number.NaN
  return Number.isSafeInteger(version) && version >= 1 ? version : null
}

function adminOutreachRoute(method, path, { body, headers, query } = {}) {
  if (method === 'GET' && path === '/admin/outreach-organisers') return [200, { organisers: outreachOrganiserRows(query?.get?.('status') ?? 'all') }]
  // Pausing a group; there is no review route (decision Q38).
  const organiser = method === 'POST' && /^\/admin\/outreach-organisers\/([^/]+)\/suspend$/.exec(path)
  if (organiser) {
    const row = outreachOrganiserStore.find(entry => entry.organizationId === decodeURIComponent(organiser[1]))
    if (!row) return outreachProblem(404, 'OUTREACH_ORGANISER_NOT_FOUND', 'That outreach group was not found.')
    const version = adminOutreachVersion(headers, body)
    if (version === null) return outreachProblem(428, 'OUTREACH_ADMIN_VERSION_REQUIRED', 'Reload the list, then try again.')
    if (version !== row.version) return outreachProblem(409, 'OUTREACH_ORGANISER_VERSION_CONFLICT', 'Someone else changed this outreach group just now. Reload the list and try again.')
    if (row.suspendedAt) return outreachProblem(409, 'OUTREACH_ORGANISER_ALREADY_SUSPENDED', 'This outreach group is already paused.')
    row.version += 1
    row.suspendedAt = iso()
    row.suspensionReason = body?.reason ?? null
    if (row.organizationId === 'org-outreach-demo') outreachGroupState.status = 'suspended'
    return [200, { organizationId: row.organizationId, version: row.version, status: 'suspended', label: 'Paused', revokedRoles: row.members }]
  }
  // Finding a registration when someone asks for their details to be deleted: where and when only.
  if (method === 'POST' && path === '/admin/outreach-registrations/search') {
    if (!body?.organizationId || (!body.temporaryPatientId && !body.phone)) {
      return outreachProblem(400, 'OUTREACH_REGISTRATION_LOOKUP_INVALID', 'Choose the group, then give a temporary ID or a phone number.')
    }
    const group = outreachOrganiserStore.find(entry => entry.organizationId === body.organizationId)
    const matches = group ? outreachCases().filter(item => item.campaignId && (body.temporaryPatientId
      ? item.temporaryPatientId === body.temporaryPatientId : String(item.phone ?? '').replace(/\D/g, '').endsWith(String(body.phone).replace(/\D/g, '').slice(-10)))) : []
    return [200, { registrations: matches.map(item => ({ caseId: item.id, groupName: group.groupName, campaignName: 'Ajegunle market health day',
      temporaryPatientId: item.temporaryPatientId, createdAt: item.createdAt, redacted: outreachRedacted.has(item.id) })) }]
  }
  const redact = method === 'POST' && /^\/admin\/outreach-registrations\/([^/]+)\/redact$/.exec(path)
  if (redact) {
    const caseId = decodeURIComponent(redact[1])
    const reason = String(body?.reason ?? '').trim()
    if (reason.length < 8 || reason.length > 500) return outreachProblem(422, 'OUTREACH_REDACTION_INVALID', 'Give a reason of 8 to 500 characters.')
    if (outreachRedacted.has(caseId) || !outreachCases().some(item => item.id === caseId)) {
      return outreachProblem(409, 'OUTREACH_REGISTRATION_NOT_REDACTABLE', 'Already deleted, or not found.')
    }
    outreachRedacted.add(caseId)
    return [200, { caseId, outcome: 'redacted' }]
  }
  const campaign = method === 'POST' && /^\/admin\/outreach-campaigns\/([^/]+)\/(close|admins)$/.exec(path)
  if (campaign) {
    if (campaign[2] === 'admins') return [200, { campaignId: campaign[1], membershipId: body?.membershipId ?? 'member-demo-1', role: 'admin', alreadyAdmin: false }]
    if (adminOutreachVersion(headers, body) === null) return outreachProblem(428, 'OUTREACH_ADMIN_VERSION_REQUIRED', 'Reload the list, then try again.')
    return [200, { campaignId: campaign[1], status: 'closed', alreadyClosed: false }]
  }
  return null
}

const outreachCases = () => [
  { id: 'oc-1', campaignId: 'camp-1', fullName: 'Kemi Balogun', ageYears: 34, sex: 'female', temporaryPatientId: 'tmp_7f3a9c21', phone: '+2348031234567', operationalNotes: 'Met at the market. Wants a blood pressure check next week.', createdAt: iso(-40 * MIN), rowVersion: 1 },
  { id: 'oc-2', campaignId: 'camp-1', fullName: 'Ibrahim Musa', ageYears: 61, sex: 'male', temporaryPatientId: 'tmp_2b8e4d10', phone: '08029876543', operationalNotes: null, createdAt: iso(-2 * 60 * MIN), rowVersion: 1 },
  { id: 'oc-3', campaignId: 'camp-1', fullName: 'Chiamaka Obi', ageYears: 8, sex: 'female', temporaryPatientId: 'tmp_9d1c6a55', phone: null, operationalNotes: 'Came with her mother.', createdAt: iso(-1 * DAY), rowVersion: 2 },
  { id: 'oc-4', fullName: 'Segun Adewale', ageYears: 45, sex: 'unknown', temporaryPatientId: 'tmp_4e6f0b77', phone: null, operationalNotes: null, createdAt: iso(-2 * DAY), rowVersion: 1 },
].map(item => ({ ...item, status: outreachLinked.has(item.id) ? 'identity_resolved' : 'identity_resolution_pending', rowVersion: item.rowVersion + (outreachLinked.has(item.id) && item.id !== 'oc-3' ? 1 : 0) }))

// "Follow-up needed" (hid-system#447): fictional results saved with their follow-up unfinished. What is recorded lasts
// until the mock restarts.
const FOLLOW_UP_RESULTS = ['reactive', 'positive']
const FOLLOW_UP_PARTS = ['resultGivenInPerson', 'posttestCounselled', 'referredTo']
const outreachSensitiveEntry = (test, result, ago, values = {}) => ({ test, result, consented: true, consentMethod: 'self', guardianName: null,
  hivPretestCounselled: test === 'hiv' ? true : null, repeatedAfterInvalid: false, resultGivenInPerson: null, posttestCounselled: null, referredTo: null,
  testerName: 'Musa Ibrahim', counsellorName: 'Nurse Bisi Adeyemi', testerTrained: null, consentNoticeVersion: 'outreach-sensitive-notice-2026-12-17c',
  version: 1, recordedAt: iso(ago), updatedAt: iso(ago), recordedByMembershipId: 'member-demo-8', ...values })
const outreachSensitiveStore = new Map([
  ['oc-2', { version: 1, tests: [outreachSensitiveEntry('syphilis', 'reactive', -3 * DAY), outreachSensitiveEntry('hbsag', 'non_reactive', -3 * DAY)] }],
  ['oc-1', { version: 1, tests: [outreachSensitiveEntry('hiv', 'reactive', -2 * DAY, { resultGivenInPerson: true, posttestCounselled: true })] }],
  ['oc-4', { version: 1, tests: [outreachSensitiveEntry('hbsag', 'reactive', -1 * DAY, { posttestCounselled: true }), outreachSensitiveEntry('anti_hcv', 'reactive', -1 * DAY)] }],
])
const outreachFollowUpMissing = (entry) => (FOLLOW_UP_RESULTS.includes(entry.result) ? FOLLOW_UP_PARTS.filter(part => !entry[part]) : [])
const outreachSensitiveAnswer = (caseId) => {
  const held = outreachSensitiveStore.get(caseId)
  return held ? { caseId, version: held.version, tests: held.tests.map(entry => ({ ...entry, followUpNeeded: outreachFollowUpMissing(entry).length > 0, followUpMissing: outreachFollowUpMissing(entry) })) } : null
}
/** Outreach's sensitive tests and "Follow-up needed", for the demo outreach group. */
function outreachSensitiveRoute(method, path, { body, headers, query } = {}) {
  if (method === 'GET' && path === '/outreach/sensitive-follow-ups') {
    const campaignId = query?.get?.('campaignId')
    const items = outreachCases().filter(item => !campaignId || item.campaignId === campaignId).flatMap(item => {
      const waiting = (outreachSensitiveAnswer(item.id)?.tests ?? []).filter(entry => entry.followUpNeeded)
      return waiting.length === 0 ? [] : [{ caseId: item.id, fullName: item.fullName, ageYears: item.ageYears ?? null, phone: item.phone ?? null, campaignId: item.campaignId ?? null,
        waitingSince: waiting.map(entry => entry.recordedAt).sort()[0], missing: FOLLOW_UP_PARTS.filter(part => waiting.some(entry => entry.followUpMissing.includes(part))) }]
    }).sort((a, b) => a.waitingSince.localeCompare(b.waitingSince))
    return [200, { items, total: items.length }]
  }
  const match = /^\/outreach\/registration-cases\/([^/]+)\/sensitive-tests$/.exec(path)
  if (!match) return null
  const caseId = decodeURIComponent(match[1])
  if (!outreachCases().some(item => item.id === caseId)) return outreachProblem(404, 'OUTREACH_REGISTRATION_NOT_FOUND', 'That registration was not found.')
  if (method === 'GET') return [200, { sensitiveTests: outreachSensitiveAnswer(caseId), offers: { sensitiveTests: ['hiv', 'syphilis', 'hbsag', 'anti_hcv', 'pregnancy'] } }]
  if (method !== 'PUT') return null
  if (!Array.isArray(body?.tests)) return outreachProblem(400, 'VALIDATION_FAILED', 'Send the results to save.')
  const held = outreachSensitiveStore.get(caseId) ?? { version: 0, tests: [] }
  const expected = String(headers?.get?.('if-match') ?? '').replace(/^"|"$/g, '')
  if (held.version > 0 && expected !== String(held.version)) return outreachProblem(412, 'VERSION_CONFLICT', 'Someone else saved results for this registration. Reload them.')
  const tests = [...held.tests]
  for (const entry of body.tests) {
    const at = tests.findIndex(other => other.test === entry.test)
    const before = tests[at]
    const next = { ...outreachSensitiveEntry(entry.test, entry.result, 0), ...entry, version: (before?.version ?? 0) + 1, recordedAt: before?.recordedAt ?? iso(), updatedAt: iso() }
    if (at < 0) tests.push(next)
    else tests[at] = next
  }
  outreachSensitiveStore.set(caseId, { version: held.version + 1, tests })
  return [200, { sensitiveTests: outreachSensitiveAnswer(caseId) }]
}

function staffRoute(method, path, request = {}) {
  if (path.startsWith('/outreach/')) {
    const sensitive = outreachSensitiveRoute(method, path, request)
    if (sensitive) return sensitive
  }
  if (method === 'POST' && path === '/auth/facility') return [200, staffSession()]
  const dispense = method === 'POST' && /^\/pharmacy\/work-items\/([^/]+)\/dispensings$/.exec(path)
  if (dispense) {
    const id = decodeURIComponent(dispense[1])
    if (!pharmacyItems().some(item => item.id === id)) return null
    pharmacyDispensed.set(id, { id: `disp-${id}`, reversed: false, version: 1 })
    return [201, { id: `disp-${id}`, workItemId: id, version: 1 }]
  }
  const reversal = method === 'POST' && /^\/pharmacy\/dispensings\/([^/]+)\/reversals$/.exec(path)
  if (reversal) {
    const entry = [...pharmacyDispensed.values()].find(done => done.id === decodeURIComponent(reversal[1]))
    if (!entry) return null
    entry.reversed = true
    entry.version += 1
    return [201, { id: entry.id, reversed: true, version: entry.version }]
  }
  const link = method === 'POST' && /^\/outreach\/registration-cases\/([^/]+)\/link-existing$/.exec(path)
  if (link) {
    const id = decodeURIComponent(link[1])
    if (!outreachCases().some(item => item.id === id)) return null
    outreachLinked.add(id)
    return [200, outreachCases().find(item => item.id === id)]
  }
  // Preview only: HID-NEWPATNT is a Health ID no patient has (404 PATIENT_NOT_FOUND, as identity-api answers since Q100
  // B); HID-FARAWAY a patient at another facility this one can't see (404 NOT_FOUND, today's answer for a patient that
  // exists but is not available here); HID-ELSEWHRE a patient whose record this facility can't open.
  const askedHid = String(request.body?.hid ?? '').toUpperCase()
  if (method === 'POST' && path === '/identity/patient-lookup' && askedHid === 'HID-NEWPATNT') return [404, { code: 'PATIENT_NOT_FOUND', status: 404, detail: 'No patient has this Health ID.' }]
  if (method === 'POST' && path === '/identity/patient-lookup' && askedHid === 'HID-FARAWAY') return [404, { code: 'NOT_FOUND', status: 404, detail: 'Patient was not found or is not available' }]
  if (method === 'POST' && path === '/identity/patient-lookup' && askedHid === 'HID-ELSEWHRE') return [200, { authorization: { decision: 'deny' } }]
  if (method === 'POST' && path === '/identity/patient-lookup') return [200, {
    authorization: { decision: 'allow', consentGrantId: 'grant-1', expiresAt: iso(2 * 60 * MIN), breakGlass: false },
    patient: { patientId: DEMO_PATIENT_ID, hid: 'HID-ZDEMAAA2', fullName: 'Adaeze Okafor', dateOfBirth: '1991-03-04', gender: 'female', version: 1 },
  }]
  // What the demo patient's grant permits here: reading and adding records, as an approved request gives.
  if (method === 'POST' && path === '/identity/consent-status') return [200, {
    patientId: DEMO_PATIENT_ID, facilityId: '98d00002-0000-4000-8000-000000000001', purpose: 'direct-care', readAllowed: true, writeAllowed: true, expiresAt: iso(2 * 60 * MIN),
  }]
  if (method !== 'GET') return null
  const dispensing = /^\/pharmacy\/dispensings\/([^/]+)$/.exec(path)
  if (dispensing) {
    const entry = [...pharmacyDispensed.values()].find(done => done.id === decodeURIComponent(dispensing[1]))
    return entry ? [200, { id: entry.id, version: entry.version, reversed: entry.reversed }] : null
  }
  // One open visit for the demo patient, with a vitals reading, so the consultation page can be reviewed.
  const visit = /^\/ehr\/patients\/[^/]+\/encounters(?:\/(enc-today)(?:\/([a-z-]+))?)?$/.exec(path)
  if (visit && !visit[1]) return [200, { items: [TODAY_VISIT], nextCursor: null }]
  if (visit && visit[1] && !visit[2]) return [200, TODAY_VISIT]
  if (visit && visit[2] === 'vitals') return [200, { items: [TODAY_VITALS], nextCursor: null }]
  if (/^\/ehr\/patients\/[^/]+\/encounters(\/[^/]+\/[a-z-]+)?$/.test(path) || path === '/ehr/documents') return [200, { items: [], nextCursor: null }]
  switch (path) {
    case '/identity/access-requests': return [200, [
      { accessRequestId: 'ar-1', patientId: DEMO_PATIENT_ID, scope: 'read_records', purposeOfUse: 'direct-care', reason: 'Follow-up', status: 'pending', requestedDurationMinutes: 60, requestedAt: iso(-20 * MIN), approvedAt: null, deniedAt: null, deniedReason: null, consentGrantId: null, grantExpiresAt: null, effectiveStatus: 'pending', authorizationMethod: null },
    ]]
    case '/identity/shared-with-me': return [200, { items: [] }]
    case '/identity/share-invitations': return [200, { eligible: false, items: [] }]
    case '/identity/registration-capabilities': return [200, { nin: { enabled: true, state: 'available' }, newPatientRegistrationRequiresNin: false }]
    case '/audit/events': return [200, { items: [
      { sequenceId: '12', occurredAt: iso(-2 * 60 * MIN), correlationId: 'corr-12', actorType: 'staff', action: 'ehr.encounter.create', outcome: 'success', resourceType: 'encounter' },
      { sequenceId: '11', occurredAt: iso(-5 * 60 * MIN), correlationId: 'corr-11', actorType: 'staff', action: 'identity.patient.lookup', outcome: 'success', resourceType: 'patient' },
    ], nextBeforeSequenceId: null }]
    case '/lab/work-items': return [200, { items: [
      { id: 'lw-1', patientId: DEMO_PATIENT_ID, version: 1, status: 'accepted', testName: 'Full blood count', acceptedAt: iso(-40 * MIN), priority: 'routine',
        bill: { billId: 'bill-lw-1', status: 'paid', dueKobo: 0, receiptNumber: 'R-000390' } },
      { id: 'lw-2', patientId: DEMO_PATIENT_ID, version: 1, status: 'accepted', testName: 'Malaria parasite test', acceptedAt: iso(-15 * MIN), priority: 'urgent',
        bill: { billId: 'bill-lw-2', status: 'unpaid', dueKobo: 350_000, receiptNumber: null } },
      // A walk-in sent by an outside doctor (POINT_OF_CARE_SPEC §4): `outside` lets "Send to doctor" fill in the email.
      { id: 'lw-3', patientId: 'a0000000-0000-4000-8000-000000000007', version: 1, status: 'accepted', testName: 'Fasting blood sugar', acceptedAt: iso(-8 * MIN), priority: 'routine',
        bill: { billId: 'bill-lw-3', status: 'unpaid', dueKobo: 250_000, receiptNumber: null },
        outside: { prescriberName: 'Dr Funmi Adeyemi', facilityName: 'Grace Family Clinic', writtenOn: iso(-1 * DAY).slice(0, 10), prescriberEmail: 'f.adeyemi@graceclinic.example', prescriberPhone: '+2348021112233', photoFileId: null } },
    ] }]
    case '/pharmacy/work-items': return [200, { items: pharmacyItems() }]
    case '/outreach/registration-cases/campaigns': return [200, outreachCampaigns()]
    case '/outreach/registration-cases': return [200, outreachCases()]
    case '/commercial/subscription': return [200, { organizationId: 'org-demo', productCode: 'provider', status: 'active', trialEndsAt: null, currentPeriodEndsAt: iso(32 * DAY), graceEndsAt: null, price: null, selfServePayment: false }]
    case '/commercial/invoices': return [200, { items: [] }]
    case '/ocr/jobs': return [200, { job: null }]
    default: return null
  }
}

// ------------------------------------------------------------------ admin --
const ADMIN_ACTOR = {
  accountId: 'admin-1', subject: 'staff:admin-1', displayName: 'Akorede Admin', email: 'admin@example.test',
  platformRoles: ['platform_super_admin'],
  platformPermissions: [
    'platform.admin.access', 'platform.audit.read', 'platform.control.manage', 'platform.control.read', 'platform.dashboard.read',
    'platform.demo.manage', 'platform.demo.read', 'platform.facility.manage', 'platform.facility.read', 'platform.facility.unlock',
    'platform.identity-review.read', 'platform.integration.manage', 'platform.integration.read', 'platform.integration.test',
    'platform.mfa.reset', 'platform.operations.read', 'platform.pricing.manage', 'platform.pricing.read', 'platform.principal.export',
    'platform.principal.manage', 'platform.principal.read', 'platform.role.manage', 'platform.session.revoke', 'platform.workforce.manage',
  ],
}
const adminGrant = () => ({ actor: { ...ADMIN_ACTOR, kind: 'platform', sessionId: 's1' }, expiresAt: iso(8 * 60 * MIN), idleExpiresAt: iso(15 * MIN) })
const FACILITY_UUID = '0f8c6d2e-4b1a-4c3d-9e5f-1a2b3c4d5e6f'
const adminFacilities = [
  { id: FACILITY_UUID, organizationId: 'org-1', organizationName: 'Lagos Health', name: 'Ikeja Clinic', code: 'IKJ', status: 'verified', statusReason: null, statusChangedAt: null, createdAt: '2026-09-01T09:00:00.000Z', membershipCount: 4, version: 3 },
  { id: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d', organizationId: 'org-2', organizationName: 'Reddington Group', name: 'Reddington Lekki', code: 'RDL', status: 'pending', statusReason: null, statusChangedAt: null, createdAt: '2026-10-12T09:00:00.000Z', membershipCount: 1, version: 1 },
]

/** `GET /admin/overview/activity?days=` sample: names, emails and Health IDs already shortened, and uploads named by kind only, as the backend sends them. */
function adminActivity(days) {
  const scale = days / 30
  const n = value => Math.round(value * scale)
  const daily = Array.from({ length: days }, (_, index) => {
    const date = new Date(now().getTime() - (days - 1 - index) * DAY).toISOString().slice(0, 10)
    return { date, signups: 1 + ((index * 7) % 5) + Math.floor(index / Math.max(1, days / 4)), activeAccounts: 70 + ((index * 13) % 40) + index }
  })
  return {
    days, generatedAt: iso(),
    people: { accounts: 341, verifiedPct: 96, profilesCompletePct: 78, activeInPeriod: Math.min(341, n(188)), sharedWithFacility: 214, accessPins: 146, newInPeriod: n(64), prevNewInPeriod: n(53) },
    // null: a figure identity-api cannot measure yet (the page says "Not measured yet", never 0), as it sends them today.
    care: { healthRecords: null, visits: n(486), labRequests: null, prescriptions: null, emergencyAccess: n(31), outreachSignups: n(58) },
    migrateAsk: { pagesRead: n(1140), recordsMoved: null, questionsAnswered: null, answersWithSourcesPct: null },
    daily,
    registrationsCompleted: { total: n(51), byDay: daily.map(({ date, signups }) => ({ day: date, count: Math.max(0, signups - 1) })) },
    appointmentsBooked: { total: n(96), byDay: daily.map(({ date }, index) => ({ day: date, count: 2 + ((index * 5) % 4) })) },
    activeAccounts: { daily: daily.map(({ date, activeAccounts }) => ({ day: date, count: activeAccounts })) },
    webVisits: adminWebVisits(daily),
    recentSignups: [
      { name: 'Amina Y.', email: 'am***@gmail.com', healthId: 'HID-7K…M9', profilePct: 100, status: 'verified', createdAt: iso(-12 * MIN) },
      { name: 'Chukwudi E.', email: 'ch***@yahoo.com', healthId: 'HID-Q4…X2', profilePct: 86, status: 'verified', createdAt: iso(-48 * MIN) },
      { name: 'Folake B.', email: 'fo***@gmail.com', healthId: 'HID-M9…A4', profilePct: 100, status: 'verified', createdAt: iso(-2 * 60 * MIN) },
      { name: 'Ibrahim A.', email: 'ib***@outlook.com', healthId: 'HID-3T…K7', profilePct: 72, status: 'pending', createdAt: iso(-3 * 60 * MIN) },
      { name: 'Ngozi O.', email: 'ng***@gmail.com', healthId: 'HID-W8…P1', profilePct: 58, status: 'pending', createdAt: iso(-5 * 60 * MIN) },
    ],
    recentUploads: [
      { document: 'PDF', patient: 'Amina Y.', facility: 'Pilot hospital', sizeBytes: 1258291, scan: 'clean', createdAt: iso(-20 * MIN) },
      { document: 'Word', patient: 'Chukwudi E.', facility: 'Pilot hospital', sizeBytes: 655360, scan: 'clean', createdAt: iso(-60 * MIN) },
      { document: 'Image', patient: 'Folake B.', facility: 'Pilot clinic', sizeBytes: 3565158, scan: 'pending', createdAt: iso(-2 * 60 * MIN) },
      { document: 'Image', patient: 'Ibrahim A.', facility: 'Pilot clinic', sizeBytes: 839680, scan: 'clean', createdAt: iso(-4 * 60 * MIN) },
    ],
  }
}

/**
 * The System health snapshot (monitoring plan, 3 Dec 2026), shaped as identity-api's GET /admin/operations/health:
 * every section on its own, one firing alarm and one section (cost) not set up, so each state of the page shows.
 */
function adminHealth() {
  const ok = data => ({ state: 'ok', data })
  return {
    generatedAt: iso(),
    alarms: ok({ firingCount: 1, okCount: 41, firing: [{ name: 'hid-staging-appointment-reminder-sweep-heartbeat', group: 'jobs', since: iso(-35 * MIN) }] }),
    services: ok({ items: [
      { name: 'identity-api', running: 2, desired: 2 }, { name: 'ehr-api', running: 2, desired: 2 }, { name: 'notification-api', running: 1, desired: 1 },
      { name: 'notification-worker', running: 1, desired: 1 }, { name: 'ocr-worker', running: 1, desired: 1 }, { name: 'gateway', running: 2, desired: 2 },
    ] }),
    errors: ok({ windowHours: 24, byService: [{ service: 'identity-api', serverErrors: 0 }, { service: 'ehr-api', serverErrors: 3 }, { service: 'gateway', serverErrors: 3 }], gatewayErrorRatePct: 0.02 }),
    messages: ok({ failed24h: 2, byCode: [{ code: 'PATIENT_RECIPIENT_LOOKUP_FAILED', count: 1 }, { code: 'OTP_SEND_FAILED', count: 1 }] }),
    abnormalities: ok({ windowHours: 24, total: 5, byCode: [{ code: 'OTP_SEND_FAILED', count: 3 }, { code: 'NIN_CHECK_FAILED', count: 2 }] }),
    events: ok({ pending: 4, retrying: 0, failedTerminal: 0 }),
    jobs: ok({ items: [
      { name: 'consultation-draft-sweep', lastCompletedAt: iso(-6 * MIN), state: 'ok' },
      { name: 'appointment-reminder-sweep', lastCompletedAt: iso(-41 * MIN), state: 'late' },
      // off: Terraform makes no alarm for a sweep whose service runs no tasks (here outreach at desired 0).
      { name: 'outreach-retention-sweep', lastCompletedAt: null, state: 'off' },
      { name: 'patient-lifecycle-sweep', lastCompletedAt: iso(-4 * MIN), state: 'ok' },
      { name: 'verification-quota-prune', lastCompletedAt: iso(-50 * MIN), state: 'ok' },
    ] }),
    database: ok({ cpuPct: 14.2, freeStorageGiB: 71.5, connections: 38 }),
    backups: ok({ lastJobAt: iso(-7 * 60 * MIN), lastState: 'COMPLETED' }),
    documentScanning: ok({ pending: null, threatsFound: 0, needsPerson: 0 }),
    release: ok({ backend: { releaseId: 'r-20261202-1', status: 'deployed', at: iso(-20 * 60 * MIN) }, website: { releaseId: 'w-20261202-3', status: 'deployed', at: iso(-18 * 60 * MIN) } }),
    securityScan: ok({ status: 'clean', generatedAt: iso(-9 * 60 * MIN), scannedCount: 12, notScannedCount: 0, grypeDbBuilt: iso(-20 * 60 * MIN),
      approvalsExpireAt: '2026-12-12', findingsHigh: 0, findingsCritical: 0 }),
    cost: { state: 'unavailable', reason: 'NOT_CONFIGURED' },
  }
}

/** The public website's visits (Cloudflare Web Analytics), as the activity answer's webVisits carries them. */
function adminWebVisits(daily) {
  const byDay = daily.map(({ date }, index) => ({ day: date, visits: 40 + ((index * 17) % 30), pageViews: 95 + ((index * 23) % 60) }))
  const visits = byDay.reduce((sum, day) => sum + day.visits, 0)
  const pageViews = byDay.reduce((sum, day) => sum + day.pageViews, 0)
  return { state: 'ok', data: {
    visits, pageViews, byDay,
    countries: [{ country: 'NG', visits: Math.round(visits * 0.82) }, { country: 'GB', visits: Math.round(visits * 0.07) },
      { country: 'US', visits: Math.round(visits * 0.05) }, { country: 'GH', visits: Math.round(visits * 0.03) }],
    topPages: [{ path: '/', pageViews: Math.round(pageViews * 0.4) }, { path: '/pricing', pageViews: Math.round(pageViews * 0.14) },
      { path: '/products/ehr', pageViews: Math.round(pageViews * 0.11) }, { path: '/blog/:id', pageViews: Math.round(pageViews * 0.08) }],
    referrers: [{ host: 'google.com', visits: Math.round(visits * 0.31) }, { host: 'linkedin.com', visits: Math.round(visits * 0.06) }],
    directVisits: Math.round(visits * 0.52),
  } }
}

function adminRoute(method, path, request = {}) {
  if (method === 'GET' && path === '/admin/overview/activity') {
    const days = Number(request.query?.get?.('days') ?? 30)
    return [7, 30, 90].includes(days) ? [200, adminActivity(days)] : [400, { code: 'VALIDATION_FAILED', status: 400, detail: 'days must be 7, 30 or 90' }]
  }
  if (method === 'GET' && path === '/admin/operations/health') return [200, adminHealth()]
  if (method === 'POST' && path === '/auth/admin/refresh') return [200, adminGrant()]
  if (method === 'POST' && path === '/auth/admin/logout') return [204, null]
  if (method === 'POST' && path === '/admin/principals/search') return [200, { items: [], page: 1, pageSize: 25, total: 0 }]
  if (method !== 'GET') return null
  if (/^\/admin\/facilities\/[^/]+\/assisted-registration$/.test(path)) {
    return [200, { facilityId: path.split('/')[3], designated: false, status: null, addressLine: null, town: null, lga: null, state: null, hours: null, reason: null, version: 0, updatedAt: null }]
  }
  if (/^\/admin\/facilities\/[^/]+$/.test(path)) {
    const found = adminFacilities.find(f => f.id === path.split('/')[3])
    return found ? [200, found] : null
  }
  if (/^\/admin\/integrations\/[^/]+\/audit$/.test(path)) return [200, { items: [] }]
  switch (path) {
    case '/admin/session': return [200, { actor: ADMIN_ACTOR }]
    case '/admin/mfa': return [200, {
      enrolled: true, factorType: 'totp', activatedAt: '2026-10-01T09:00:00.000Z', lastUsedAt: iso(-60 * MIN), recoveryCodesRemaining: 8,
      session: { mfaVerifiedAt: iso(-60 * MIN), mfaMethod: 'totp', stepUpExpiresAt: null, idleExpiresAt: iso(15 * MIN), absoluteExpiresAt: iso(8 * 60 * MIN) },
    }]
    case '/admin/overview': return [200, { registeredPatients: 12480, facilities: 29, verifiedFacilities: 12, suspendedFacilities: 1, activeStaffMemberships: 214, pendingIdentityReviews: 3 }]
    case '/admin/approvals': return [200, { items: [
      { id: 'request-1', action: 'platform_role.grant', roleCode: 'platform_super_admin', targetAccountId: 'account-c', targetEmail: 'c@example.test', targetDisplayName: 'Chidi Operator', reason: 'Second on-call Super Admin', status: 'pending', requestedBy: 'admin-a', requestedAt: iso(-3 * 60 * MIN), expiresAt: iso(21 * 60 * MIN), decidedBy: null, decidedAt: null, decisionReason: null, executedAt: null, version: 1 },
    ], nextCursor: null }]
    case '/admin/organization-applications': return [200, { items: [
      { applicationId: 'app-1', productCode: 'ehr', organizationName: 'Ikeja Care Ltd', organizationType: 'clinic', cacHint: 'RC••••56', administratorName: 'Bola Admin', administratorEmail: 'bola@example.test', status: 'ready_for_review', verificationResult: 'verified', verifiedOrganizationName: 'IKEJA CARE LIMITED', verifiedEntityType: 'Limited company', verifiedRegistrationDate: '2015-04-01', verifiedAddress: '1 Allen Avenue, Ikeja', verifiedRegistryStatus: 'active', profileCompanyName: 'Ikeja Care Ltd', profileEntityType: null, profileRegistrationDate: null, profileAddress: null, profileRegistryStatus: null, profileState: 'complete', fieldSources: { companyName: 'qoreid' }, createdAt: '2026-10-01T09:00:00.000Z', verifiedAt: '2026-10-02T09:00:00.000Z', reviewedAt: null, version: 5 },
    ] }]
    case '/admin/demo-requests': return [200, { items: [
      { id: 'd1', contactName: 'Tolu Adeyemi', contactEmail: 'tolu@example.test', contactPhone: null, contactRole: 'Medical Director', organizationName: 'Surulere Family Clinic', organizationType: 'clinic', productCode: 'ehr', message: null, sourcePage: '/', sourceSection: null, ctaLabel: null, status: 'new', createdAt: iso(-1 * DAY), version: 1 },
    ], nextCursor: null }]
    case '/admin/integrations': return [200, {
      items: [{ provider: 'ses', name: 'AWS SES', enabled: true, health: 'healthy', managementMode: 'dashboard', availableActions: ['pause', 'configure'], capabilities: ['email'], activeCapabilities: ['email'], operationGates: [{ operation: 'send', state: 'available', detail: 'Ready to send' }], configuration: { fromAddress: 'no-reply@example.test' }, credential: { state: 'configured', rotationSupported: false }, lastTestedAt: null, lastSuccessfulTestAt: null, lastFailedTestAt: null, version: 7 }],
      capabilities: [{ capability: 'email', activeProvider: 'ses', fallbackProvider: null, eligibleProviders: ['ses'], version: 1 }],
    }]
    case '/admin/facilities': return [200, { items: adminFacilities, page: 1, pageSize: 25, total: adminFacilities.length }]
    case '/admin/identity/reviews': return [200, { items: [], page: 1, pageSize: 25, total: 0 }]
    case '/admin/clinician-applications': return [200, { items: [], nextCursor: null }]
    case '/admin/audit/events': return [200, { items: [
      { sequenceId: '7', eventId: 'event-7', occurredAt: iso(-4 * 60 * MIN), correlationId: 'corr-7', actorType: 'staff', actorSubject: 'staff:admin-1', facilityId: FACILITY_UUID, action: 'admin.facility.status.request', outcome: 'success', resourceType: 'facility', resourceId: FACILITY_UUID, purposeOfUse: 'operations', reason: 'Licence verified', sourceSystem: 'hid' },
    ], nextBeforeSequenceId: null }]
    case '/admin/sessions': return [200, { accountId: 'admin-1', items: [
      { sessionId: 's1', familyId: 'family-s1', kind: 'platform', authenticationMethod: 'password', signedInAt: iso(-60 * MIN), lastRefreshedAt: iso(-5 * MIN), idleExpiresAt: iso(15 * MIN), absoluteExpiresAt: iso(8 * 60 * MIN), mfaVerifiedAt: iso(-60 * MIN), mfaMethod: 'totp', lastStepUpAt: null, sourceIp: '203.0.113.7', current: true },
    ] }]
    case '/admin/operations/services': return [200, { checkedAt: iso(), services: ['gateway', 'identity', 'ehr', 'lab', 'pharmacy'].map(service => ({ service, state: 'healthy', checkedAt: iso(), code: null })) }]
    case '/admin/operations/events': return [200, { state: 'healthy', code: null, metrics: null, failures: [] }]
    case '/admin/controls': return [200, [{ controlKey: 'maintenance_mode', enabled: false, reason: 'Normal operation', updatedAt: '2026-10-01T09:00:00.000Z', version: 3 },
      // Open sign-up on outreach.: seeded off.
      { controlKey: 'outreach_organiser_signup_enabled', enabled: false, reason: 'Seeded off', updatedAt: '2026-11-11T09:00:00.000Z', version: 1 }]]
    case '/admin/pricing': return [200, {
      products: [{ slug: 'ehr', name: 'EHR', status: 'active', version: 1 }],
      prices: [{ product_slug: 'ehr', context: 'per_facility', visibility: 'fixed', amount_minor: 5000000, currency: 'NGN', billing_period: 'monthly', unit: null, active: true, version: 1 }],
    }]
    default: return null
  }
}


// Optional features that are off in the default build: the UI hides them on a 404, so they are not backend needs.
export const EXPECTED_404 = new Set(['GET /ehr/me/imported-history', 'GET /identity/me/web-push', 'GET /identity/me/photo'])

/** The workspace a request belongs to, from its path and the path of the page asking. */
export function workspaceFor(path, pagePath, forced) {
  if (path.startsWith('/admin/') || path.startsWith('/auth/admin/')) return 'admin'
  if (forced === 'patient' || forced === 'provider') return forced
  return pagePath.startsWith('/provider') ? 'provider' : 'patient'
}

/**
 * Answers one gateway request. `path` is the part after /api/v1, without query. `request` may carry the parsed JSON
 * `body` and the `query` (URLSearchParams); the point-of-care writes need the body.
 * Returns { status, body, headers } or null when the mock has no answer.
 */
// ---------------------------------------------------------- point of care --
// docs/POINT_OF_CARE_SPEC.md (proposed, not served by hid-system yet): payment setup, the price list, bills and their
// payments, receipts and end of day, for the provider workspace. Payments, items and the day are kept in this process's
// memory for the session (a reload of the preview starts again). Health ID records payments; it never moves money.
// A write needs its JSON body: the in-page preview passes it; the Node server reads none, so there a write is refused
// 400 MOCK_BODY_NOT_RECEIVED rather than saving something that was not sent.
const pocKobo = naira => Math.round(naira * 100)
const pocSettings = {
  wherePaid: 'both', methods: ['cash', 'pos', 'transfer', 'hmo', 'waiver'],
  payBefore: { pharmacy: true, lab: true }, allowDeferredFor: ['emergency', 'inpatient'],
  transferAccount: { bankName: 'Zenith Bank', accountName: 'Demo Hospital Ltd', accountNumber: '1012345678' },
  hmos: [{ id: 'hmo-nhia', name: 'NHIA' }, { id: 'hmo-hygeia', name: 'Hygeia HMO' }, { id: 'hmo-axa', name: 'AXA Mansard Health' }, { id: 'hmo-leadway', name: 'Leadway Health' }],
  receiptFooter: 'Thank you. Keep this receipt: the pharmacy or lab will ask for it.',
  // End of day (§7): each till has its own day here; 'facility' and 'cashier' can be tried from Payment setup.
  dayCloseBy: 'till', tills: [{ id: 'till-pharmacy', name: 'Pharmacy till' }, { id: 'till-lab', name: 'Lab till' }],
  version: 3,
}
const pocItem = (id, kind, name, extra, cash, hmo = {}) => ({
  id, kind, name, strength: null, form: null, packSize: null, imageUrl: null, prescriptionOnly: kind === 'drug', active: true, version: 1, ...extra,
  prices: { cashKobo: pocKobo(cash), hmo: Object.entries(hmo).map(([hmoId, amount]) => ({ hmoId, amountKobo: pocKobo(amount) })) },
})
const pocCatalogue = [
  pocItem('cat-amox', 'drug', 'Amoxicillin', { strength: '500 mg', form: 'capsule', packSize: 'Strip of 10' }, 1200, { 'hmo-nhia': 900, 'hmo-hygeia': 1100 }),
  pocItem('cat-pcm-syr', 'drug', 'Paracetamol syrup', { strength: '120 mg/5 ml', form: 'liquid', packSize: '60 ml bottle', prescriptionOnly: false }, 1200, { 'hmo-nhia': 800 }),
  pocItem('cat-salb', 'drug', 'Salbutamol inhaler', { strength: '100 mcg', form: 'inhaler', packSize: '200 doses' }, 4500, { 'hmo-hygeia': 4000, 'hmo-axa': 4200 }),
  pocItem('cat-ceft', 'drug', 'Ceftriaxone', { strength: '1 g', form: 'injection', packSize: 'Vial' }, 8500, { 'hmo-nhia': 6500, 'hmo-leadway': 8000 }),
  pocItem('cat-metf', 'drug', 'Metformin', { strength: '500 mg', form: 'tablet', packSize: 'Strip of 30' }, 1500, { 'hmo-nhia': 1000 }),
  pocItem('cat-hc', 'drug', 'Hydrocortisone cream', { strength: '1%', form: 'cream', packSize: '15 g tube' }, 2000),
  pocItem('cat-al', 'drug', 'Artemether/Lumefantrine', { strength: '80/480 mg', form: 'tablet', packSize: 'Pack of 6' }, 3500, { 'hmo-nhia': 2500, 'hmo-hygeia': 3200 }),
  pocItem('cat-vitc', 'drug', 'Vitamin C', { strength: '100 mg', form: 'tablet', packSize: 'Strip of 10', prescriptionOnly: false }, 500),
  pocItem('cat-fbc', 'lab_test', 'Full blood count', { packSize: 'Blood, EDTA tube' }, 4000, { 'hmo-nhia': 3000, 'hmo-hygeia': 3800 }),
  pocItem('cat-widal', 'lab_test', 'Widal test', { packSize: 'Blood' }, 3000),
  pocItem('cat-mp', 'lab_test', 'Malaria parasite test', { packSize: 'Blood film' }, 3500, { 'hmo-nhia': 2500 }),
  pocItem('cat-fbs', 'lab_test', 'Fasting blood sugar', { packSize: 'Blood, fluoride tube' }, 2500, { 'hmo-axa': 2300 }),
  pocItem('cat-ua', 'lab_test', 'Urinalysis', { packSize: 'Urine, clean catch' }, 2000),
  pocItem('cat-preg', 'lab_test', 'Pregnancy test, urine', { packSize: 'Urine' }, 1500),
  pocItem('cat-psa', 'lab_test', 'Prostate test (PSA)', { packSize: 'Blood, plain tube' }, 9000),
  pocItem('cat-hep', 'lab_test', 'Hepatitis B screen', { packSize: 'Blood, plain tube' }, 3000),
  pocItem('cat-dress', 'other', 'Wound dressing', { packSize: 'Per dressing' }, 3000, { 'hmo-leadway': 2700 }),
]
const POC_PATIENTS = {
  [DEMO_PATIENT_ID]: ['Adaeze Okafor', 'HID-ZDEMAAA2'],
  'a0000000-0000-4000-8000-000000000002': ['Musa Ibrahim', 'HID-MUSA4821'],
  'a0000000-0000-4000-8000-000000000003': ['Ngozi Eze', 'HID-NGOZ7710'],
  'a0000000-0000-4000-8000-000000000004': ['Abubakar Bello', 'HID-ABUB3392'],
  'a0000000-0000-4000-8000-000000000005': ['Funke Adebayo', 'HID-FUNK2054'],
  'a0000000-0000-4000-8000-000000000006': ['Emeka Nwosu', 'HID-EMEK6618'],
  'a0000000-0000-4000-8000-000000000007': ['Halima Yusuf', 'HID-HALI9043'],
}
/** Names by Health ID: the demo patients and anyone given a Health ID at a walk-in, so a bill shows their name. */
const POC_HID_NAMES = Object.fromEntries(Object.values(POC_PATIENTS).map(([name, hid]) => [hid, name]))

// Facility registration (served by hid-system: NIN check → case → approve new or link existing → enroll), as the
// Registration page and a walk-in's "New Health ID" use it. Cases live in memory. A last name the demo patients share
// (Okafor, Ibrahim, Eze…) answers a possible match, so "This is them" / "Someone new" can be tried; anyone else, none.
const registrationCases = new Map()
let registrationSeq = 1
const newHid = () => `HID-${Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('')}`
function registrationRoute(method, path, { body } = {}) {
  if (method === 'POST' && path === '/identity/nin/resolve') {
    if (!body) return NO_BODY()
    if (!body.firstName || !body.lastName || !body.dateOfBirth) return pocProblem(400, 'VALIDATION_FAILED', 'Enter the name and date of birth.')
    if (body.nin !== undefined && !/^\d{11}$/.test(body.nin)) return pocProblem(400, 'VALIDATION_FAILED', 'Enter the 11 digit NIN.')
    const last = String(body.lastName).trim().toLowerCase()
    const candidates = Object.entries(POC_PATIENTS).filter(([, [name]]) => name.toLowerCase().split(' ').at(-1) === last)
      .map(([patientId, [fullName]]) => ({ patientId, fullName, dateOfBirth: patientId === DEMO_PATIENT_ID ? '1991-03-04' : null }))
    const caseId = `00000000-0000-4000-8000-${String(registrationSeq++).padStart(12, '0')}`
    const found = { caseId, status: candidates.length ? 'review_required' : 'pending_new_identity_approval', version: 1,
      candidateCount: candidates.length, candidates, fullName: `${String(body.firstName).trim()} ${String(body.lastName).trim()}` }
    registrationCases.set(caseId, found)
    const { fullName: _name, ...view } = found
    return [201, view]
  }
  const casePath = /^\/identity\/registration-cases\/([^/]+)(\/(approve-new|link-existing|enroll))?$/.exec(path)
  if (!casePath) return null
  const found = registrationCases.get(decodeURIComponent(casePath[1]))
  if (!found) return pocProblem(404, 'IDENTITY_REGISTRATION_CASE_NOT_FOUND', 'No such registration.')
  const view = () => { const { fullName: _name, ...rest } = found; return rest }
  const action = casePath[3]
  if (!action) return method === 'GET' ? [200, view()] : null
  if (method !== 'POST') return null
  if (!body) return NO_BODY()
  if (body.expectedVersion !== undefined && body.expectedVersion !== found.version) return pocProblem(409, 'VERSION_CONFLICT', 'The registration changed.')
  if (action === 'approve-new') {
    if (!['pending_new_identity_approval', 'review_required'].includes(found.status)) return pocProblem(409, 'IDENTITY_REGISTRATION_INVALID_STATE', 'This registration is already decided.')
    const hid = newHid()
    Object.assign(found, { status: 'approved_new_identity', version: found.version + 1, patient: { patientId: crypto.randomUUID(), hid } })
    POC_HID_NAMES[hid] = found.fullName
    return [200, view()]
  }
  if (action === 'link-existing') {
    const candidate = found.candidates.find(entry => entry.patientId === body.patientId)
    if (found.status !== 'review_required' || !candidate) return pocProblem(409, 'IDENTITY_REGISTRATION_INVALID_STATE', 'Pick one of the matches.')
    Object.assign(found, { status: 'linked_existing', version: found.version + 1, patient: { patientId: candidate.patientId, hid: POC_PATIENTS[candidate.patientId][1] } })
    return [200, view()]
  }
  if (!found.patient) return pocProblem(409, 'IDENTITY_REGISTRATION_INVALID_STATE', 'Give them a Health ID first.')
  if (!/^\S+@\S+\.\S+$/.test(body.email ?? '')) return pocProblem(400, 'VALIDATION_FAILED', 'Enter a valid email.')
  return [201, { patientId: found.patient.patientId, hid: found.patient.hid, contactVerificationRequired: true, replayed: false }]
}
const STAFF_NAME = 'Dr Tunde Bello'
let pocBillSeq = 400
let pocReceiptSeq = 391
let pocPaymentSeq = 1
const pocPayment = (method, amount, extra = {}) => ({
  id: `pay-${pocPaymentSeq++}`, method, amountKobo: pocKobo(amount), reference: null, hmoId: null, waivedBy: null, reason: null,
  receivedBy: STAFF_NAME, receivedAt: iso(-90 * MIN), voided: false, status: method === 'transfer' ? 'pending_check' : 'recorded', ...extra,
})
function pocBill(id, source, patientId, lines, { status = 'unpaid', payments = [], receiptNumber = null, ago = 30 } = {}) {
  const billLines = lines.map(([catId, quantity, workItemId = null], index) => {
    const found = pocCatalogue.find(entry => entry.id === catId)
    return { id: `${id}-l${index + 1}`, catalogueItemId: catId, name: [found.name, found.strength].filter(Boolean).join(' '), quantity,
      unitKobo: found.prices.cashKobo, totalKobo: found.prices.cashKobo * quantity, workItemId }
  })
  const patient = patientId ? { patientId, displayName: POC_PATIENTS[patientId][0], healthId: POC_PATIENTS[patientId][1] } : null
  const bill = { id, number: `B-000${pocBillSeq++}`, source, status, patient, lines: billLines, totalKobo: 0, paidKobo: 0, dueKobo: 0,
    payments, receiptNumber, createdAt: iso(-ago * MIN), version: 1 }
  return settleBill(bill, status)
}
/** Totals from the lines and the payments that stand; the status follows unless the bill is deferred or void. */
function settleBill(bill, keep) {
  bill.totalKobo = bill.lines.reduce((sum, line) => sum + line.totalKobo, 0)
  bill.paidKobo = bill.payments.filter(payment => !payment.voided).reduce((sum, payment) => sum + payment.amountKobo, 0)
  bill.dueKobo = Math.max(0, bill.totalKobo - bill.paidKobo)
  bill.status = keep === 'deferred' || keep === 'void' ? keep : bill.dueKobo === 0 ? 'paid' : bill.paidKobo > 0 ? 'part_paid' : 'unpaid'
  return bill
}
const POC_PID = 'a0000000-0000-4000-8000-00000000000'
const pocBills = [
  pocBill('bill-rx-1', 'pharmacy', DEMO_PATIENT_ID, [['cat-amox', 2, 'rx-1']], { payments: [pocPayment('pos', 2400, { reference: '402911736055' })], receiptNumber: 'R-000388', ago: 30 }),
  pocBill('bill-rx-2', 'pharmacy', `${POC_PID}2`, [['cat-pcm-syr', 1, 'rx-2']], { ago: 20 }),
  pocBill('bill-rx-3', 'pharmacy', `${POC_PID}3`, [['cat-salb', 1, 'rx-3']], { ago: 14 }),
  pocBill('bill-rx-4', 'pharmacy', DEMO_PATIENT_ID, [['cat-ceft', 1, 'rx-4']], { status: 'deferred', ago: 10 }),
  pocBill('bill-rx-5', 'pharmacy', `${POC_PID}4`, [['cat-metf', 1, 'rx-5']], { ago: 7 }),
  pocBill('bill-rx-6', 'pharmacy', `${POC_PID}5`, [['cat-hc', 1, 'rx-6']], { payments: [pocPayment('cash', 2000)], receiptNumber: 'R-000371', ago: 130 }),
  pocBill('bill-rx-7', 'pharmacy', `${POC_PID}6`, [['cat-al', 1, 'rx-7']], { payments: [pocPayment('cash', 1500, { receivedAt: iso(-3 * MIN) })], ago: 4 }),
  pocBill('bill-lw-1', 'lab', DEMO_PATIENT_ID, [['cat-fbc', 1, 'lw-1']], { payments: [pocPayment('hmo', 3000, { hmoId: 'hmo-nhia', reference: 'NHIA-77120' }), pocPayment('cash', 1000)], receiptNumber: 'R-000390', ago: 42 }),
  pocBill('bill-lw-2', 'lab', DEMO_PATIENT_ID, [['cat-mp', 1, 'lw-2']], { ago: 16 }),
  pocBill('bill-lw-3', 'lab', `${POC_PID}7`, [['cat-fbs', 1, 'lw-3'], ['cat-fbc', 1, 'lw-3b'], ['cat-mp', 1, 'lw-3c'], ['cat-widal', 1, 'lw-3d']], { ago: 9 }),
  pocBill('bill-otc-1', 'pharmacy', null, [['cat-vitc', 2], ['cat-pcm-syr', 1]], { ago: 2 }),
  pocBill('bill-lab-ua', 'lab', `${POC_PID}2`, [['cat-ua', 1], ['cat-fbc', 1]], { payments: [pocPayment('transfer', 6000, { reference: 'FBN/0091/7723', receivedAt: iso(-25 * MIN) })], receiptNumber: 'R-000389', ago: 28 }),
]
// The days open now, whoever's they are (the facility's, a cashier's or a till's), and those closed, newest last.
const pocTodayAt = (hours, minutes = 0) => new Date(new Date().setHours(hours, minutes, 0, 0)).toISOString()
const pocOpenShifts = [
  { id: 'shift-1', scope: 'till', tillId: 'till-pharmacy', tillName: 'Pharmacy till', cashierName: STAFF_NAME, openedBy: STAFF_NAME,
    openedAt: pocTodayAt(8), closedAt: null, openingCashKobo: pocKobo(20000) },
]
const pocClosedShifts = [
  { id: 'shift-0', scope: 'cashier', tillId: null, tillName: null, cashierName: 'Amaka Obi', openedBy: 'Amaka Obi', openedAt: pocTodayAt(7),
    closedAt: pocTodayAt(7, 50), openingCashKobo: pocKobo(5000), totals: ['cash', 'pos', 'transfer', 'hmo', 'waiver'].map(method => ({ method, count: method === 'cash' ? 2 : 0, amountKobo: method === 'cash' ? pocKobo(7500) : 0 })),
    expectedCashKobo: pocKobo(12500), countedCashKobo: pocKobo(12300), differenceKobo: pocKobo(-200), unpaidBills: { count: 0, amountKobo: 0 }, deferredBills: { count: 0, amountKobo: 0 }, note: 'Gave change twice.' },
]
let pocShiftSeq = 2
/** Whose day a request means, by the facility's setup: the facility's, this cashier's, or the till asked for. */
function pocShiftMatch(tillId) {
  const by = pocSettings.dayCloseBy ?? 'facility'
  if (by === 'till') return shift => shift.scope === 'till' && shift.tillId === tillId
  if (by === 'cashier') return shift => shift.scope === 'cashier' && shift.cashierName === STAFF_NAME
  return shift => shift.scope === 'facility'
}

/** The day as the screen reads it: totals of the payments that stand since it opened. */
function shiftView(shift) {
  const since = Date.parse(shift.openedAt)
  const until = shift.closedAt ? Date.parse(shift.closedAt) : Infinity
  const payments = pocBills.flatMap(bill => bill.payments).filter(payment => !payment.voided && Date.parse(payment.receivedAt) >= since && Date.parse(payment.receivedAt) <= until)
  const totals = ['cash', 'pos', 'transfer', 'hmo', 'waiver'].map(method => {
    const these = payments.filter(payment => payment.method === method)
    return { method, count: these.length, amountKobo: these.reduce((sum, payment) => sum + payment.amountKobo, 0) }
  })
  const expectedCashKobo = shift.openingCashKobo + totals.find(total => total.method === 'cash').amountKobo
  const of = status => pocBills.filter(bill => status.includes(bill.status))
  const sum = bills => ({ count: bills.length, amountKobo: bills.reduce((total, bill) => total + bill.dueKobo, 0) })
  return { ...shift, totals, expectedCashKobo, countedCashKobo: shift.countedCashKobo ?? null, differenceKobo: shift.differenceKobo ?? null,
    unpaidBills: sum(of(['unpaid', 'part_paid'])), deferredBills: sum(of(['deferred'])) }
}
/** Keeps the pharmacy queue's bill summary (its work items' `bill`) in step with a bill paid here. */
function syncWorkItemBill(bill) {
  // Every line's work item: a paper prescription with several drugs has one bill for all of them.
  for (const workItemId of bill.lines.map(line => line.workItemId).filter(Boolean)) {
    if (typeof pharmacyBills !== 'undefined' && pharmacyBills[workItemId]) {
      pharmacyBills[workItemId] = { billId: bill.id, status: bill.status, dueKobo: bill.dueKobo, receiptNumber: bill.receiptNumber }
    }
  }
}
const pocProblem = (status, code, detail) => [status, { type: 'about:blank', title: code, status, code, detail }]
const NO_BODY = () => pocProblem(400, 'MOCK_BODY_NOT_RECEIVED', 'The mock gateway did not receive what was sent, so nothing was saved. Use the in-page preview to try saving.')
const pocBump = record => { record.version += 1; return record }

// Stock, walk-ins and result shares (same spec, §4–§6), kept in memory like the rest.
const pocDay = days => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10)
const pocStock = [
  ['cat-amox', 'capsules', 180, 100, [['AMX-2291', 210, 120], ['AMX-2307', 400, 60]]],
  ['cat-pcm-syr', 'bottles', 6, 10, [['PCS-118', 45, 6]]],
  ['cat-salb', 'inhalers', 14, 5, [['SAL-77', 300, 14]]],
  ['cat-ceft', 'vials', 0, 10, []],
  ['cat-metf', 'tablets', 420, 120, [['MTF-903', 25, 120], ['MTF-951', 500, 300]]],
  ['cat-hc', 'tubes', 9, 5, [['HC-12', 180, 9]]],
  ['cat-al', 'packs', 22, 10, [['AL-4410', 90, 22]]],
  ['cat-vitc', 'tablets', 600, 100, [['VC-31', 365, 600]]],
].map(([catId, unit, onHand, reorderLevel, batches]) => {
  const item = pocCatalogue.find(entry => entry.id === catId)
  return { catalogueItemId: catId, name: item.name, strength: item.strength, form: item.form, imageUrl: null, onHand, unit, reorderLevel,
    batches: batches.map(([batchNumber, days, quantity]) => ({ batchId: `${catId}-${batchNumber}`, batchNumber, expiresOn: pocDay(days), quantity })) }
})
const pocMovements = {}
const pocMove = (catId, change, kind, note = null) => { (pocMovements[catId] ??= []).unshift({ id: `mv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, change, kind, note, by: STAFF_NAME, at: iso() }) }
pocMove('cat-amox', 400, 'received', 'Invoice EMZ-5521'); pocMove('cat-amox', -21, 'dispensed'); pocMove('cat-ceft', -10, 'dispensed'); pocMove('cat-pcm-syr', -2, 'adjusted', 'Damaged')
let pocWalkInSeq = 1

/**
 * The pharmacy's own writes (POINT_OF_CARE_SPEC §4, the owner's order of 2026-10-31: work first, identity optional):
 * - POST /pharmacy/walk-in-orders: a counter sale (`counter: true`: no queue, handed over at the counter) or a paper
 *   prescription (queued under Prescriptions to pick). No customer, a name and phone, or a Health ID; a prescription-only
 *   item needs a Health ID or the doctor's prescription (`outside`).
 * - POST /pharmacy/sales/:billId/hand-over: the sale's items leave the shelf (first to expire first).
 * - POST /files/order-photos: a photo of the paper (multipart: the preview receives no body, and keeps no picture).
 */
function pharmacySaleRoute(path, body) {
  if (path === '/files/order-photos') return [201, { fileId: `file-${Date.now().toString(36)}` }]
  if (path === '/pharmacy/walk-in-orders') {
    if (!body) return NO_BODY()
    const lines = body.items ?? []
    const who = body.patient ?? { kind: 'anonymous' }
    if (lines.length === 0) return pocProblem(400, 'VALIDATION_FAILED', 'Add at least one item.')
    const items = lines.map(line => pocCatalogue.find(entry => entry.id === line.catalogueItemId))
    if (items.some(item => !item)) return pocProblem(404, 'COMMERCIAL_CATALOGUE_ITEM_NOT_FOUND', 'An item is no longer on the price list.')
    const needsRx = items.find(item => item.prescriptionOnly)
    if (needsRx && who.kind !== 'health_id' && !body.outside?.prescriberName) return pocProblem(422, 'PRESCRIPTION_REQUIRED', `${needsRx.name} needs the doctor’s prescription.`)
    const short = lines.find(line => { const stock = pocStock.find(entry => entry.catalogueItemId === line.catalogueItemId); return stock && stock.onHand < (Number(line.quantity) || 1) })
    if (short) return pocProblem(409, 'OUT_OF_STOCK', 'There isn’t enough in stock.')
    const seq = pocWalkInSeq++
    const counter = body.counter === true
    const workItemIds = counter ? [] : lines.map((_, index) => `rx-paper-${seq}-${index + 1}`)
    const bill = pocBill(`bill-walkin-${seq}`, 'pharmacy', null, lines.map((line, index) => [line.catalogueItemId, Number(line.quantity) || 1, workItemIds[index] ?? null]), { ago: 0 })
    const name = who.kind === 'health_id' ? POC_HID_NAMES[who.healthId] ?? who.healthId : typeof who.name === 'string' && who.name.trim() ? who.name.trim() : null
    bill.patient = name ? { patientId: null, displayName: name, healthId: who.kind === 'health_id' ? who.healthId : null } : null
    if (counter) bill.handedOverAt = null
    lines.forEach((line, index) => {
      const workItemId = workItemIds[index]
      if (!workItemId) return
      const item = items[index]
      const dose = /^\s*(\d+(?:\.\d+)?)\s*(.*)$/.exec(line.dose ?? '')
      const stock = pocStock.find(entry => entry.catalogueItemId === item.id)
      pharmacyPaperItems.unshift({ id: workItemId, patientId: null, version: 1, acceptedAt: iso(), medication: { display: [item.name, item.strength].filter(Boolean).join(' ') },
        doseQuantity: dose ? Number(dose[1]) : null, doseUnit: dose ? dose[2] || null : null, routeCode: 'oral', frequency: line.frequency ?? '', instructions: null,
        patient: { fullName: name ?? 'Walk-in customer', sex: null, dateOfBirth: null, healthIdLast4: who.kind === 'health_id' ? who.healthId.slice(-4) : null },
        outside: body.outside ?? null })
      pharmacyBills[workItemId] = { billId: bill.id, status: bill.status, dueKobo: bill.dueKobo, receiptNumber: null }
      if (stock) pharmacyStock[workItemId] = { onHand: stock.onHand, unit: stock.unit }
    })
    pocBills.unshift(bill)
    return [201, { workItemIds, bill }]
  }
  const handOver = /^\/pharmacy\/sales\/([^/]+)\/hand-over$/.exec(path)
  if (handOver) {
    const bill = pocBills.find(entry => entry.id === decodeURIComponent(handOver[1]))
    if (!bill || bill.source !== 'pharmacy') return pocProblem(404, 'COMMERCIAL_BILL_NOT_FOUND', 'No such sale.')
    if (bill.handedOverAt) return [200, { handedOverAt: bill.handedOverAt, bill }]
    if (pocSettings.payBefore.pharmacy && ['unpaid', 'part_paid'].includes(bill.status)) return pocProblem(409, 'PAYMENT_REQUIRED', 'This needs to be paid first.')
    for (const line of bill.lines) {
      const stock = pocStock.find(entry => entry.catalogueItemId === line.catalogueItemId)
      if (stock && stock.onHand < line.quantity) return pocProblem(409, 'OUT_OF_STOCK', 'There isn’t enough in stock.')
    }
    for (const line of bill.lines) {
      const stock = pocStock.find(entry => entry.catalogueItemId === line.catalogueItemId)
      if (!stock) continue
      let left = line.quantity
      for (const batch of [...stock.batches].sort((a, b) => a.expiresOn.localeCompare(b.expiresOn))) {
        const take = Math.min(batch.quantity, left)
        batch.quantity -= take
        left -= take
      }
      stock.onHand -= line.quantity
      pocMove(stock.catalogueItemId, -line.quantity, 'dispensed', `Sale ${bill.number}`)
    }
    bill.handedOverAt = iso()
    pocBump(bill)
    return [200, { handedOverAt: bill.handedOverAt, bill }]
  }
  return null
}
/** A time as the facility's day (the preview's local day), as `GET bills?date=` compares it. */
const pocLocalDay = value => { const day = new Date(value); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}` }

function pointOfCareExtraRoute(method, path, { body, query } = {}) {
  const q = (query?.get?.('q') ?? '').trim().toLowerCase()
  if (path === '/pharmacy/stock' && method === 'GET') {
    const filter = query?.get?.('filter')
    const soon = pocDay(90)
    const items = pocStock.filter(line => (!q || line.name.toLowerCase().includes(q))
      && (filter !== 'low' || line.onHand <= line.reorderLevel) && (filter !== 'expiring' || line.batches.some(batch => batch.expiresOn <= soon)))
    return [200, { items, nextPage: null, total: items.length }]
  }
  const movements = method === 'GET' && /^\/pharmacy\/stock\/([^/]+)\/movements$/.exec(path)
  if (movements) return [200, { items: pocMovements[decodeURIComponent(movements[1])] ?? [], nextPage: null }]
  if (method !== 'POST') return null
  if (path === '/pharmacy/stock/receipts') {
    if (!body) return NO_BODY()
    for (const line of body.lines ?? []) {
      const found = pocStock.find(entry => entry.catalogueItemId === line.catalogueItemId)
      if (!found) continue
      found.onHand += Number(line.quantity) || 0
      found.batches.push({ batchId: `${found.catalogueItemId}-${line.batchNumber}`, batchNumber: line.batchNumber, expiresOn: line.expiresOn, quantity: Number(line.quantity) || 0 })
      pocMove(found.catalogueItemId, Number(line.quantity) || 0, 'received', body.invoiceNumber ? `Invoice ${body.invoiceNumber}` : null)
    }
    return [201, { id: `rcv-${Date.now().toString(36)}`, receivedAt: iso() }]
  }
  if (path === '/pharmacy/stock/adjustments') {
    if (!body) return NO_BODY()
    const found = pocStock.find(entry => entry.catalogueItemId === body.catalogueItemId)
    if (!found) return pocProblem(404, 'PHARMACY_STOCK_ITEM_NOT_FOUND', 'No such item.')
    const batch = found.batches.find(entry => entry.batchId === body.batchId)
    const change = Number(body.change) || 0
    if (batch) batch.quantity = Math.max(0, batch.quantity + change)
    found.onHand = Math.max(0, found.onHand + change)
    pocMove(found.catalogueItemId, change, 'adjusted', body.note ?? body.reason ?? null)
    return [201, found]
  }
  const pharmacyAnswer = pharmacySaleRoute(path, body)
  if (pharmacyAnswer) return pharmacyAnswer
  if (path === '/pharmacy/walk-in-orders' || path === '/lab/walk-in-requests') {
    if (!body) return NO_BODY()
    const lab = path.startsWith('/lab')
    const lines = (lab ? body.tests : body.items) ?? []
    const who = body.patient ?? { kind: 'anonymous' }
    const id = `bill-walkin-${pocWalkInSeq++}`
    const workItemIds = lines.map((_, index) => `${lab ? 'lw' : 'rx'}-walkin-${pocWalkInSeq}-${index + 1}`)
    const bill = pocBill(id, lab ? 'lab' : 'pharmacy', null, lines.map((line, index) => [line.catalogueItemId, lab ? 1 : Number(line.quantity) || 1, workItemIds.at(index)]), { ago: 0 })
    bill.patient = who.kind === 'anonymous' ? null : { patientId: null, displayName: POC_HID_NAMES[who.healthId] ?? who.healthId, healthId: who.kind === 'health_id' ? who.healthId : null }
    pocBills.unshift(bill)
    return [201, { workItemIds, bill }]
  }
  return null
}

function pointOfCareRoute(method, path, { body, query } = {}) {
  const extra = pointOfCareExtraRoute(method, path, { body, query })
  if (extra) return extra
  if (!path.startsWith('/commercial/') || ['/commercial/subscription', '/commercial/invoices', '/commercial/pricing'].includes(path)) return null
  const q = (query?.get?.('q') ?? '').trim().toLowerCase()
  if (path === '/commercial/payment-settings') {
    if (method === 'GET') return [200, pocSettings]
    if (method !== 'PUT') return null
    if (!body) return NO_BODY()
    Object.assign(pocSettings, body, { version: pocSettings.version + 1 })
    return [200, pocSettings]
  }
  if (path === '/commercial/catalogue-items') {
    if (method === 'GET') {
      const kind = query?.get?.('kind')
      const items = pocCatalogue.filter(entry => (!kind || entry.kind === kind) && (!q || entry.name.toLowerCase().includes(q)))
      return [200, { items, nextPage: null, total: items.length }]
    }
    if (method !== 'POST') return null
    if (!body) return NO_BODY()
    const created = { ...body, id: `cat-${pocCatalogue.length + 1}-${Date.now().toString(36)}`, imageUrl: null, version: 1 }
    pocCatalogue.push(created)
    return [201, created]
  }
  const catalogueItem = /^\/commercial\/catalogue-items\/([^/]+)$/.exec(path)
  if (catalogueItem && method === 'PATCH') {
    const found = pocCatalogue.find(entry => entry.id === decodeURIComponent(catalogueItem[1]))
    if (!found) return pocProblem(404, 'COMMERCIAL_CATALOGUE_ITEM_NOT_FOUND', 'No such item.')
    if (!body) return NO_BODY()
    if (body.expectedVersion !== undefined && body.expectedVersion !== found.version) return pocProblem(409, 'VERSION_CONFLICT', 'The item changed.')
    const { expectedVersion: _version, imageFileId: _image, ...changes } = body
    return [200, pocBump(Object.assign(found, changes))]
  }
  if (path === '/commercial/bills') {
    if (method !== 'GET') return body ? pocProblem(422, 'MOCK_NOT_MODELLED', 'The preview does not make bills; the pharmacy and lab do.') : NO_BODY()
    const status = query?.get?.('status')
    const source = query?.get?.('source')
    const items = pocBills.filter(bill => (!status || bill.status === status || (status === 'open' && ['unpaid', 'part_paid'].includes(bill.status)))
      && (!source || bill.source === source)
      && (!query?.get?.('date') || pocLocalDay(bill.createdAt) === query.get('date'))
      && (!q || [bill.number, bill.receiptNumber ?? '', bill.patient?.displayName ?? '', bill.patient?.healthId ?? ''].some(text => text.toLowerCase().includes(q))))
    return [200, { items, nextPage: null, total: items.length }]
  }
  const billPath = /^\/commercial\/bills\/([^/]+)(\/.*)?$/.exec(path)
  if (billPath) {
    const bill = pocBills.find(entry => entry.id === decodeURIComponent(billPath[1]))
    if (!bill) return pocProblem(404, 'COMMERCIAL_BILL_NOT_FOUND', 'No such bill.')
    const rest = billPath[2] ?? ''
    if (method === 'GET' && rest === '') return [200, bill]
    if (method === 'GET' && rest === '/receipt') {
      if (!bill.receiptNumber) return pocProblem(404, 'COMMERCIAL_RECEIPT_NOT_FOUND', 'Nothing has been paid on this bill yet.')
      return [200, { receiptNumber: bill.receiptNumber, facility: { name: staffFacility().name, address: '12 Broad Street, Lagos Island, Lagos', phone: '+234 803 000 0000' },
        bill, issuedAt: bill.payments.filter(payment => !payment.voided).at(-1)?.receivedAt ?? bill.createdAt, issuedBy: STAFF_NAME, footer: pocSettings.receiptFooter }]
    }
    if (method !== 'POST') return null
    if (!body) return NO_BODY()
    if (rest === '/payments') {
      const amountKobo = Number(body.amountKobo)
      if (!pocSettings.methods.includes(body.method)) return pocProblem(422, 'PAYMENT_METHOD_NOT_ACCEPTED', 'This facility does not take that way of paying.')
      if (!Number.isInteger(amountKobo) || amountKobo <= 0) return pocProblem(400, 'VALIDATION_FAILED', 'The amount must be more than ₦0.00.')
      if (amountKobo > bill.dueKobo) return pocProblem(409, 'OVERPAYMENT', 'That is more than the amount due.')
      bill.payments.push(pocPayment(body.method, amountKobo / 100, { reference: body.reference ?? null, hmoId: body.hmoId ?? null, reason: body.reason ?? null,
        waivedBy: body.method === 'waiver' ? STAFF_NAME : null, receivedAt: iso() }))
      bill.receiptNumber = `R-000${pocReceiptSeq++}`
      settleBill(pocBump(bill), bill.status)
      syncWorkItemBill(bill)
      return [201, bill]
    }
    const paymentPath = /^\/payments\/([^/]+)\/(void|confirm)$/.exec(rest)
    if (paymentPath) {
      const payment = bill.payments.find(entry => entry.id === decodeURIComponent(paymentPath[1]))
      if (!payment) return pocProblem(404, 'COMMERCIAL_PAYMENT_NOT_FOUND', 'No such payment.')
      if (paymentPath[2] === 'confirm') payment.status = 'confirmed'
      else { if (!body.reason) return pocProblem(400, 'VALIDATION_FAILED', 'Say why the payment is cancelled.'); payment.voided = true; payment.reason = body.reason }
      settleBill(pocBump(bill), bill.status === 'paid' || bill.status === 'part_paid' ? undefined : bill.status)
      syncWorkItemBill(bill)
      return [200, bill]
    }
    // A sale made without a Health ID, put on the one given afterwards (pharmacy, after the sale).
    if (rest === '/patient') {
      const healthId = String(body.healthId ?? '').trim().toUpperCase()
      if (!/^HID-[A-Z0-9]{4,}$/.test(healthId)) return pocProblem(400, 'VALIDATION_FAILED', 'Type a Health ID like HID-ADA2345.')
      if (bill.patient?.healthId && bill.patient.healthId !== healthId) return pocProblem(409, 'COMMERCIAL_BILL_HAS_PATIENT', 'This sale is already on another Health ID.')
      bill.patient = { patientId: null, displayName: POC_HID_NAMES[healthId] ?? bill.patient?.displayName ?? healthId, healthId }
      return [200, pocBump(bill)]
    }
    if (rest === '/defer') {
      if (!['emergency', 'inpatient'].includes(body.reason)) return pocProblem(400, 'VALIDATION_FAILED', 'Reason: emergency or inpatient.')
      settleBill(pocBump(bill), 'deferred')
      syncWorkItemBill(bill)
      return [200, bill]
    }
    return null
  }
  if (path === '/commercial/shifts/current' && method === 'GET') {
    const tillId = query?.get?.('tillId') || null
    if ((pocSettings.dayCloseBy ?? 'facility') === 'till' && !tillId) return pocProblem(400, 'VALIDATION_FAILED', 'Say which till.')
    const open = pocOpenShifts.find(pocShiftMatch(tillId))
    return [200, open ? shiftView(open) : null]
  }
  if (path === '/commercial/shifts') {
    if (method === 'GET') {
      const status = query?.get?.('status')
      const date = query?.get?.('date')
      const open = pocOpenShifts.map(shiftView)
      const items = status === 'open' ? open
        : [...pocClosedShifts, ...open].filter(shift => !date || shift.openedAt.slice(0, 10) === date || (shift.closedAt ?? '').slice(0, 10) === date)
      return [200, { items, nextPage: null }]
    }
    if (!body) return NO_BODY()
    const by = pocSettings.dayCloseBy ?? 'facility'
    const till = by === 'till' ? (pocSettings.tills ?? []).find(entry => entry.id === body.tillId) : null
    if (by === 'till' && !till) return pocProblem(400, 'VALIDATION_FAILED', 'Pick one of this facility’s tills.')
    if (pocOpenShifts.some(pocShiftMatch(till?.id ?? null))) return pocProblem(409, 'SHIFT_ALREADY_OPEN', 'This day is already open.')
    const opened = { id: `shift-${pocShiftSeq++}`, scope: by, tillId: till?.id ?? null, tillName: till?.name ?? null,
      cashierName: by === 'cashier' || by === 'till' ? STAFF_NAME : null, openedBy: STAFF_NAME, openedAt: iso(), closedAt: null,
      openingCashKobo: Number(body.openingCashKobo) || 0 }
    pocOpenShifts.push(opened)
    return [201, shiftView(opened)]
  }
  const close = method === 'POST' && /^\/commercial\/shifts\/([^/]+)\/close$/.exec(path)
  if (close) {
    const index = pocOpenShifts.findIndex(shift => shift.id === decodeURIComponent(close[1]))
    if (index < 0) return pocProblem(404, 'COMMERCIAL_SHIFT_NOT_FOUND', 'That day is not open.')
    if (!body) return NO_BODY()
    const counted = Number(body.countedCashKobo)
    const view = shiftView(pocOpenShifts[index])
    const done = { ...view, closedAt: iso(), countedCashKobo: counted, differenceKobo: counted - view.expectedCashKobo, note: body.note ?? null }
    pocClosedShifts.push(done)
    pocOpenShifts.splice(index, 1)
    return [200, done]
  }
  return null
}

// ------------------------------------------------------------------- lab --
// The lab's work (today's Lab routes, plus docs/POINT_OF_CARE_SPEC.md §4 and §6, proposed): requests at every stage, so
// the work list, a request's steps (collect, receive, test, result, check and release) and Results can be tried end to
// end. Walk-ins have no Health ID and no patient record: their request has the rest. Kept in this process's
// memory for the session; a write needs its JSON body (the in-page preview passes it).
let labSeq = 130
const labWork = []
const labAccessions = new Map()
const labExecutionsById = new Map()
const labTestCode = name => ({ codeSystem: 'LOCAL', code: name.replace(/[^A-Za-z]/g, '').slice(0, 6).toUpperCase(), name })
function labAccession(workItemId, specimenType, status) {
  const id = `acc-${labSeq}`
  const accession = { id, accessionNumber: `ACC-2026-000${labSeq}`, workItemId, status: 'open',
    specimens: [{ id: `spc-${labSeq}`, accessionId: id, specimenIdentifier: `SPC-000${labSeq}`, specimenType, status, version: 1 }] }
  labSeq += 1
  labAccessions.set(id, accession)
  labWork.find(work => work.id === workItemId).accessionId = id
  return accession
}
function labExecution(specimen, status, result = null) {
  const work = labWork.find(entry => entry.accessionId === specimen.accessionId)
  const id = `exe-${labSeq++}`
  const execution = { id, accessionId: specimen.accessionId, specimenId: specimen.id, requestedTestId: `rt-${work.id}`, test: labTestCode(work.testName),
    patientId: work.patientId, facilityId: DEMO_FACILITY_ID, status, method: 'Analyser', startedAt: iso(-30 * MIN), completedAt: status === 'completed' ? iso(-10 * MIN) : null,
    version: status === 'completed' ? 2 : 1, result: null }
  if (result) execution.result = labResult(execution, result)
  labExecutionsById.set(id, execution)
  return execution
}
function labRevision(version, value) {
  return { version, resultType: value.resultType, numericValue: value.resultType === 'numeric' ? Number(value.numericValue) : null,
    textValue: value.resultType === 'text' ? value.textValue : null, unit: value.unit ?? null, referenceRange: value.referenceRange ?? null,
    abnormalFlag: value.abnormalFlag ?? 'unknown', entrySource: 'manual', verificationStatus: 'unverified', releaseStatus: 'not_released',
    enteredAt: iso(), releasedAt: null, correctionReason: value.reason ?? null }
}
function labResult(execution, value) {
  return { id: `res-${labSeq++}`, executionId: execution.id, status: 'entered_unverified', verificationStatus: 'unverified', currentVersion: 1,
    currentReleasedVersion: null, revisions: [labRevision(1, value)] }
}
const labRelease = result => {
  const revision = result.revisions.find(entry => entry.version === result.currentVersion)
  Object.assign(revision, { verificationStatus: 'verified', releaseStatus: 'released', releasedAt: iso(-5 * MIN) })
  Object.assign(result, { status: 'released', verificationStatus: 'verified', currentReleasedVersion: result.currentVersion })
}
const labPaid = n => ({ billId: `bill-lab-paid-${n}`, status: 'paid', dueKobo: 0, receiptNumber: `R-000${370 + n}` })
/** An age that was typed then, as old as they are today. */
const labAgeNow = (age, saidOn) => age && { value: age.value + Math.floor((Date.now() - Date.parse(saidOn)) / (MIN * 60 * 24 * { days: 1, months: 30.44, years: 365.25 }[age.unit])), unit: age.unit }
/** The requests of people who walked in, by their id: what was asked, and how to reach them. */
const walkIns = new Map()
/** The tests of one person who walked in, each `[id, test, tube, more]`: one row on the work list for each. */
function labWalkIn(number, [fullName, sex, dateOfBirth, age, phone], tests, { ago, priority = 'routine', outside = null, clinicalNote = null, guardian = null, collector = null, secondContact = null, noPhoneReason = null, noAdultReason = null, tellDoctor = outside ? true : null, firstTyped = {}, detailsVersion = 1 } = {}) {
  const id = `lr-${number.replace(/\D+0*/g, '')}`, acceptedAt = iso(-ago * MIN)
  walkIns.set(id, { request: { id, number, takenAt: acceptedAt, priority, outside, clinicalNote }, detailsVersion, firstTyped: { name: fullName, sex, dateOfBirth, age, ...firstTyped },
    details: { name: fullName, sex, dateOfBirth, age, phone, noPhoneReason, secondContact, guardian, noAdultReason, collector, tellDoctor, doctorPhone: outside?.prescriberPhone ?? null },
    laboratory: { name: 'Demo Laboratory', phone: '+2348030000000' }, swap: null, handOvers: [] })
  const rows = tests.map(([workItemId, testName, tube, more = {}]) => ({ id: workItemId, origin: 'counter', patientId: null, testName, acceptedAt, priority,
    patient: { fullName, sex, dateOfBirth, healthIdLast4: null }, request: { id, number }, outside, sample: null, ...more,
    walkIn: { requestId: id, number, age, tube, private: false, takeAgain: false, checkAgain: false, notForAge: false, swap: null, ended: null, call: null, ...more.walkIn } }))
  labWork.push(...rows)
  return rows
}
const walkInSample = (ago, more = {}) => ({ collectedAt: iso(-ago * MIN), drawnBy: null, fasting: null, medicines: null, pregnant: null, lastPeriod: null, ...more })
const PURPLE = 'Purple top (EDTA), 1 tube'
const GREY = 'Grey top (fluoride), 1 tube'
// This facility's own EHR orders (lw-1, lw-2) and walk-ins at every stage.
labWork.push(
  { id: 'lw-1', patientId: DEMO_PATIENT_ID, testName: 'Full blood count', acceptedAt: iso(-40 * MIN), priority: 'routine',
    patient: { fullName: 'Adaeze Okafor', sex: 'female', dateOfBirth: '1991-03-04', healthIdLast4: 'AAA2' } },
  { id: 'lw-2', patientId: DEMO_PATIENT_ID, testName: 'Malaria parasite test', acceptedAt: iso(-15 * MIN), priority: 'urgent',
    patient: { fullName: 'Adaeze Okafor', sex: 'female', dateOfBirth: '1991-03-04', healthIdLast4: 'AAA2' } },
)
labWalkIn('L-000121', ['Halima Yusuf', 'female', '1974-06-02', null, '+2348035550101'], [['lw-3', 'Fasting blood sugar', GREY], ['lw-3b', 'Full blood count', PURPLE], ['lw-3c', 'Malaria parasite test', PURPLE], ['lw-3d', 'Widal test', null]],
  { ago: 8, clinicalNote: 'Thirst and tiredness. Rule out diabetes.',
    outside: { prescriberName: 'Dr Funmi Adeyemi', facilityName: 'Grace Family Clinic', writtenOn: iso(-1 * DAY).slice(0, 10), prescriberEmail: 'f.adeyemi@graceclinic.example', prescriberPhone: '+2348021112233', photoFileId: null } })
labWalkIn('L-000120', ['Sade Cole', 'female', '2026-11-20', null, '+2348055501020'], [['lw-9', 'Full blood count', PURPLE, { bill: labPaid(7) }]],
  { ago: 30, guardian: { name: 'Kemi Cole', relation: 'mother', phone: '+2348055501020' } })
labWalkIn('L-000118', ['Blessing Okon', 'female', null, { value: 26, unit: 'years' }, null],
  [['lw-10', 'Full blood count', PURPLE, { bill: labPaid(6), sample: walkInSample(50), walkIn: { takeAgain: true, call: { about: 'new_sample', state: null, dueAt: iso(20 * MIN), lateAt: null } } }]],
  { ago: 60, noPhoneReason: 'No phone', secondContact: { name: 'Uche Okon', phone: '+2348061230000' } })
labWalkIn('L-000117', ['Chinedu Eze', 'male', null, { value: 28, unit: 'years' }, '+2348091234500'], [['lw-4', 'Urinalysis', 'Urine cup', { bill: labPaid(1), sample: walkInSample(50) }]], { ago: 55 })
labWalkIn('L-000115', ['Musa Ibrahim', 'male', '2017-05-11', null, '+2348067778899'], [['lw-5', 'Malaria parasite test', PURPLE, { bill: labPaid(2), sample: walkInSample(65) }]],
  { ago: 70, priority: 'urgent', guardian: { name: 'Amina Ibrahim', relation: 'mother', phone: '+2348067778899' } })
labWalkIn('L-000112', ['Ngozi Eze', 'female', '1985-02-17', null, '+2348023456789'], [['lw-6', 'Full blood count', PURPLE, { bill: labPaid(3), sample: walkInSample(90) }]], { ago: 95 })
labWalkIn('L-000109', ['Funke Adebayo', 'female', '1993-08-30', null, '+2348031112222'], [['lw-7', 'Fasting blood sugar', GREY, { bill: labPaid(4), sample: walkInSample(115, { fasting: 'yes' }) }]], { ago: 120 })
labWalkIn('L-000104', ['Emeka Nwosu', 'male', '1966-01-25', null, '+2348057654321'], [['lw-8', 'Malaria parasite test', PURPLE, { bill: labPaid(5), sample: walkInSample(175) }]],
  { ago: 180, outside: { prescriberName: 'Dr Bello Sani', facilityName: 'Unity Clinic, Yaba', writtenOn: null, prescriberEmail: 'b.sani@unityclinic.example', prescriberPhone: null, photoFileId: null } })
// Three who must be called: a critical result that is released, one that waits for its check, and a private one that changed.
labWalkIn('L-000103', ['Rekiya Sule', 'female', '1988-11-09', null, '+2348035551103'],
  [['lw-11', 'Potassium', 'Yellow top, 1 tube', { bill: labPaid(8), sample: walkInSample(80), walkIn: { call: { about: 'critical', state: 'needed', dueAt: iso(12 * MIN), lateAt: iso(42 * MIN) } } }]],
  { ago: 100, outside: { prescriberName: 'Dr Ifeanyi Obi', facilityName: 'Hope Clinic, Surulere', writtenOn: null, prescriberEmail: null, prescriberPhone: '+2348021114455', photoFileId: null } })
labWalkIn('L-000106', ['Garba Danjuma', 'male', null, { value: 61, unit: 'years' }, '+2348035551106'],
  [['lw-12', 'Fasting blood sugar', GREY, { bill: labPaid(9), sample: walkInSample(75), walkIn: { call: { about: 'critical', state: 'check_first', dueAt: iso(-5 * MIN), lateAt: iso(25 * MIN) } } }]], { ago: 90 })
labWalkIn('L-000099', ['Ifeoma Nwankwo', 'female', '1997-03-15', null, '+2348035551099'],
  [['lw-13', 'Hepatitis B screening', 'Red top, 1 tube', { bill: labPaid(10), sample: walkInSample(300), walkIn: { private: true, call: { about: 'correction', state: null, dueAt: iso(90 * MIN), lateAt: null } } }]], { ago: 320 })
// Everything ready, one of it private, nothing paid yet, and a sister who may fetch the paper.
labWalkIn('L-000101', ['Tope Balogun', 'female', null, { value: 34, unit: 'years' }, '+2348035551100'],
  [['lw-14', 'Full blood count', PURPLE, { sample: walkInSample(200, { fasting: 'no' }) }], ['lw-15', 'Malaria parasite test', PURPLE, { sample: walkInSample(200, { fasting: 'no' }) }],
    ['lw-16', 'Pregnancy test', 'Urine cup', { sample: walkInSample(198, { fasting: 'no', lastPeriod: '2026-11-28' }), walkIn: { private: true } }]],
  { ago: 210, collector: { name: 'Bola Balogun', relation: 'sister' }, detailsVersion: 2, firstTyped: { name: 'Tokpe Balogun' } })
pocBills.push(Object.assign(pocBill('bill-lr-101', 'lab', null, [['cat-fbc', 1, 'lw-14'], ['cat-mp', 1, 'lw-15'], ['cat-preg', 1, 'lw-16']], { ago: 210 }), { displayName: 'Tope Balogun' }))
// Months ago: only the search finds it, and each of its tests is read by itself.
labWalkIn('L-000007', ['Yetunde Alabi', 'female', '1979-04-18', null, '+2348035551007'],
  [['lw-17', 'Fasting blood sugar', GREY, { old: true, bill: labPaid(11), sample: walkInSample(200 * 24 * 60, { fasting: 'yes' }) }]], { ago: 200 * 24 * 60 + 20 })
labAccession('lw-10', 'Blood, EDTA tube', 'rejected')
labAccession('lw-4', 'Urine, clean catch', 'collected')
labExecution(labAccession('lw-5', 'Blood film', 'received').specimens[0], 'in_progress')
labExecution(labAccession('lw-6', 'Blood, EDTA tube', 'received').specimens[0], 'completed')
labExecution(labAccession('lw-7', 'Blood, fluoride tube', 'received').specimens[0], 'completed',
  { resultType: 'numeric', numericValue: 6.8, unit: 'mmol/L', referenceRange: '3.9-5.5', abnormalFlag: 'high' })
labRelease(labExecution(labAccession('lw-8', 'Blood film', 'received').specimens[0], 'completed',
  { resultType: 'text', textValue: 'No malaria parasites seen', referenceRange: 'Not seen', abnormalFlag: 'normal' }).result)

labRelease(labExecution(labAccession('lw-11', 'Blood, serum tube', 'received').specimens[0], 'completed',
  { resultType: 'numeric', numericValue: 6.9, unit: 'mmol/L', referenceRange: '3.5-5.1', abnormalFlag: 'critical_candidate' }).result)
Object.assign(labExecution(labAccession('lw-12', 'Blood, fluoride tube', 'received').specimens[0], 'completed',
  { resultType: 'numeric', numericValue: 1.9, unit: 'mmol/L', referenceRange: '3.9-5.5', abnormalFlag: 'critical_candidate' }).result.revisions[0], { enteredAt: iso(-35 * MIN) })
labRelease(labExecution(labAccession('lw-13', 'Blood, serum tube', 'received').specimens[0], 'completed',
  { resultType: 'text', textValue: 'Not reactive', referenceRange: 'Not reactive', abnormalFlag: 'normal', reason: 'The wrong line was read.' }).result)

labRelease(labExecution(labAccession('lw-14', 'Blood, EDTA tube', 'received').specimens[0], 'completed',
  { resultType: 'text', textValue: 'Hb 12.4 g/dL\nWBC 6.1 x10^9/L\nPlatelets 230 x10^9/L', abnormalFlag: 'normal' }).result)
labRelease(labExecution(labAccession('lw-15', 'Blood, EDTA tube', 'received').specimens[0], 'completed',
  { resultType: 'text', textValue: 'No malaria parasites seen', referenceRange: 'Not seen', abnormalFlag: 'normal' }).result)
labRelease(labExecution(labAccession('lw-17', 'Blood, fluoride tube', 'received').specimens[0], 'completed',
  { resultType: 'numeric', numericValue: 5.1, unit: 'mmol/L', referenceRange: '3.9-5.5', abnormalFlag: 'normal' }).result)
labRelease(labExecution(labAccession('lw-16', 'Urine', 'received').specimens[0], 'completed',
  { resultType: 'text', textValue: 'Negative', referenceRange: null, abnormalFlag: 'unknown' }).result)

const labResultOf = work => [...labExecutionsById.values()].find(execution => execution.accessionId === work.accessionId && execution.result)?.result ?? null
const LAB_CALL_SAYS = {
  critical: ['This result is dangerous. Go to the nearest hospital emergency department now.', 'If you have questions, call us on {phone}.'],
  correction: ['A result we gave you has changed. Please come to the laboratory, or call us on {phone}.'],
  ended: ['We took back a result we gave you. Please don’t use it.'],
  new_sample: ['We need a new sample from you. Please come back to the laboratory. You pay nothing again.'],
  warning: ['A test may show something dangerous. We are checking it. Go to the nearest hospital emergency department now.'],
}
/** One open call as GET /lab/critical-calls sends it; null where the row asks for none. A critical one moves on with its result. */
function labCall(work) {
  const { call, requestId, number, private: sensitive } = work.walkIn
  if (!call) return null
  const { request, details } = walkIns.get(requestId), result = labResultOf(work)
  const state = call.about !== 'critical' ? null : result?.status === 'released' ? 'needed' : result?.status === 'verified_not_released' ? 'release_first' : 'check_first'
  return { requestId, number, workItemId: work.id, testName: work.testName, about: call.about, state, warned: call.warned ?? false, swapOpen: Boolean(work.walkIn.swap), sensitive,
    since: result?.revisions.at(-1).enteredAt ?? null, dueAt: call.dueAt, lateAt: call.lateAt, late: call.lateAt !== null && Date.parse(call.lateAt) < Date.now(), name: details.name,
    resultId: call.about === 'new_sample' ? null : result?.id ?? null, resultVersion: call.about === 'new_sample' ? null : result?.currentVersion ?? null,
    people: [details.guardian ? { person: 'guardian', name: details.guardian.name, phone: details.guardian.phone } : details.phone ? { person: 'patient', name: details.name, phone: details.phone } : null,
      request.outside?.prescriberPhone ? { person: 'outside_doctor', name: request.outside.prescriberName, phone: request.outside.prescriberPhone } : null,
      details.secondContact ? { person: 'second_contact', name: details.secondContact.name, phone: details.secondContact.phone } : null].filter(Boolean),
    say: LAB_CALL_SAYS[state === 'check_first' || (call.about === 'critical' && work.walkIn.swap) ? 'warning' : call.about], tries: call.tries ?? 0, lastTry: call.lastTry ?? null, carriedOnBy: call.carriedOnBy ?? null }
}
const LAB_CALL_ORDER = ['critical', 'ended', 'correction', 'new_sample']
const labCallsOf = works => works.map(work => work.walkIn && labCall(work)).filter(Boolean)
  .sort((a, b) => LAB_CALL_ORDER.indexOf(a.about) - LAB_CALL_ORDER.indexOf(b.about) || String(a.dueAt ?? '9').localeCompare(String(b.dueAt ?? '9')))

const labYears = details => ageOfWalkIn(details) ?? 0
const labNeedsDoctor = work => work.walkIn.call?.about === 'critical' || labResultOf(work)?.revisions.at(-1).abnormalFlag === 'critical_candidate'
/** Whether a result may be given out to the patient, or to the adult with a child: null is yes. */
function labGiveOut(work) {
  const { ended, swap, notForAge, checkAgain, requestId, private: hidden } = work.walkIn, result = labResultOf(work)
  const no = ended ? 'WORK_ENDED' : !result?.currentReleasedVersion ? 'RESULT_NOT_RELEASED' : result.currentVersion !== result.currentReleasedVersion ? 'CORRECTION_WAITING'
    : swap ? 'SWAP_OPEN' : notForAge ? 'NOT_FOR_AGE' : checkAgain ? 'CHECK_AGAIN' : null
  return { paper: no, file: no ?? (labNeedsDoctor(work) ? 'CRITICAL_PAPER_ONLY' : hidden || labYears(walkIns.get(requestId).details) < 18 ? 'PAPER_ONLY' : null) }
}
/** What the paper or the file says: everything of it comes from here. */
function labHandOverContent({ request, details, laboratory, handOvers }, works, form, id) {
  const day = at => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' }).format(new Date(at))
  const { outside } = request, by = 'Dr Tunde Bello'
  const results = works.map(work => {
    const result = labResultOf(work), revision = result.revisions.find(entry => entry.version === result.currentReleasedVersion)
    const { resultType, numericValue = null, textValue = null, unit = null, referenceRange = null, abnormalFlag, releasedAt } = revision
    const first = result.revisions.find(entry => entry.releasedAt && entry.version < revision.version)
    const { collectedAt = null, receivedAt = collectedAt, drawnBy, fasting = null, medicines = null, pregnant = null, lastPeriod = null } = work.sample ?? {}
    const before = handOvers.slice(0, handOvers.findIndex(of => of.id === id)).find(of => of.workItemIds.includes(work.id))
    return { workItemId: work.id, testName: work.testName, resultType, numericValue, textValue, unit, referenceRange, abnormalFlag,
      sample: { collectedAt, receivedAt, drawnBy: drawnBy ?? by, fasting, ...form === 'paper' && { medicines, pregnant, lastPeriod } }, checkedBy: by, checkedAt: releasedAt, releasedBy: by, releasedAt,
      copyOf: before ? { firstGivenAt: before.at } : null, linesAbove: [before && `Copy. First given on ${day(before.at)}. Sample taken on ${day(collectedAt ?? before.at)}.`].filter(Boolean),
      lines: [first && `Replaces the result given on ${day(first.releasedAt)}.`, abnormalFlag === 'unknown' && 'High or low was not marked for this result.', !referenceRange && 'No reference range was given for this result.'].filter(Boolean) }
  })
  return { laboratory, request: { number: request.number, takenAt: request.takenAt, ...form === 'paper' && { doctor: outside ? [outside.prescriberName, outside.facilityName].filter(Boolean).join(', ') : null } },
    person: { name: details.name, sex: details.sex, dateOfBirth: details.dateOfBirth, age: details.age }, results,
    top: works.some(labNeedsDoctor) ? ['Go to the nearest hospital emergency department now, and take this with you.'] : [],
    notices: ['This result is not in your Health ID.', 'Take this result to a doctor or clinic. This report is not a diagnosis.'] }
}

/** A work item as GET /lab/work-items sends it, with the proposed fields: its bill, stage facts and what a walk-in's row asks for. */
function labWorkView(work) {
  const accession = work.accessionId ? labAccessions.get(work.accessionId) : null
  const executions = [...labExecutionsById.values()].filter(execution => execution.accessionId === work.accessionId)
  const bill = pocBills.find(entry => entry.lines.some(line => line.workItemId === work.id))
  const released = executions.flatMap(execution => execution.result?.revisions.filter(revision => revision.releasedAt).map(revision => revision.releasedAt) ?? []).sort().at(-1) ?? null
  const { bill: fixedBill, sample: _sample, ...rest } = work
  const unchecked = executions.map(execution => execution.result).filter(result => result?.verificationStatus === 'unverified')
  const noFlag = unchecked.find(result => result.revisions.at(-1).abnormalFlag === 'unknown')
  return { ...rest, version: 1, status: 'accepted', accessionNumber: accession?.accessionNumber ?? null,
    specimenStatuses: accession?.specimens.map(specimen => specimen.status) ?? [], executionStatuses: executions.map(execution => execution.status),
    resultStatuses: executions.flatMap(execution => execution.result ? [execution.result.status] : []), releasedAt: released,
    walkIn: work.walkIn ? { ...work.walkIn, call: work.walkIn.call && { ...work.walkIn.call, state: labCall(work).state }, flagNotSet: Boolean(noFlag), waitingCheckSince: (noFlag ?? unchecked[0])?.revisions.at(-1).enteredAt ?? null } : undefined,
    bill: bill ? { billId: bill.id, status: bill.status, dueKobo: bill.dueKobo, receiptNumber: bill.receiptNumber } : fixedBill ?? null }
}
const labVersionConflict = () => pocProblem(409, 'LAB_VERSION_CONFLICT', 'This changed since it was read. Refresh and try again.')

/** What a laboratory decides for each test at its counter; a real one's list is signed by its clinical lead. */
const WALK_IN_RULES = {
  'cat-fbc': { tube: 'Purple top (EDTA), 1 tube' }, 'cat-mp': { tube: 'Purple top (EDTA), 1 tube' }, 'cat-fbs': { tube: 'Grey top (fluoride), 1 tube', fastingMatters: true },
  'cat-ua': { tube: 'Urine cup' }, 'cat-preg': { tube: 'Urine cup', private: true, minAgeYears: 18 },
  'cat-psa': { tube: 'Yellow top, 1 tube', needsRequest: true, minAgeYears: 18 }, 'cat-hep': { tube: 'Yellow top, 1 tube', counterAllowed: false },
}
const walkInTest = item => ({ catalogueItemId: item.id, name: item.name, cashKobo: item.prices.cashKobo, counterAllowed: true, needsRequest: false, minAgeYears: 0, private: false,
  tube: null, fastingMatters: false, ...WALK_IN_RULES[item.id] })
/** In whole years by the day in Lagos, or with a part for an age in months or days; null when it can't be read. */
function ageOfWalkIn({ dateOfBirth, age }) {
  const today = new Date(now().getTime() + 60 * MIN).toISOString().slice(0, 10)
  const years = dateOfBirth ? (dateOfBirth > today ? -1 : today.slice(0, 4) - dateOfBirth.slice(0, 4) - (today.slice(5) < dateOfBirth.slice(5) ? 1 : 0)) : Number(age?.value) / ({ years: 1, months: 12, days: 365.25 }[age?.unit] ?? NaN)
  return years >= 0 && years <= 131 ? years : null
}
/** The requests already made, by their key: the same press again makes no second one. */
const walkInsMade = new Map()

function labRoute(method, path, { body, query, headers } = {}) {
  if (!path.startsWith('/lab/')) return null
  if (method === 'GET' && path === '/lab/critical-calls') return [200, { items: labCallsOf(labWork) }]
  if (method === 'GET' && path === '/lab/work-items') return [200, { items: labWork.filter(work => !work.old && !(work.walkIn?.ended && !work.walkIn.call && !work.walkIn.swap)).map(labWorkView) }]
  const workItem = /^\/lab\/work-items\/([^/]+)(\/accession)?$/.exec(path)
  if (workItem) {
    const work = labWork.find(entry => entry.id === decodeURIComponent(workItem[1]))
    if (!work) return pocProblem(404, 'LAB_WORK_ITEM_NOT_FOUND', 'No such lab work.')
    if (method === 'GET' && !workItem[2]) return [200, labWorkView(work)]
    if (method !== 'POST' || !workItem[2]) return null
    if (!body) return NO_BODY()
    if (work.accessionId) return pocProblem(409, 'LAB_ACCESSION_EXISTS', 'This work already has an accession.')
    const type = String(body.requirements?.[0]?.specimenType ?? '').trim()
    if (!type || !String(body.reason ?? '').trim()) return pocProblem(400, 'VALIDATION_FAILED', 'Enter the sample type and the reason.')
    return [201, labAccession(work.id, type, 'required')]
  }
  const accessionPath = /^\/lab\/accessions\/([^/]+)(\/.*)?$/.exec(path)
  if (accessionPath) {
    const accession = labAccessions.get(decodeURIComponent(accessionPath[1]))
    if (!accession) return pocProblem(404, 'LAB_ACCESSION_NOT_FOUND', 'No such accession.')
    const rest = accessionPath[2] ?? ''
    if (method === 'GET' && rest === '') return [200, accession]
    if (method === 'GET' && rest === '/specimens') return [200, { items: accession.specimens }]
    if (method !== 'POST') return null
    if (!body) return NO_BODY()
    const step = /^\/specimens\/([^/]+)\/(collect|receive|reject)$/.exec(rest)
    if (!step) return null
    const specimen = accession.specimens.find(entry => entry.id === decodeURIComponent(step[1]))
    if (!specimen) return pocProblem(404, 'LAB_SPECIMEN_NOT_FOUND', 'No such sample.')
    if (body.expectedVersion !== undefined && body.expectedVersion !== specimen.version) return labVersionConflict()
    const action = step[2]
    const from = { collect: ['required'], receive: ['collected'], reject: ['required', 'collected'] }[action]
    if (!from.includes(specimen.status)) return pocProblem(409, 'LAB_SPECIMEN_STATE_CONFLICT', 'The sample is not at that step.')
    if (action === 'collect') {
      const view = labWorkView(labWork.find(work => work.id === accession.workItemId))
      if (pocSettings.payBefore.lab && ['unpaid', 'part_paid'].includes(view.bill?.status)) return pocProblem(409, 'PAYMENT_REQUIRED', 'This needs to be paid first.')
    }
    if (action === 'reject' && !String(body.reason ?? '').trim()) return pocProblem(400, 'VALIDATION_FAILED', 'Say why the sample is rejected.')
    Object.assign(specimen, { status: { collect: 'collected', receive: 'received', reject: 'rejected' }[action], version: specimen.version + 1 })
    return [200, specimen]
  }
  const specimenRuns = /^\/lab\/specimens\/([^/]+)\/executions$/.exec(path)
  if (specimenRuns) {
    const id = decodeURIComponent(specimenRuns[1])
    const specimen = [...labAccessions.values()].flatMap(accession => accession.specimens).find(entry => entry.id === id)
    if (!specimen) return pocProblem(404, 'LAB_SPECIMEN_NOT_FOUND', 'No such sample.')
    if (method === 'GET') return [200, { items: [...labExecutionsById.values()].filter(execution => execution.specimenId === id) }]
    if (method !== 'POST') return null
    if (!body) return NO_BODY()
    if (specimen.status !== 'received') return pocProblem(409, 'LAB_SPECIMEN_STATE_CONFLICT', 'Receive the sample first.')
    if (body.expectedSpecimenVersion !== undefined && body.expectedSpecimenVersion !== specimen.version) return labVersionConflict()
    const execution = labExecution(specimen, 'in_progress')
    Object.assign(execution, { startedAt: iso(), method: body.method ?? null })
    return [201, execution]
  }
  const run = /^\/lab\/executions\/([^/]+)(\/complete|\/results|\/results\/([^/]+)\/corrections)?$/.exec(path)
  if (run) {
    const execution = labExecutionsById.get(decodeURIComponent(run[1]))
    if (!execution) return pocProblem(404, 'LAB_EXECUTION_NOT_FOUND', 'No such test.')
    if (method === 'GET' && !run[2]) return [200, execution]
    if (method !== 'POST' || !run[2]) return null
    if (!body) return NO_BODY()
    if (run[2] === '/complete') {
      if (execution.status !== 'in_progress') return pocProblem(409, 'LAB_EXECUTION_STATE_CONFLICT', 'The test is not running.')
      if (body.expectedVersion !== undefined && body.expectedVersion !== execution.version) return labVersionConflict()
      Object.assign(execution, { status: 'completed', completedAt: iso(), version: execution.version + 1 })
      return [200, execution]
    }
    if (body.resultType === 'numeric' && !body.unit) return pocProblem(400, 'VALIDATION_FAILED', 'A number needs its unit.')
    if (run[2] === '/results') {
      if (execution.status !== 'completed' || execution.result) return pocProblem(409, 'LAB_RESULT_STATE_CONFLICT', 'This test already has a result.')
      execution.result = labResult(execution, body)
      return [201, execution.result]
    }
    const result = execution.result
    if (!result || result.id !== decodeURIComponent(run[3])) return pocProblem(404, 'LAB_RESULT_NOT_FOUND', 'No such result.')
    if (body.expectedResultVersion !== undefined && body.expectedResultVersion !== result.currentVersion) return labVersionConflict()
    const version = result.currentVersion + 1
    result.revisions.push(labRevision(version, body))
    // Saved again after the sex or the age was corrected: it is checked and released again, as any other.
    const again = labWork.find(work => work.walkIn?.checkAgain && labResultOf(work) === result)
    if (again) again.walkIn.checkAgain = false
    Object.assign(result, { currentVersion: version, status: 'entered_unverified', verificationStatus: 'unverified' })
    return [201, result]
  }
  const decision = /^\/lab\/results\/([^/]+)\/(verify|release|history)$/.exec(path)
  if (decision) {
    const result = [...labExecutionsById.values()].map(execution => execution.result).find(entry => entry?.id === decodeURIComponent(decision[1]))
    if (!result) return pocProblem(404, 'LAB_RESULT_NOT_FOUND', 'No such result.')
    if (decision[2] === 'history') return method === 'GET' ? [200, result] : null
    if (method !== 'POST') return null
    if (!body) return NO_BODY()
    if (body.expectedResultVersion !== undefined && body.expectedResultVersion !== result.currentVersion) return labVersionConflict()
    const revision = result.revisions.find(entry => entry.version === result.currentVersion)
    const counter = labWork.find(work => work.walkIn && labResultOf(work) === result)?.walkIn
    if (decision[2] === 'verify') {
      if (result.status !== 'entered_unverified') return pocProblem(409, 'LAB_RESULT_STATE_CONFLICT', 'This result is not waiting to be checked.')
      // A walk-in's: does it need a doctor now? And checked for the person as they stand on the request.
      if (counter && typeof body.critical !== 'boolean') return pocProblem(422, 'CRITICAL_ANSWER_NEEDED', 'Say whether it needs a doctor now.')
      if (counter && body.detailsVersion !== walkIns.get(counter.requestId).detailsVersion) return pocProblem(409, 'DETAILS_CHANGED', 'The details were changed since.')
      if (counter && body.critical) counter.call = { ...(counter.call?.about === 'critical' ? counter.call : {}), about: 'critical', dueAt: iso(60 * MIN), lateAt: iso(120 * MIN) }
      Object.assign(revision, { verificationStatus: 'verified', releaseStatus: 'verified_not_released' })
      Object.assign(result, { status: 'verified_not_released', verificationStatus: 'verified' })
      return [200, result]
    }
    if (result.status !== 'verified_not_released') return pocProblem(409, 'LAB_RESULT_STATE_CONFLICT', 'Check the result before it is released.')
    if (counter?.checkAgain) return pocProblem(409, 'CHECK_AGAIN', 'The sex or the age was corrected after it.')
    if (counter?.swap) return pocProblem(409, 'SWAP_OPEN', 'The sample may be someone else’s.')
    Object.assign(revision, { releaseStatus: 'released', releasedAt: iso() })
    Object.assign(result, { status: 'released', currentReleasedVersion: result.currentVersion })
    return [200, result]
  }
  // People who walk in (docs/POINT_OF_CARE_SPEC.md §4). The server isn't built yet: this stands in for it, rule by rule.
  if (method === 'GET' && path === '/lab/walk-in-tests') {
    const q = (query?.get('q') ?? '').trim().toLowerCase()
    const items = pocCatalogue.filter(item => item.kind === 'lab_test' && item.active && item.name.toLowerCase().includes(q)).map(walkInTest)
    return [200, { items, nextPage: null, listVersion: 1 }]
  }
  if (method === 'POST' && path === '/lab/walk-in-requests') {
    if (!body) return NO_BODY()
    const key = headers?.get?.('idempotency-key')
    const before = key && walkInsMade.get(key)
    if (before) return before.sent === JSON.stringify(body) ? [200, { ...before.answer, replayed: true }] : pocProblem(409, 'IDEMPOTENCY_CONFLICT', 'The same key with another body.')
    const who = body.patient ?? {}, age = ageOfWalkIn(who), paper = body.outside !== null && body.outside !== undefined
    const named = person => Boolean(person && String(person.name ?? '').trim())
    if (!named(who) || !['female', 'male'].includes(who.sex) || age === null || Boolean(who.dateOfBirth) === Boolean(who.age)
      || (who.phone ? !/^\+\d{10,15}$/.test(who.phone) : !who.noPhoneReason || !named(who.secondContact))
      || !Array.isArray(body.tests) || body.tests.length < 1 || body.tests.length > 20 || (paper ? typeof body.agreed?.tellDoctor !== 'boolean' : body.agreed?.tellDoctor !== null)) {
      return pocProblem(400, 'VALIDATION_FAILED', 'A field is missing or wrong.')
    }
    const items = body.tests.map(test => pocCatalogue.find(entry => entry.id === test.catalogueItemId && entry.kind === 'lab_test'))
    if (items.some(item => !item)) return pocProblem(404, 'CATALOGUE_ITEM_NOT_FOUND', 'A test is no longer on the price list.')
    if (body.agreed.tests !== true) return pocProblem(422, 'CONSENT_NEEDED', 'The patient has not agreed.')
    if (body.tests.some(test => test.testedHere !== true)) return pocProblem(422, 'TESTED_ELSEWHERE', 'Not tested here.')
    const rules = items.map(walkInTest)
    const about = (code, tests) => [422, { ...pocProblem(422, code, 'These tests.')[1], errors: [{ field: 'tests', messages: tests.map(test => test.catalogueItemId) }] }]
    for (const [code, wrong] of [['TEST_NOT_AT_COUNTER', test => !test.counterAllowed], ['TEST_NEEDS_REQUEST', test => test.needsRequest && !paper], ['TEST_NOT_FOR_AGE', test => age < test.minAgeYears]]) {
      if (rules.some(wrong)) return about(code, rules.filter(wrong))
    }
    if (age < 18 && !named(body.guardian) && !(paper && body.noAdultReason)) return pocProblem(422, 'GUARDIAN_NEEDED', 'Under 18.')
    const seq = labSeq++
    const request = { id: `lr-${seq}`, number: `L-000${seq}`, takenAt: iso() }
    const workItemIds = items.map((_, index) => `lw-walkin-${seq}-${index + 1}`)
    const rows = labWalkIn(request.number, [who.name.trim(), who.sex, who.dateOfBirth ?? null, who.age ?? null, who.phone ?? null],
      rules.map((test, index) => [workItemIds[index], test.name, test.tube, { walkIn: { private: test.private } }]),
      { ago: 0, priority: body.priority === 'urgent' ? 'urgent' : 'routine', outside: body.outside ?? null, clinicalNote: body.clinicalNote ?? null, guardian: body.guardian ?? null, collector: body.agreed.collector ?? null,
        secondContact: who.secondContact ?? null, noPhoneReason: who.noPhoneReason ?? null, noAdultReason: body.noAdultReason ?? null, tellDoctor: body.agreed.tellDoctor })
    labWork.splice(labWork.length - rows.length, rows.length)
    labWork.unshift(...rows)
    const bill = pocBill(`bill-${request.id}`, 'lab', null, items.map((item, index) => [item.id, 1, workItemIds[index]]), { ago: 0 })
    bill.displayName = who.name.trim()
    pocBills.unshift(bill)
    const answer = { request, workItems: rules.map((test, index) => ({ id: workItemIds[index], testName: test.name, tube: test.tube, private: test.private })),
      bill: { id: bill.id, number: bill.number, status: bill.status, dueKobo: bill.dueKobo },
      slip: { tests: rules.map(test => test.name), tellDoctor: body.agreed.tellDoctor, collector: body.agreed.collector ?? null } }
    if (key) walkInsMade.set(key, { sent: JSON.stringify(body), answer })
    return [201, answer]
  }
  if (path === '/lab/walk-in-requests/search' && method === 'POST') {
    const q = String(body?.q ?? '').trim(), digits = q.replace(/\D/g, ''), size = 20, page = Number(body?.page ?? 1)
    const byNumber = /^(l-?)?0*\d{1,6}$/i.test(q)
    if (!byNumber && digits.length < 7 && (q.match(/\p{L}/gu) ?? []).length < 3) return pocProblem(400, 'VALIDATION_FAILED', 'Type a request number, a phone number or three letters of a name.')
    const found = [...walkIns.values()].filter(({ request, details }) => byNumber ? Number(request.number.replace(/\D/g, '')) === Number(digits)
      : digits.length >= 7 ? String(details.phone ?? '').replace(/\D/g, '').endsWith(digits.replace(/^(234|0)/, '')) : details.name.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => Date.parse(b.request.takenAt) - Date.parse(a.request.takenAt))
    const items = found.slice((page - 1) * size, page * size).map(({ request, details }) => {
      const tests = labWork.filter(work => work.walkIn?.requestId === request.id)
      return { id: request.id, number: request.number, takenAt: request.takenAt, name: details.name, sex: details.sex, dateOfBirth: details.dateOfBirth, age: details.age,
        tests: tests.map(work => work.testName), ended: tests.every(work => work.walkIn.ended) }
    })
    return [200, { items, nextPage: page * size < found.length ? page + 1 : null }]
  }
  const counter = /^\/lab\/walk-in-requests\/([^/]+)(\/details|\/collect|\/sample-no-good|\/swap-answers|\/cancel|\/contacts|\/hand-overs(?:\/([^/]+)\/wrong-address)?)?$/.exec(path)
  if (counter) {
    const made = walkIns.get(decodeURIComponent(counter[1]))
    if (!made) return pocProblem(404, 'WALK_IN_REQUEST_NOT_FOUND', 'No such request.')
    const rows = labWork.filter(work => work.walkIn?.requestId === made.request.id)
    const resultOf = labResultOf
    if (method === 'GET' && !counter[2]) {
      const bill = pocBills.find(entry => entry.lines.some(line => rows.some(work => work.id === line.workItemId)))
      return [200, { ...made, details: { ...made.details, age: made.details.age && { ...made.details.age, saidOn: made.request.takenAt }, ageNow: labAgeNow(made.details.age, made.request.takenAt) },
        swap: rows.find(work => work.walkIn.swap)?.walkIn.swap ?? null, tests: rows.map(work => ({ workItemId: work.id, testName: work.testName, private: work.walkIn.private, sensitive: work.walkIn.private, tube: work.walkIn.tube, sample: work.sample,
        takeAgain: work.walkIn.takeAgain, checkAgain: work.walkIn.checkAgain, notForAge: work.walkIn.notForAge, ended: work.walkIn.ended, resultId: resultOf(work)?.id ?? null, resultVersion: resultOf(work)?.currentReleasedVersion ?? null,
        giveOut: labGiveOut(work), privateTalkNeeded: work.walkIn.private || labNeedsDoctor(work) })),
      handOvers: made.handOvers, bill: bill ? { id: bill.id, number: bill.number, status: bill.status, totalKobo: bill.totalKobo, dueKobo: bill.dueKobo, refundDueKobo: Math.max(0, bill.paidKobo - bill.totalKobo) } : rows[0]?.bill ? { id: rows[0].bill.billId, status: rows[0].bill.status, dueKobo: 0, refundDueKobo: 0 } : null }]
    }
    if (method !== 'POST' || !counter[2]) return null
    if (!body) return NO_BODY()
    const key = headers?.get?.('idempotency-key')
    const before = key && walkInsMade.get(key)
    if (before && before.sent !== JSON.stringify(body)) return pocProblem(409, 'IDEMPOTENCY_CONFLICT', 'The same key with another body.')
    if (before?.works) {
      // A hand-over sent again: written down once, and looked at again before it is printed again.
      const refusal = before.works.map((work, at) => labGiveOut(work)[body.form] ?? (labResultOf(work).currentReleasedVersion !== body.results[at].resultVersion ? 'RESULT_CHANGED' : null)).find(Boolean) ?? null
      return [200, { handOverId: before.id, handedOverAt: before.at, replayed: true, refusal, content: refusal ? null : labHandOverContent(made, before.works, body.form, before.id) }]
    }
    if (before) return [200, { ...before.answer, ...(counter[2] === '/contacts' ? { calls: labCallsOf(rows) } : {}), replayed: true }]
    if (counter[2].endsWith('/wrong-address')) {
      const of = made.handOvers.find(entry => entry.id === decodeURIComponent(counter[3]))
      if (!of || of.form !== 'file') return pocProblem(404, 'HAND_OVER_NOT_FOUND', 'No such hand-over.')
      if (of.wrongAddress) return pocProblem(409, 'ALREADY_RECORDED', 'Written down already.')
      if (!(String(body.reason ?? '').trim().length >= 8)) return pocProblem(400, 'VALIDATION_FAILED', 'Say what happened.')
      of.wrongAddress = { at: iso(), by: 'Dr Tunde Bello' }
      if (key) walkInsMade.set(key, { sent: JSON.stringify(body), answer: of })
      return [200, of]
    }
    const keep = answer => { if (key) walkInsMade.set(key, { sent: JSON.stringify(body), answer }); return [200, answer] }
    if (counter[2] === '/details') {
      const { patient: who, guardian, noAdultReason, doctorPhone, tellDoctor, collector } = body, was = made.details, paper = Boolean(made.request.outside)
      const named = person => Boolean(person && String(person.name ?? '').trim()), words = name => name.toLowerCase().split(/\s+/)
      const age = who ? ageOfWalkIn(who) : null, reason = String(body.reason ?? '').trim()
      if (!named(who) || !['female', 'male'].includes(who.sex) || age === null || Boolean(who.dateOfBirth) === Boolean(who.age) || reason.length < 3 || reason.length > 500 || typeof body.slipSigned !== 'boolean'
        || (who.phone ? !/^\+\d{10,15}$/.test(who.phone) : !who.noPhoneReason || !named(who.secondContact)) || (paper ? typeof tellDoctor !== 'boolean' : tellDoctor !== null || doctorPhone !== null)) {
        return pocProblem(400, 'VALIDATION_FAILED', 'A field is missing or wrong.')
      }
      if (body.expectedVersion !== made.detailsVersion) return pocProblem(412, 'VERSION_CONFLICT', 'These details were changed since.')
      const born = ['dateOfBirth', 'age'].some(field => JSON.stringify(who[field] ?? null) !== JSON.stringify(was[field] ?? null))
      // No word of the name is left, and the age is another one: that is somebody else.
      if (born && !words(who.name).some(word => words(was.name).includes(word))) return pocProblem(409, 'USE_WRONG_PERSON', 'This looks like another person.')
      if (age < 18 && !named(guardian) && !(paper && noAdultReason)) return pocProblem(422, 'GUARDIAN_NEEDED', 'Under 18.')
      const moreMayHear = (tellDoctor && !was.tellDoctor) || (named(collector) && collector.name !== was.collector?.name) || (guardian?.name ?? null) !== (was.guardian?.name ?? null)
      if (moreMayHear && !body.slipSigned) return pocProblem(422, 'SLIP_NEEDED', 'A new slip is needed.')
      const sent = made.handOvers.filter(entry => entry.form === 'file').at(-1)
      const changed = born || who.sex !== was.sex, open = rows.filter(work => !work.walkIn.ended)
      const youngest = work => pocCatalogue.filter(entry => entry.kind === 'lab_test' && entry.name.startsWith(work.testName)).map(entry => walkInTest(entry).minAgeYears)[0] ?? 0
      const again = changed ? open.filter(resultOf) : [], young = open.filter(work => age < youngest(work))
      const answer = { version: made.detailsVersion + 1, checkAgain: again.map(work => work.id), notForAge: young.map(work => work.id),
        reprintNeeded: (changed || who.name !== was.name) && rows.some(work => work.sample), fileSentAt: who.phone !== was.phone ? sent?.at ?? null : null }
      Object.assign(made, { detailsVersion: answer.version, details: { name: who.name.trim(), sex: who.sex, dateOfBirth: who.dateOfBirth ?? null, age: who.age ?? null, phone: who.phone ?? null, noPhoneReason: who.noPhoneReason ?? null,
        secondContact: who.secondContact ?? null, guardian: guardian ?? null, noAdultReason: noAdultReason ?? null, collector: collector ?? null, tellDoctor, doctorPhone } })
      for (const work of rows) {
        work.patient = { ...work.patient, fullName: made.details.name, sex: who.sex, dateOfBirth: made.details.dateOfBirth }
        Object.assign(work.walkIn, { age: made.details.age, checkAgain: work.walkIn.checkAgain || again.includes(work), notForAge: young.includes(work) })
      }
      return keep(answer)
    }
    if (counter[2] === '/swap-answers') {
      const reason = String(body.reason ?? '').trim(), others = body.otherRequestIds, asked = rows.find(work => work.walkIn.swap)?.walkIn.swap
      if (!['no', 'yes'].includes(body.answer) || !Array.isArray(others) || (body.answer === 'yes') !== others.length > 0 || others.includes(made.request.id) || reason.length < 8 || reason.length > 500) {
        return pocProblem(400, 'VALIDATION_FAILED', 'A field is missing or wrong.')
      }
      if (others.some(id => !walkIns.has(id))) return pocProblem(404, 'WALK_IN_REQUEST_NOT_FOUND', 'No such request.')
      if (!asked) return pocProblem(409, 'NOT_ASKED', 'Nobody asks that.')
      if (asked === 'named' && body.answer === 'yes') return pocProblem(409, 'USE_WRONG_PERSON', 'Another request named this one.')
      for (const work of rows) work.walkIn.swap = null
      for (const work of labWork.filter(entry => others.includes(entry.walkIn?.requestId))) work.walkIn.swap ??= 'named'
      return keep({ swap: null })
    }
    const about = (status, code, works) => [status, { ...pocProblem(status, code, 'These tests.')[1], errors: [{ field: 'tests', messages: works.map(work => work.id) }] }]
    const asked = counter[2] === '/collect' ? body.samples?.map(sample => sample.workItemId) : counter[2] === '/contacts' ? body.tests?.map(test => test.workItemId) : counter[2] === '/hand-overs' ? body.results?.map(result => result.workItemId) : body.workItemIds
    const works = (asked ?? []).map(id => rows.find(work => work.id === id))
    if (works.length === 0 || works.some(work => !work)) return pocProblem(400, 'VALIDATION_FAILED', 'Name the tests.')
    if (works.some(work => work.walkIn.ended)) return about(409, 'WORK_ENDED', works.filter(work => work.walkIn.ended))
    if (counter[2] === '/contacts') {
      const warning = body.about === 'warning', calls = works.map(labCall)
      if (calls.some(call => !call || (call.about !== body.about && !(warning && call.about === 'critical')))) return about(409, 'CALL_NOT_OPEN', works)
      if (calls.some((call, at) => call.resultVersion !== body.tests[at].resultVersion)) return about(409, 'RESULT_CHANGED', works)
      const handedOn = body.how === 'handed_on'
      if (handedOn ? !body.carriedOnBy || body.person !== null : !body.person) return pocProblem(400, 'VALIDATION_FAILED', 'Say who.')
      const swap = works.some(work => work.walkIn.swap)
      if ((body.about === 'critical' || body.about === 'correction') && swap && !handedOn) return about(409, 'SWAP_OPEN', works)
      if (warning && !swap && calls.some(call => call.state !== 'check_first')) return about(409, 'RESULT_RELEASED', works)
      // One that is released already can be warned of at once; the others wait, and the test is repeated first, a mix-up or not.
      const open = calls.filter(call => call.state !== 'needed')
      if (warning && open.some(call => Date.now() - Date.parse(call.since) < 30 * MIN)) {
        return [409, { ...pocProblem(409, 'WARNING_TOO_EARLY', 'Check it first.')[1], allowedAt: new Date(Math.max(...open.map(call => Date.parse(call.since))) + 30 * MIN).toISOString() }]
      }
      if (warning && open.length && body.testRepeated !== true) return pocProblem(422, 'REPEAT_THE_TEST', 'Repeat the test first.')
      if (!handedOn && !warning && calls.some(call => call.state && call.state !== 'needed')) return about(409, 'RESULT_NOT_RELEASED', works)
      if (body.reached && body.about === 'critical' && !calls[0].sensitive && !(body.valueSaid && body.readBack)) return pocProblem(422, 'READ_BACK_NEEDED', 'Say the result.')
      if (body.valueSaid && calls[0].sensitive && body.how !== 'in_person') return pocProblem(422, 'VALUE_NOT_BY_PHONE', 'Not by phone.')
      const when = body.happenedAt ? Date.parse(body.happenedAt) : Date.now()
      if (!(when <= Date.now() + 2 * MIN && when > Date.now() - 7 * DAY)) return pocProblem(422, 'TIME_NOT_ALLOWED', 'This time is not possible.')
      const closes = !warning && body.reached && (body.person === 'patient' || body.person === 'guardian' || (body.person === 'outside_doctor' && body.doctorIsContactingPatient === true))
      for (const work of works) {
        const { call } = work.walkIn
        if (closes) work.walkIn.call = null
        else if (handedOn) call.carriedOnBy = body.carriedOnBy
        else Object.assign(call, { tries: (call.tries ?? 0) + 1, lastTry: { at: new Date(when).toISOString(), person: body.person, how: body.how }, warned: (call.warned ?? false) || (warning && body.reached && (body.person === 'patient' || body.person === 'guardian')) })
      }
      return keep({ calls: labCallsOf(rows) })
    }
    if (counter[2] === '/hand-overs') {
      const file = body.form === 'file', child = labYears(made.details) < 18
      const no = works.map((work, at) => [work, labGiveOut(work)[body.form] ?? (labResultOf(work).currentReleasedVersion !== body.results[at].resultVersion ? 'RESULT_CHANGED' : null)]).find(([, code]) => code)
      if (no) return [409, { ...pocProblem(409, no[1], 'It can’t be given out.')[1], workItemId: no[0].id }]
      const hidden = works.find(work => work.walkIn.private || labNeedsDoctor(work))
      // An adult's critical paper may be collected: the patient is called all the same.
      if (body.to === 'collector' ? file || !made.details.collector || works.some(work => work.walkIn.private || (child && labNeedsDoctor(work))) : body.to !== (made.details.guardian ? 'guardian' : 'patient') || (child && file)) return pocProblem(409, 'RECEIVER_NOT_ALLOWED', 'Not to this person.')
      if (new Set(body.checked).size < 2) return pocProblem(422, 'TWO_CHECKS_NEEDED', 'Check two things.')
      if (hidden && !body.privateTalk) return pocProblem(422, 'PRIVATE_TALK_NEEDED', 'Talk in private first.')
      if (file ? !['whatsapp', 'email', 'other'].includes(body.way) || !body.sentTo || (body.way === 'email' && body.sentTo !== 'other_address') : body.way !== null || body.sentTo !== null || body.personPresent !== null || body.addressReadBack !== null) return pocProblem(400, 'VALIDATION_FAILED', 'Say where it goes.')
      if (file && !body.addressReadBack) return pocProblem(422, 'READ_BACK_NEEDED', 'Read it back.')
      if (file && !body.personPresent && body.sentTo !== 'number_on_request') return pocProblem(422, 'PERSON_MUST_BE_PRESENT', 'They must be here.')
      const of = { id: `ho-${made.handOvers.length + 1}-${made.request.id}`, at: iso(), recordedAt: iso(), typedLater: false, by: 'Dr Tunde Bello', form: body.form, to: body.to, way: body.way, sentTo: body.sentTo,
        testNames: works.map(work => work.testName), workItemIds: works.map(work => work.id), wrongAddress: null }
      made.handOvers.push(of)
      if (key) walkInsMade.set(key, { sent: JSON.stringify(body), works, id: of.id, at: of.at })
      return [201, { handOverId: of.id, handedOverAt: of.at, replayed: false, refusal: null, content: labHandOverContent(made, works, body.form, of.id) }]
    }
    if (counter[2] === '/collect') {
      if (!body.personChecked || !body.slipSigned || (made.request.outside ? body.paperCompared !== true : body.paperCompared !== null)) return pocProblem(422, 'SAMPLE_CHECKS_NEEDED', 'Answer each check.')
      if (works.some(work => work.walkIn.notForAge)) return about(422, 'TEST_NOT_FOR_AGE', works.filter(work => work.walkIn.notForAge))
      const taken = works.filter(work => work.sample && !work.walkIn.takeAgain)
      if (taken.length) return about(409, 'SAMPLE_ALREADY_TAKEN', taken)
      const drawn = body.collectedAt ? Date.parse(body.collectedAt) : Date.now(), got = body.receivedAt ? Date.parse(body.receivedAt) : Date.now()
      const rule = !(drawn <= Date.now() + 2 * MIN) || !(got <= Date.now() + 2 * MIN) ? 'future' : drawn < Date.now() - 7 * DAY ? 'too_old' : body.received && got < drawn - 1000 ? 'before_collected' : null
      if (rule) return [422, { ...pocProblem(422, 'SAMPLE_TIME_NOT_ALLOWED', 'This time is not possible.')[1], rule }]
      const kindless = works.filter((work, index) => !work.walkIn.tube && !body.samples[index].specimenType)
      if (kindless.length) return about(422, 'SPECIMEN_TYPE_NEEDED', kindless)
      const tests = works.map((work, index) => {
        const { specimenType, tube } = body.samples[index]
        const accession = labAccession(work.id, specimenType ?? (work.walkIn.tube.startsWith('Urine') ? 'Urine' : 'Blood'), body.received ? 'received' : 'collected')
        work.sample = { collectedAt: new Date(drawn).toISOString(), drawnBy: body.drawnBy, fasting: body.fasting, medicines: body.medicines, pregnant: body.pregnant, lastPeriod: body.lastPeriod }
        Object.assign(work.walkIn, { takeAgain: false, call: null, tube: tube ?? work.walkIn.tube, swap: work.walkIn.swap === 'named' ? null : work.walkIn.swap })
        return { workItemId: work.id, accessionId: accession.id, accessionNumber: accession.accessionNumber, specimen: accession.specimens[0].id, tube: work.walkIn.tube }
      })
      return keep({ tests, lateSample: drawn < Date.now() - DAY })
    }
    if (counter[2] === '/cancel') {
      const reason = String(body.reason ?? '').trim()
      if (reason.length < 8 || reason.length > 500) return pocProblem(400, 'VALIDATION_FAILED', 'Say why.')
      if (works.some(resultOf)) return about(409, 'RESULT_ENTERED', works.filter(resultOf))
      const off = works.filter(work => !work.sample), bill = pocBills.find(entry => entry.lines.some(line => rows.some(work => work.id === line.workItemId)))
      for (const work of works) Object.assign(work.walkIn, { ended: { at: iso(), by: 'Dr Tunde Bello', reason }, takeAgain: false, call: null })
      if (bill) settleBill(Object.assign(bill, { lines: bill.lines.filter(line => !off.some(work => work.id === line.workItemId)) }))
      return keep({ linesTakenOff: bill ? off.map(work => work.id) : [], linesStay: works.filter(work => work.sample).map(work => work.id), refundDueKobo: bill ? Math.max(0, bill.paidKobo - bill.totalKobo) : 0 })
    }
    if (!body.reason || (body.reason === 'other' && String(body.note ?? '').trim().length < 3)) return pocProblem(400, 'VALIDATION_FAILED', 'Say why.')
    if (works.some(work => !work.sample || work.walkIn.takeAgain)) return about(409, 'SAMPLE_NOT_TAKEN', works.filter(work => !work.sample || work.walkIn.takeAgain))
    if (works.some(resultOf)) return about(409, 'RESULT_ENTERED', works.filter(resultOf))
    const swapped = body.reason === 'may_be_swapped'
    const sameTube = rows.filter(work => !works.includes(work) && work.sample && !work.walkIn.takeAgain && work.walkIn.tube === works[0].walkIn.tube && work.sample.collectedAt === works[0].sample.collectedAt)
    for (const work of works) {
      Object.assign(work.walkIn, { takeAgain: true, call: { about: 'new_sample', state: null, dueAt: null, lateAt: null } })
      for (const specimen of labAccessions.get(work.accessionId)?.specimens ?? []) Object.assign(specimen, { status: 'rejected', version: specimen.version + 1 })
    }
    if (swapped) for (const work of rows) work.walkIn.swap = 'asked'
    return keep({ takeAgain: works.map(work => work.id), sameTube: sameTube.map(work => work.id), swapQuestion: swapped })
  }
  return null
}

// ------------------------------------------------------- the card by email --
// BACKEND-NEEDS.md §2 (hid-system docs/INTERFACE_CONTRACT.md §59): only with `cardShares` on. Made-up people only. Any six
// digits open the card except 000000, a wrong code, and 999999, for a link that opens nothing now. Links sent here live in
// memory only. An address starting `blocked@` is never emailed: its link is recorded already ended (`not_sent`), as the
// backend does. For one starting `pending@` it isn't known whether the email arrived. Neither ends an earlier link to the
// same address.
const cardShares = []
const CARD_VIEW = {
  viewId: 'view-demo', card: { fullName: 'Adaeze Okafor', healthId: 'HID-ADA2345', ninVerified: true },
  scope: 'card_and_records', sharedByFirstName: 'Adaeze', recipientHint: 'd•••@example.test', reference: 'K7P2-QX9M',
}
/** One patient's view at a time, as the page names it (X-Card-View): over once closed. */
let cardViewOpen = false
const cardHint = email => `${String(email)[0] ?? '?'}•••@${String(email).split('@')[1] ?? 'example.test'}`
const cardProblem = (status, code, extra = {}) => [status, { type: 'about:blank', title: code, status, code, detail: code, ...extra }]

function cardShareRoute(method, path, request) {
  if (!options.cardShares) return null
  const body = request.body ?? {}
  if (path === '/identity/me/card-shares' && method === 'GET') {
    return [200, { items: cardShares, createdToday: cardShares.length, dailyLimit: 5, liveCount: cardShares.filter(x => x.status === 'active').length, liveLimit: 20 }]
  }
  if (path === '/identity/me/card-shares' && method === 'POST') {
    const email = typeof body.email === 'string' ? body.email.trim() : 'dr.bello@example.test'
    const blocked = /^blocked@/i.test(email), pending = /^pending@/i.test(email)
    let replacedId = null
    for (const old of blocked || pending ? [] : cardShares) {
      if (old.status === 'active' && old.recipientEmail?.toLowerCase() === email.toLowerCase()) {
        Object.assign(old, { status: 'ended', endedAt: iso(), endedReason: 'replaced', recipientEmail: null, label: null }); replacedId = old.id
      }
    }
    const duration = body.duration === '7d' ? '7d' : '24h'
    const share = { id: `cs-${cardShares.length + 1}`, reference: `K7P${cardShares.length + 2}-QX9M`, recipientEmail: email, label: body.label ?? null,
      recipientHint: cardHint(email), scope: body.scope === 'card' ? 'card' : 'card_and_records', duration, createdAt: iso(),
      expiresAt: iso(duration === '7d' ? 7 * DAY : DAY), status: 'active', endedAt: null, endedReason: null, lockedUntil: null, delivery: pending ? 'pending' : 'sent',
      openCount: 0, lastOpenedAt: null,
      ...(blocked ? { recipientEmail: null, label: null, status: 'ended', endedAt: iso(), endedReason: 'not_sent', delivery: 'not_sent' } : {}) }
    cardShares.unshift(share)
    return [201, { share, delivery: share.delivery, replacedId, replayed: false }]
  }
  const end = path.match(/^\/identity\/me\/card-shares\/([^/]+)\/end$/)
  if (end && method === 'POST') {
    const share = cardShares.find(x => x.id === end[1])
    if (!share) return cardProblem(404, 'CARD_SHARE_NOT_FOUND')
    if (share.status === 'active') Object.assign(share, { status: 'ended', endedAt: iso(), endedReason: 'patient_ended', recipientEmail: null, label: null })
    return [200, { share }]
  }
  if (path === '/card-share/availability') return [204, null]
  if (path === '/card-share/code' && method === 'POST') return [202, { sentTo: 'd•••@example.test', expiresInSeconds: 600, resendAfterSeconds: 60 }]
  if (path === '/card-share/verify' && method === 'POST') {
    if (body.code === '000000') return cardProblem(400, 'CARD_SHARE_CODE_WRONG', { attemptsLeft: 4 })
    if (body.code === '999999') return cardProblem(410, 'CARD_SHARE_ENDED')
    cardViewOpen = true
    return [200, { ...CARD_VIEW, expiresAt: iso(DAY), viewExpiresAt: iso(30 * MIN) }]
  }
  if (path === '/card-share/end-view' && method === 'POST') { cardViewOpen = false; return [204, null] }
  if ((path === '/card-share/view' || path === '/card-share/records') && !cardViewOpen) return cardProblem(410, 'CARD_SHARE_VIEW_ENDED')
  if (path === '/card-share/view') return [200, { ...CARD_VIEW, expiresAt: iso(DAY), viewExpiresAt: iso(30 * MIN) }]
  if (path === '/card-share/records') {
    return [200, { scope: CARD_VIEW.scope, encounters: patient.records.encounters, encountersMore: false, notes: patient.records.notes, notesMore: false,
      importedRecords: [], importedRecordsMore: false, importedHealthProfile: null,
      // ehr-api's names: medications and notes (hid-system card-share-records.service.ts).
      healthProfile: { bloodGroup: patient.healthProfile.bloodGroup, genotype: patient.healthProfile.genotype, allergies: patient.healthProfile.allergies,
        chronicConditions: patient.healthProfile.chronicConditions, medications: patient.healthProfile.currentMedications, notes: patient.healthProfile.medicalNotes },
      patientEntries: [], patientEntriesMore: false, diagnoses: [], prescriptions: [], labRequests: [],
      vitals: [], documents: [], limit: 50 }]
  }
  if (path === '/card-share/stop' && method === 'POST') {
    return /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(String(body.stopToken ?? '')) ? [204, null] : cardProblem(400, 'CARD_SHARE_LINK_INVALID')
  }
  return null
}

export function respond(method, path, workspace, request = {}) {
  const csrfCookie = { 'Set-Cookie': `hid_access_csrf=${CSRF}; Path=/; SameSite=Lax` }
  if (path === '/auth/session' && method === 'GET') return { status: 200, body: workspace === 'provider' ? staffSession() : patientSession(), headers: csrfCookie }
  if (path === '/auth/refresh' && method === 'POST') return { status: 200, body: workspace === 'provider' ? staffSession() : patientSession(), headers: csrfCookie }
  if (path === '/auth/logout' && method === 'POST') return { status: 204, body: null, headers: {} }
  if (path === '/admin/session' && method === 'GET') {
    return { status: 200, body: { actor: ADMIN_ACTOR }, headers: { 'Set-Cookie': `hid_access_admin_csrf=${CSRF}; Path=/; SameSite=Lax` } }
  }
  const handler = workspace === 'admin' ? adminRoute : workspace === 'provider' ? staffRoute : patientRoute
  // Point of care (proposed routes) for the provider workspace, with the request's body and query when the caller has them.
  const hit = (workspace === 'admin' ? adminOutreachRoute(method, path, request) : null)
    ?? (workspace === 'provider' ? registrationRoute(method, path, request) ?? labRoute(method, path, request)
    ?? outreachCampaignRoute(method, path, request) ?? outreachSignupRoute(method, path, request) ?? pointOfCareRoute(method, path, request) : null)
    ?? (workspace === 'patient' ? cardShareRoute(method, path, request) : null)
    ?? handler(method, path, request)
  return hit ? { status: hit[0], body: hit[1], headers: {} } : null
}

export function notServed(method, path) {
  return { type: 'about:blank', title: 'NOT_FOUND', status: 404, code: 'NOT_FOUND', detail: `Mock gateway does not serve ${method} ${path}` }
}
