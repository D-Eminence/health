import type { OutreachConsentLanguage, OutreachConsentMethod } from './staff/api'

/*
 * The words of open sign-up on outreach. (owner decisions of 11 November 2026): the organiser terms an organiser
 * accepts, and the notice each person is given before they are registered. The owner reviewed and approved the
 * joint-controller terms and the DPIA (decision 4) as version 2026-11-01. Version 2026-11-14 is that same text with one
 * sentence taken out of "Health ID does not check your group" (owner, in chat on 14 November 2026: "I don't want
 * \"unverified\" anywhere"): that the people registered are told the group is unverified, which the one-line notice (Q76)
 * no longer says. Identity accepts both versions; its availability read may still name 2026-11-01, which is older than
 * this page's, so sign-up goes on (organiserTermsAheadOfPage).
 * Plain English throughout; nothing here decides anything, Identity and Outreach do.
 */

/** The organiser terms' version, one Identity accepts (identity-api OUTREACH_ORGANISER_TERMS_VERSIONS). */
export const ORGANISER_TERMS_VERSION = '2026-11-14'

/**
 * Whether the terms Identity names as current are newer than the ones this page shows, so the page must be reloaded
 * before anyone accepts them. Versions are dates (YYYY-MM-DD), so they compare as text. Identity naming an older version
 * (2026-11-01, while its availability read is not yet moved) is not a reason to stop sign-up: it accepts this page's too.
 */
export function organiserTermsAheadOfPage(identityVersion: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(identityVersion) ? identityVersion > ORGANISER_TERMS_VERSION : identityVersion !== ORGANISER_TERMS_VERSION
}
/**
 * The registration notice's version, recorded with each person's agreement (outreach-api consent.textVersion: any version
 * of its shape is taken, so a new one needs no backend change).
 */
export const REGISTRATION_NOTICE_VERSION = 'outreach-notice-2026-12-30'
/** The longest note an outreach group may keep on a registration (outreach-api OUTREACH_NOTES_LIMIT). */
export const OUTREACH_NOTES_LIMIT = 1000
/** How long details never linked to a Health ID are kept (owner decision 3). */
export const RETENTION_WORDS = '1 year after the campaign closes (or 1 year after it starts, if it is never closed)'

/** One section of the organiser terms: a heading and its paragraphs or points. */
export interface TermsSection {
  readonly heading: string
  readonly paragraphs: readonly string[]
  readonly points?: readonly string[]
}

/**
 * The organiser terms (version 2026-11-14), as the organiser reads them before accepting, and on their own page. Health
 * ID is a joint controller with each organiser; an organiser reports a breach within 24 hours; it is free for now.
 */
