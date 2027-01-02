/**
 * Product pages, written the way a nurse or a lab manager would say it (owner, 2026-12-19):
 * the promise, why it matters, how the team uses it, what it connects to, and one last
 * action. Facts are the same as the product catalogue (`product-details.ts`); only the
 * wording is plainer. Screens are the demo tenant with sample data, never a real patient.
 */

export type ProductPageSlug = 'ehr' | 'laboratory' | 'pharmacy' | 'migrate' | 'api' | 'outreach'

export interface ProductPage {
  readonly slug: ProductPageSlug
  readonly name: string
  readonly icon: string
  readonly headline: string
  readonly accent: string
  readonly lede: string
  /** The hero's real screen, or a live scene when the product has no single screen to show. */
  readonly view: { readonly image: string; readonly alt: string } | { readonly scene: ProductPageSlug }
  readonly storyTitle: string
  readonly story: readonly [string, string]
  readonly stepsTitle: string
  readonly steps: readonly { readonly title: string; readonly body: string }[]
  /** Other products this one works with, by slug, each with one line on how. */
  readonly connects: readonly { readonly slug: ProductPageSlug; readonly body: string }[]
  readonly closingTitle: string
  readonly closingBody: string
}

export const PRODUCT_PAGES: readonly ProductPage[] = [
  {
    slug: 'ehr', name: 'EHR System', icon: 'person',
    headline: "Every patient's record in one place,", accent: 'from the front desk to the doctor.',
    lede: 'Find patients by Health ID, run consultations, and send lab tests and prescriptions without paper files.',
    view: { image: '/brand/snippets/dash-home.webp', alt: 'Health ID EHR home for a demo hospital, sample data' },
    storyTitle: 'Built around the patient, not the file number.',
    story: [
      'In most hospitals a patient is a folder number. Move to another hospital and their history starts again.',
      'With Health ID, the record follows the patient. It opens only when they approve, and only for the staff who need it.',
    ],
    stepsTitle: 'How your team uses it.',
    steps: [
      { title: 'Find the patient', body: 'Search by Health ID or scan their card before creating anything new. No duplicate folders.' },
      { title: 'Consult', body: 'Record the complaint, findings, diagnosis and treatment plan in one note.' },
      { title: 'Prescribe', body: 'Send prescriptions straight to the pharmacy, typed and clear.' },
      { title: 'Order tests', body: 'Send lab requests and get checked results back in the record.' },
      { title: 'Vitals and documents', body: 'Take vitals at triage and attach documents to the right patient.' },
      { title: 'Roles and access', body: 'Each person sees only what their role allows, and every view is recorded.' },
    ],
    connects: [
      { slug: 'laboratory', body: 'Send test requests and get checked results back.' },
      { slug: 'pharmacy', body: 'Send prescriptions and keep the medicine history.' },
      { slug: 'migrate', body: 'Bring old paper files into the record.' },
      { slug: 'api', body: 'Coming soon: connect software you already use.' },
    ],
    closingTitle: 'Ready to leave paper files behind?',
    closingBody: 'Start with the front desk and add departments when you are ready.',
  },
  {
    slug: 'laboratory', name: 'Laboratory System', icon: 'laboratory',
    headline: 'Every sample tracked,', accent: 'every result sent to the right patient.',
    lede: "Receive test requests, take payment, track each sample and release checked results straight to the patient's record.",
    view: { image: '/brand/snippets/dash-lab.webp', alt: 'Health ID lab work list for a demo hospital, sample data' },
    storyTitle: "A result shouldn't end up as a PDF on someone's phone.",
    story: [
      'Between the request slip, the sample book and the printed report, results get lost or reach the wrong person.',
      "With Health ID, a released result goes into the patient's record, and the doctor who asked for it sees it there.",
    ],
    stepsTitle: 'How your lab uses it.',
    steps: [
      { title: 'Receive requests', body: 'Requests from doctors arrive in your work list. Add walk-in patients too.' },
      { title: 'Confirm the patient', body: 'Check their Health ID so the sample matches the right person.' },
      { title: 'Collect the sample', body: 'Record the sample type, the time and who took it.' },
      { title: 'Run the test', body: 'Follow each test from waiting to testing to review.' },
      { title: 'Enter results', body: 'Type results into a structured form, not a free note.' },
      { title: 'Check and release', body: 'An authorised person approves each result before it goes out.' },
    ],
    connects: [
      { slug: 'ehr', body: 'Receive requests from doctors and send results back.' },
      { slug: 'api', body: 'Coming soon: connect the lab system you already have.' },
    ],
    closingTitle: 'Bring your laboratory onto Health ID.',
    closingBody: 'For hospital labs, diagnostic centres and screening programmes.',
  },
  {
    slug: 'pharmacy', name: 'Pharmacy System', icon: 'medicine',
    headline: 'Typed prescriptions,', accent: 'and a record of every medicine you give.',
    lede: "Prescriptions arrive from the doctor, ready to read. Check payment, dispense, and the patient's medicine history stays up to date.",
    view: { image: '/brand/snippets/dash-pharm.webp', alt: 'Health ID pharmacy prescriptions for a demo hospital, sample data' },
    storyTitle: 'Medicine history is health history.',
    story: [
      'Handwritten prescriptions get misread, and what a patient took last year is often a guess.',
      "With Health ID, every prescription and every dispensing is recorded against the patient's Health ID.",
    ],
    stepsTitle: 'How your pharmacy uses it.',
    steps: [
      { title: 'Receive prescriptions', body: 'Prescriptions from Health ID doctors land in your queue, typed and clear.' },
      { title: 'Confirm the patient', body: "Check the patient's Health ID before you dispense." },
      { title: 'Review first', body: 'Look over each item and its details before you record it.' },
      { title: 'Dispense', body: 'Record the medicine, the quantity and how to take it.' },
      { title: 'Correct mistakes', body: 'Reverse a dispensing when it is wrong. The history stays.' },
      { title: 'Roles and access', body: 'Pharmacists, technicians and cashiers each see only their part.' },
    ],
    connects: [
      { slug: 'ehr', body: 'Receive prescriptions from doctors.' },
      { slug: 'api', body: 'Coming soon: connect the pharmacy system you already have.' },
    ],
    closingTitle: 'Bring your pharmacy onto Health ID.',
    closingBody: 'For hospital pharmacies and community pharmacies.',
  },
  {
    slug: 'migrate', name: 'Records Migration', icon: 'file',
    headline: 'Your paper files,', accent: 'turned into records you can search.',
    lede: "Photograph old patient files. Health ID reads each page, a person checks it, and it joins the right patient's history.",
    view: { scene: 'migrate' },
    storyTitle: 'Scanning alone just makes digital paper.',
    story: [
      "A scanned page is still a picture. Nobody can search it, and it's easy to file under the wrong patient.",
      'Health ID reads the page into proper fields, and a person checks it before it is added.',
    ],
    stepsTitle: 'How your team moves the files.',
    steps: [
      { title: 'Photograph', body: 'Take pictures of files with a phone or a scanner.' },
      { title: 'Organise', body: 'Each batch becomes a job, linked to its pages.' },
      { title: 'Read', body: 'Health ID pulls visits, diagnoses and treatments from each page.' },
      { title: 'Check', body: 'A person reviews what was read and fixes anything wrong.' },
      { title: 'Confirm the patient', body: 'Match each page to the right patient.' },
      { title: 'Add to the record', body: "Checked pages join the patient's history, opened only with their approval." },
    ],
    connects: [
      { slug: 'ehr', body: 'Checked pages appear in the patient record.' },
    ],
    closingTitle: 'Bring your old records with you.',
    closingBody: 'Start with the files you open most and keep going.',
  },
  {
    slug: 'api', name: 'API Integration', icon: 'code',
    headline: 'Keep your software,', accent: 'and connect it to Health ID.',
    lede: 'Coming soon: look up patients, ask for their approval, and read or send records from the system you already use. Request access and we will tell you when you can connect.',
    view: { scene: 'api' },
    storyTitle: "You don't need another dashboard to use Health ID.",
    story: [
      'If your hospital, lab or pharmacy already has software, keep it. We are building the way to connect it.',
      "Every request will carry your facility, the staff member and the reason, and records will open only with the patient's approval.",
    ],
    stepsTitle: 'What you will be able to connect.',
    steps: [
      { title: 'Patient identity', body: 'Create, check and find Health IDs.' },
      { title: 'Patient lookup', body: 'Look up a Health ID from your facility.' },
      { title: 'Patient approval', body: 'Ask the patient for access, and manage it.' },
      { title: 'Read records', body: 'Read records once the patient approves.' },
      { title: 'Send records', body: 'Send consultations, lab results and dispensing back.' },
      { title: 'Access log', body: 'See every request, recorded for audit.' },
    ],
    connects: [
      { slug: 'ehr', body: 'Write to the patient record.' },
      { slug: 'laboratory', body: 'Send lab results from your system.' },
      { slug: 'pharmacy', body: 'Send dispensing from your system.' },
    ],
    closingTitle: 'Be among the first to connect.',
    closingBody: 'For hospital networks, software vendors, labs and pharmacy systems. Tell us what you use today.',
  },
  {
    slug: 'outreach', name: 'Community Outreach', icon: 'people',
    headline: 'Register people in the field,', accent: 'and link each one to their Health ID.',
    lede: 'Run campaigns and health weeks without a paper register. Every registration counts later, at any clinic.',
    view: { image: '/brand/snippets/dash-outreach.webp', alt: 'Health ID outreach registrations for a demo campaign, sample data' },
    storyTitle: 'A registration in the field should count everywhere.',
    story: [
      'Outreach registers often stay on paper, and the people on them start again at the clinic.',
      'With Health ID, each person registered in the field is linked to their Health ID, so the visit joins their record.',
    ],
    stepsTitle: 'How your team runs it.',
    steps: [
      { title: 'Plan a campaign', body: 'Set the programme, the place and the date.' },
      { title: 'Add your team', body: 'Give each staff member an account, so every registration has a name.' },
      { title: 'Register people', body: 'Take the details you need on the spot.' },
      { title: 'Check for a match', body: 'See if the person already has a Health ID.' },
      { title: 'Link their Health ID', body: 'Join the registration to their record once confirmed.' },
      { title: 'Track progress', body: 'See who is registered and who still needs linking.' },
    ],
    connects: [
      { slug: 'ehr', body: 'Linked visits appear in the patient record.' },
    ],
    closingTitle: 'Take registration where people are.',
    closingBody: 'For public health programmes, screenings and community health weeks.',
  },
]

export function findProductPage(slug: string): ProductPage | undefined {
  return PRODUCT_PAGES.find(page => page.slug === slug)
}
