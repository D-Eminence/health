/**
 * Copy for the healthcare provider surface.
 *
 * Held apart from the components so the words can be reviewed, corrected and
 * eventually translated without touching layout code.
 *
 * The healthcare provider homepage carries the hero, benefits, product
 * switcher, pricing and closing call to action. Deeper detail remains on its
 * dedicated page, so no claim needs to be repeated.
 */

export const PROVIDER_HERO = {
  headline: "One Health ID that carries each patient's records",
  headlineAccent: 'from your clinic to the lab to the pharmacy.',
  lede: 'Register patients, run consultations, and send lab tests and prescriptions in one system. Start with one department.',
  primary: 'Set up your facility',
  secondary: 'Book a demo',
} as const

/** The section the hero's dashboard lands in, inside a desktop monitor (owner, 2026-12-23). */
export const PROVIDER_MONITOR = {
  title: 'Your whole facility, on one screen.',
  text: 'The front desk, consultations, the lab and the pharmacy work from the same patient record. Start with one department and add the rest when you are ready.',
  link: 'See every product',
} as const

/** The hero's product view: the real EHR home of the demo hospital (sample data). */
export const PROVIDER_HERO_VIEW = {
  address: 'ehr.healthidentitydirectory.com',
  image: { src: '/brand/snippets/dash-home.webp', alt: 'The Health ID EHR home for a demo hospital: lab tests, prescriptions to dispense and work that needs attention, sample data', width: 2160, height: 1350 },
} as const

/** The products, each sold in one block: a live scene on the blue mesh, then name, line and a way to its page. */
export const PROVIDER_PRODUCTS = {
  title: 'Everything your facility runs on.',
  lede: 'Start with the one you need most. Each works from the same Health ID.',
  items: [
    { id: 'ehr', icon: 'person', name: 'EHR System', slug: 'ehr', link: 'Explore the EHR System',
      text: "Find any patient by Health ID or a scan of their card. Run triage, consultations, orders and notes in one place, and their history opens once they approve." },
    { id: 'laboratory', icon: 'laboratory', name: 'Laboratory System', slug: 'laboratory', link: 'Explore the Laboratory System',
      text: "Test orders land in the lab's work list. Follow each sample from waiting to testing to release, and send every result back to the right patient." },
    { id: 'pharmacy', icon: 'medicine', name: 'Pharmacy System', slug: 'pharmacy', link: 'Explore the Pharmacy System',
      text: 'Prescriptions arrive typed from the doctor, with the dose, how often and for how long. See what is paid, dispense, and keep a record of every medicine given.' },
    { id: 'migrate', icon: 'file', name: 'Records Migration', slug: 'migrate', link: 'Explore Records Migration',
      text: "Photograph your paper files. Health ID reads each page, a person checks it, and it joins the right patient's history." },
    { id: 'outreach', icon: 'people', name: 'Community Outreach', slug: 'outreach', link: 'Explore Community Outreach',
      text: 'Register people at outreaches and campaigns, then link each one to their Health ID so the visit joins their record.' },
    { id: 'api', icon: 'code', name: 'API Integration', slug: 'api', link: 'Explore API Integration',
      text: 'Coming soon: keep the system you already use and connect it to Health ID, with every request tied to your facility. You can request access now.' },
  ],
} as const

/** Who it is for: one panel per kind of facility, each showing the real screen they would work in. */
export const PROVIDER_USES = {
  title: 'Built for every kind of facility.',
  items: [
    { id: 'hospitals', title: 'Hospitals and clinics',
      text: 'One patient record across every department and branch. Start at the front desk and add the lab and pharmacy when you are ready.',
      image: '/brand/snippets/dash-home.webp', address: 'ehr.healthidentitydirectory.com', alt: 'Health ID EHR home, sample data', mesh: 1 },
    { id: 'labs', title: 'Laboratories and diagnostic centres',
      text: "Receive orders, track every sample, and send checked results straight to the patient's record.",
      image: '/brand/snippets/dash-lab.webp', address: 'lab.healthidentitydirectory.com', alt: 'Health ID lab work list, sample data', mesh: 2 },
    { id: 'pharmacies', title: 'Pharmacies',
      text: 'Typed prescriptions, payment status beside each one, and a dispensing record for every medicine.',
      image: '/brand/snippets/dash-pharm.webp', address: 'pharmacy.healthidentitydirectory.com', alt: 'Health ID pharmacy prescriptions, sample data', mesh: 3 },
    { id: 'public-health', title: 'Public health programmes',
      text: 'Register communities in the field without starting another paper register, and link each person to their Health ID.',
      image: '/brand/snippets/dash-outreach.webp', address: 'outreach.healthidentitydirectory.com', alt: 'Health ID outreach registrations, sample data', mesh: 1 },
  ],
  action: 'Book a demo',
} as const