export const ORGANISER_TERMS: readonly TermsSection[] = [
  { heading: 'What Health ID Outreach is', paragraphs: [
    'Health ID Outreach lets your group register people you meet at health outreach events, such as screening days, '
      + 'vaccination drives and health talks. Your group gets its own private space. Only your own team can see what you '
      + 'collect. You never see any hospital’s records or the Health ID register.',
    'Health ID Outreach is free for now. If that ever changes, we will tell you before it does, and nothing will be charged '
      + 'without your agreement.',
  ] },
  { heading: 'Who looks after the details you collect', paragraphs: [
    'Your group and Health ID are joint controllers of the personal details you collect on Health ID Outreach, as the '
      + 'Nigeria Data Protection Act 2023 calls it. This means you and Health ID are both responsible for looking after them.',
    'Your group decides when and where to hold events and who to register. Health ID decides how the details are stored, '
      + 'who can see them, how long they are kept and when they are deleted.',
  ] },
  { heading: 'What you agree to do', paragraphs: [], points: [
    'Read the registration notice to each person (or let them read it) before you register them, and record how they agreed.',
    'For anyone under 18, register them only with their parent or guardian’s agreement, and record the guardian’s name.',
    'Collect only what the form asks for. Do not write diagnoses, test results or other health details in the notes.',
    'Use Health ID Outreach only for real outreach work. Do not use it to collect phone numbers for marketing, politics, '
      + 'religion or anything else.',
    'Invite only people you know and trust to your team, and remove anyone who stops helping.',
    'Keep your password to yourself, lock your phone or computer, and sign out on a shared device.',
    'Do not copy people’s details out of Health ID Outreach into other lists, chats or spreadsheets.',
  ] },
  { heading: 'Report a problem within 24 hours', paragraphs: [
    'Tell Health ID support within 24 hours of finding out if details may have been seen by someone who should not see '
      + 'them. For example: a phone or laptop with Health ID Outreach open is lost or stolen, someone else used your login, '
      + 'or details were sent to the wrong person.',
    'Health ID then decides what must be done, including telling the Nigeria Data Protection Commission when the law '
      + 'requires it.',
  ] },
  { heading: 'Health ID does not check your group', paragraphs: [
    'Health ID does not check who you are before your campaigns start. Do not use a name that suggests you are a hospital, '
      + 'a ministry or another official body.',
    'Health ID may pause your group, or close a campaign, if these terms are not followed or if people report a problem. '
      + 'While your group is paused, nobody in it can register anyone.',
  ] },
  { heading: 'How long details are kept', paragraphs: [
    `The details of people who are never linked to a Health ID are kept for ${RETENTION_WORDS}. Then they are deleted `
      + 'automatically. Health ID can delete one person’s details sooner if they ask.',
  ] },
  { heading: 'Health ID linking', paragraphs: [
    'Your team cannot link the people you register to a Health ID. Each person links their own Health ID later, from '
      + 'their own Health ID account.',
  ] },
  { heading: 'Stopping', paragraphs: [
    'You can stop using Health ID Outreach at any time by contacting Health ID support. Details already collected are '
      + 'kept and deleted as described above.',
  ] },
]

/** The few points the organiser sees beside the box they tick, with the full terms a link away. */
export const ORGANISER_TERMS_SUMMARY: readonly string[] = [
  'Your group and Health ID are joint controllers of the details you collect: you both look after them.',
  'Read the notice to each person and record how they agreed. A parent or guardian agrees for anyone under 18.',
  'Tell Health ID support within 24 hours if details may have been seen by the wrong person.',
]

/**
 * The registration notice (version outreach-notice-2026-12-30), read to each person before they are registered.
 * `group`: the outreach group's name, as the working facility is named. The owner's one line (Q76, in chat on
 * 2026-11-13), which replaced the longer 2026-11-14 notice, with one plain sentence added on 17 Dec 2026: the owner
 * decided that the agreement given at registration covers the sensitive tests ("Remove the consent tick, the age tick
 * box at the registration covers it"), replacing the agreement a test the DPO had approved, so the notice now says those
 * tests may be done and recorded. On 30 Dec 2026 the owner replaced "Only this team and Health ID can see them": a Health
 * ID carries what was recorded at an outreach too, and a hospital can see it through the Health ID.
 */
export function registrationNotice(group: string): readonly string[] {
  const who = group.trim() || 'This outreach group'
  return [
    `${who} will write down your details and today's health check results, to care for you and follow up and assign a Health ID for you. Hospitals can see them through your Health ID. Today's checks can include tests such as HIV, hepatitis, syphilis, pregnancy and genotype, and their results are written down too.`,
  ]
}

/**
 * The registration notice's earlier version (outreach-notice-2026-12-17), kept for the record: registrations agreed from
 * 17 to 30 December 2026 were given these words.
 */
export function registrationNotice20261217(group: string): readonly string[] {
  const who = group.trim() || 'This outreach group'
  return [
    `${who} will write down your details and today's health check results, to care for you and follow up and assign a Health ID for you. Only this team and Health ID can see them. Today's checks can include tests such as HIV, hepatitis, syphilis, pregnancy and genotype, and their results are written down too.`,
  ]
}

/**
 * The registration notice's earlier version (outreach-notice-2026-11-14b), kept for the record: registrations agreed
 * from 14 November to 17 December 2026 were given these words (the owner's one line, Q76).
 */
export function registrationNotice20261114b(group: string): readonly string[] {
  const who = group.trim() || 'This outreach group'
  return [
    `${who} will write down your details and today's health check results, to care for you and follow up and assign a Health ID for you. Only this team and Health ID can see them.`,
  ]
}

/**
 * The registration notice's earlier version (outreach-notice-2026-11-14), kept for the record: registrations agreed
 * before the one-line notice (Q76) were given these words. Owner approved in chat on 2026-11-13: Q68; line 2 adds the
 * area (Q71).
 */
export function registrationNotice20261114(group: string): readonly string[] {
  const who = group.trim() || 'This outreach group'
  return [
    `${who} is registering people at this event on Health ID Outreach.`,
    'We will write down your name, age and sex, the area where you live, your phone number or email if you want to give them, and the results of today\'s health checks, so the team can care for you and follow up.',
    `Only this outreach team and Health ID can see your details. ${who} and Health ID are both responsible for looking after them.`,
    'If you agree, we will also make a Health ID for you from these details. You can start using it later with your email, or with the code on your slip, and add the rest of your details then.',
    `If you don't get a Health ID, your details are deleted ${RETENTION_WORDS}.`,
    'You can say no to being registered. You can also say yes to being registered but no to a Health ID.',
    'To have your details deleted sooner, or to complain, contact Health ID support.',
  ]
}

/**
 * The registration notice's earlier version (outreach-notice-2026-11-01), kept for the record: registrations agreed
 * before 14 November 2026 were given these words. Outreach still accepts the version.
 */
export function registrationNotice20261101(group: string): readonly string[] {
  const who = group.trim() || 'This outreach group'
  return [
    `${who} is registering people at this event on Health ID Outreach.`,
    'We will write down your name, age and sex, and your phone number if you want to give it, so the team can follow up with you.',
    `Only this outreach team and Health ID can see your details. ${who} and Health ID are both responsible for looking after them.`,
    'This does not give you a Health ID. You can link your own Health ID to this record later, from your own Health ID account.',
    `If your details are never linked to a Health ID, they are deleted ${RETENTION_WORDS}.`,
    'You can say no. If you say no, we will not write down your details.',
    'To have your details deleted sooner, or to complain, contact Health ID support.',
  ]
}

/** The languages the notice can be given in. Any but English means the notice was read aloud in that language. */
export const CONSENT_LANGUAGES: ReadonlyArray<{ readonly value: OutreachConsentLanguage; readonly label: string }> = [
  { value: 'en', label: 'English' },
  { value: 'yo', label: 'Yoruba (read aloud in Yoruba)' },
  { value: 'ha', label: 'Hausa (read aloud in Hausa)' },
  { value: 'ig', label: 'Igbo (read aloud in Igbo)' },
  { value: 'pcm', label: 'Nigerian Pidgin (read aloud in Pidgin)' },
]

/** How the person agreed, in the words the form offers. */
export const CONSENT_METHODS: ReadonlyArray<{ readonly value: OutreachConsentMethod; readonly label: string; readonly hint: string }> = [
  { value: 'verbal_read_aloud', label: 'I read it to them and they said yes', hint: 'Read the notice above to them.' },
  { value: 'self_ticked', label: 'They read it themselves and agreed', hint: 'Let them read the notice on this screen.' },
  { value: 'guardian', label: 'Their parent or guardian agreed for them', hint: 'Needed for anyone under 18.' },
]

/**
 * The notice read to a person before any sensitive test at outreach (HIV, hepatitis A, B and C, syphilis, a pregnancy
 * test, genotype; outreach-api 0171), recorded with each result as `consentNoticeVersion`. A draft: the clinical lead
 * and the DPO approve its words (every test is on for every facility: the owner's decision of 17 Dec 2026, DPO signed;
 * the DPO approved recording these results with these safeguards: a separate agreement for each test, seen only by the
 * team that recorded them and clinicians, never exported, printed, put in a note, sent to the AI chat or to error
 * reports). A change of words takes a new version: 2026-12-17b says "parent or legal guardian" (the clinical lead's
 * sign-off, 17 Dec 2026), where 2026-12-17 said "parent or guardian"; 2026-12-17c (the clinical lead's final check of
 * health#399) says, in her words, "Only your outreach team and the nurses and clinicians caring for them can see these
 * results." and, where results can be kept on the tester's phone (Health ID Outreach's own site), "With no signal, they
 * are kept on the tester's phone until they are sent, at most 14 days." Outreach takes any version. Since the owner's
 * decision of 17 Dec 2026 the registration's agreement covers these tests; the version is sent with a result when "Who
 * agreed" is answered.
 */