/** Patients stay in control: the patient's real approval screen, then the controls behind it. */
export const PROVIDER_TRUST = {
  title: 'Patients stay in control.',
  lede: 'A Health ID finds the patient. Their records open only when they say yes.',
  items: [
    { icon: 'shield', strong: true, title: 'Patients approve access', text: 'Records open with the patient\'s PIN or their approval in the Health ID app. A Health ID alone opens nothing.' },
    { icon: 'check', strong: true, title: 'Every view is recorded', text: 'Who opened a record, when and why stays on file, and patients can see it in their app.' },
    { icon: 'people', strong: false, title: 'Access by role', text: 'Staff see what their job needs, only at the facility they are working in.' },
    { icon: 'activity', strong: false, title: 'Emergency access, by policy', text: 'When a patient cannot approve, approved emergency access supports urgent care, and it is recorded.' },
  ],
} as const

export const PROVIDER_CLOSING = {
  title: 'Ready to bring your facility onto Health ID?',
  lede: 'Start with one department and the records you already have.',
  primary: 'Set up your facility',
  secondary: 'Book a demo',
} as const

/** Section 3 of the homepage. The modules themselves come from the catalogue. */
export const PRODUCTS_SECTION = {
  eyebrow: 'HID Modules',
  title: 'One identity. Every system.',
  lede: 'Explore supported workflows for patient identity, clinical records, laboratory results, prescription dispensing, outreach cases and document migration.',
} as const

export const STANDARDS = {
  eyebrow: 'Security and record design',
  title: 'Controls visible in the current workflow.',
  items: [
    {
      name: 'Clinical records',
      summary: 'Encounters, notes and diagnoses.',
      body: 'Supported record routes keep clinical entries linked to the appropriate patient and encounter.',
    },
    {
      name: 'Facility context',
      summary: 'Organisation-scoped access.',
      body: 'Staff requests carry an authorised facility, role and purpose of use.',
    },
    {
      name: 'Patient access',
      summary: 'Consent and emergency paths.',
      body: 'Patient record access is checked through the supported consent, PIN and emergency workflows.',
    },
    {
      name: 'Audit',
      summary: 'Attributable activity.',
      body: 'Access and important changes are recorded with actor and request context.',
    },
  ],
  disclaimer:
    'These descriptions are based on supported platform workflows; they are not a certification claim.',
} as const

export const ACCESS_SECTION = {
  title: 'Connected records, protected by consent and access controls.',
  lede: 'Access to patient information remains controlled by role, purpose and authorised scope.',
  controls: [
    {
      title: 'Role-based access',
      body: 'Staff receive access appropriate to their responsibilities.',
    },
    {
      title: 'Patient authorisation',
      body: "A Health ID alone does not automatically unlock a patient's medical history.",
    },
    {
      title: 'Scoped access',
      body: 'Access can be limited to the information required for the care being provided.',
    },
    {
      title: 'Emergency access',
      body: 'Approved emergency access can support urgent clinical care when a patient cannot provide normal authorisation.',
    },
    {
      title: 'Audit history',
      body: 'Record access and important clinical actions remain attributable to the users who performed them.',
    },
  ],
} as const

export const PRICING = {
  title: 'Pay for what you use.',
  lede: "Pick the products your facility needs. We'll confirm the price with you before you start.",
  enterprise: 'Several branches, every product, or your own setup?',
  enterpriseAction: 'Talk to us about a plan',
} as const

export const PROVIDER_CTA = {
  title: 'Ready to modernise healthcare delivery?',
  lede: 'Pilots begin with one facility, one department, and the records you already hold.',
  primary: 'Set up your facility',
  secondary: 'Hospital sign in',
} as const