export const SENSITIVE_TEST_NOTICE_VERSION = 'outreach-sensitive-notice-2026-12-17c'
/** Who can see sensitive results, in the clinical lead's words (final check of health#399). */
export const SENSITIVE_WHO_CAN_SEE = 'Only your outreach team and the nurses and clinicians caring for them can see these results.'
/** Where results can be kept on the tester's phone (Health ID Outreach's own site), in the clinical lead's words. */
export const SENSITIVE_KEPT_ON_PHONE = 'With no signal, they are kept on the tester\u2019s phone until they are sent, at most 14 days.'

/**
 * The age below which a parent or legal guardian agrees to a sensitive test for the person: 18, the age of consent in
 * the national HTS guideline (the clinical lead's review and sign-off, 17 Dec 2026: confirmed). A caregiver who isn't a
 * legal guardian can't agree, and there is no "mature minor" exception: someone under 18 with no parent or legal guardian
 * there is referred to an adolescent-friendly testing service instead.
 */
export const SENSITIVE_TEST_CONSENT_AGE = 18

/** Under this age a pregnancy or STI result follows the facility's safeguarding policy (the clinical lead, 17 Dec 2026). */
export const SAFEGUARDING_AGE = 18
/** What the page says with such a result (the clinical lead, 17 Dec 2026). */
export const SAFEGUARDING_TEXT = `They are under ${SAFEGUARDING_AGE}: follow your facility’s safeguarding policy for this result.`

/** The sensitive tests, as the notice names them. */
export const SENSITIVE_TEST_NAMES: Readonly<Record<'hiv' | 'hbsag' | 'anti_hcv' | 'anti_hav_igm' | 'syphilis' | 'pregnancy' | 'genotype', string>> = {
  hiv: 'HIV', hbsag: 'hepatitis B', anti_hcv: 'hepatitis C', anti_hav_igm: 'hepatitis A', syphilis: 'syphilis', pregnancy: 'pregnancy',
  genotype: 'your genotype (sickle cell)',
}

/**
 * The notice's paragraphs, naming the tests offered today (in the order given). `keptOnPhone`: results saved with no
 * signal are kept on the tester's phone (Health ID Outreach's own site; never the hospital EHR's, where they aren't).
 */
export function sensitiveTestNotice(tests: readonly (keyof typeof SENSITIVE_TEST_NAMES)[], keptOnPhone = false): readonly string[] {
  const names = tests.map(test => SENSITIVE_TEST_NAMES[test])
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? ''
  return [
    `We can test you today for ${list}. Each test is your choice: we ask you about each one. You can say no to any of them, and saying no does not change any other care you get today.`,
    'A rapid test is not a diagnosis. If a result needs another test or care, we tell you in person, and we tell you where to go.',
    `If you are under ${SENSITIVE_TEST_CONSENT_AGE}, your parent or legal guardian agrees for you.`,
    ['Your results are kept on Health ID Outreach, apart from your other health checks.', SENSITIVE_WHO_CAN_SEE, ...(keptOnPhone ? [SENSITIVE_KEPT_ON_PHONE] : []),
      'They are not printed on your slip, sent to you by text or email, or put in any list the team exports.'].join(' '),
  ]
}

/** Who agreed to a sensitive test. */
export const SENSITIVE_CONSENT_METHODS: ReadonlyArray<{ readonly value: 'self' | 'guardian'; readonly label: string }> = [
  { value: 'self', label: 'They agreed themselves' },
  { value: 'guardian', label: 'Their parent or legal guardian agreed' },
]

/** Said before a campaign is closed, by its admin or by Health ID support (the clinical lead's words, 30 December 2026). */
export const BEFORE_CLOSING_CAMPAIGN = 'Ask everyone first to open Outreach with signal and wait until nothing is waiting to be sent. After closing, nobody can be registered in this campaign, and volunteers can’t change results that are saved. Counselling and referral can still be recorded.'
