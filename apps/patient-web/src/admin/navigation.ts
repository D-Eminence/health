import { usesNovuBackend } from '../backendContract'
import { wrongPatientServed } from '../wrongPatientServed'
import type { AdminActor } from './api'

/**
 * The single map of the platform admin surface. The sidebar, the mobile
 * navigation and the route guards all read it, so an area cannot be linked
 * without the same permission check that guards its route. Visibility is a
 * display hint: the backend authorizes every request.
 */
export interface NavigationItem {
  readonly path: string
  readonly title: string
  readonly description: string
  readonly visible: (actor: AdminActor) => boolean
  /**
   * Whether the configured backend serves this area at all (default: yes). An
   * area it does not serve is neither linked nor routed, whatever the actor holds.
   */
  readonly served?: () => boolean
  /**
   * Whether the sidebar lists it now (default: yes). Its route stays open, and says itself what the backend lacks: for
   * an area the configured backend may or may not serve yet, known only from the backend's answers.
   */
  readonly listed?: () => boolean
}

export interface NavigationSection {
  readonly title: string
  readonly items: readonly NavigationItem[]
}

const can = (permission: string) => (actor: AdminActor) => actor.platformPermissions.includes(permission)
/** Novu has no two-person approvals, no administrator authenticator or session list, and no clinician applications. */
const onMainBackend = () => !usesNovuBackend()
/**
 * Areas only Novu serves: emergency-contact administration (hid-system #109), support's review of facilities
 * that signed themselves up (P4), orders between facilities (P4c) and their wrong-patient reports (item 3).
 */
const onNovuBackend = () => usesNovuBackend()

/**
 * The Partner Hub's administration (hid-system EARN-1, docs/PARTNER_HUB_CONTRACT.md 4.2 and 10) is listed for the
 * holders of its codes only: platform_super_admin, partner_admin and partner_finance_admin. support_admin holds none
 * (Q-D10). Only Novu's Identity serves it.
 */
export const PARTNER_ADMIN_PERMISSIONS = ['platform.partner.read', 'platform.partner.manage', 'platform.partner.ledger'] as const
const partnerAdmin = (actor: AdminActor) => PARTNER_ADMIN_PERMISSIONS.some(code => actor.platformPermissions.includes(code))
const partnerArea = (path: string, title: string, description: string): NavigationItem =>
  ({ path: `/admin/partners/${path}`, title, description, served: onNovuBackend, visible: partnerAdmin })

/** Approvals are listed for these permissions (hid-system PlatformSecurityService.listApprovals). */
export const APPROVAL_PERMISSIONS = ['platform.role.manage', 'platform.mfa.reset', 'platform.audit.read'] as const

export const NAVIGATION: readonly NavigationSection[] = [
  { title: 'Platform', items: [
    { path: '/admin/overview', title: 'Overview', visible: can('platform.admin.access'),
      description: 'Platform totals and the work waiting for administrators.' },
  ] },
  { title: 'Organizations', items: [
    { path: '/admin/applications', title: 'Applications', visible: can('platform.identity-review.read'),
      description: 'Organization applications, CAC verification and approval.' },
    // P4: listed for the Applications page's permission; marking one reviewed needs platform.facility.manage.
    { path: '/admin/self-service-facilities', title: 'New facility sign-ups', served: onNovuBackend,
      visible: can('platform.identity-review.read'),
      description: 'Facilities that signed themselves up, for support to check within one working day.' },
    // Open sign-up on outreach. (owner decisions of 11 November 2026; Q38: no check before a group's campaigns go live).
    // Reading the list needs platform.facility.read; pausing a group, and rescuing a campaign, platform.facility.manage and
    // platform.facility.unlock. An Identity without it answers 404, which the page says.
    { path: '/admin/outreach-organisers', title: 'Outreach organisers', served: onNovuBackend,
      visible: can('platform.facility.read'),
      description: 'Volunteer and community groups that signed up to run outreach, for support to pause if something is wrong.' },
    { path: '/admin/facilities', title: 'Facilities', visible: can('platform.facility.read'),
      description: 'Facility status, organization and membership counts.' },
    // P4c: finding an order between facilities needs the lookup's permission; closing one platform.facility.manage.
    { path: '/admin/order-routes', title: 'Orders between facilities', served: onNovuBackend,
      visible: can('platform.principal.read'),
      description: 'Find a lab request or prescription sent to another facility by its reference or Health ID, and close it.' },
    // Item 3: reading the reports needs platform.facility.read; marking one reviewed platform.facility.manage. An Identity
    // before the wrong-patient report (0088) answers 404, which the page says; once a read or a lookup has shown that, the
    // sidebar stops listing it (D15: the website stays dormant until that backend).
    { path: '/admin/wrong-patient-reports', title: 'Wrong-patient reports', served: onNovuBackend,
      listed: () => wrongPatientServed() !== false,
      visible: can('platform.facility.read'),
      description: 'Orders a laboratory or pharmacy accepted for someone who was not the patient: review each one.' },
  ] },
  { title: 'People and access', items: [
    { path: '/admin/principals', title: 'Users & roles', visible: can('platform.principal.read'),
      description: 'Account lookup, status, platform roles, sessions and support lookups.' },
    // hid-system #109: support_admin, and every role with platform.principal.manage, holds the permission.
    { path: '/admin/emergency-contacts', title: 'Emergency contact alerts', served: onNovuBackend,
      visible: can('platform.emergency-contact.manage'),
      description: 'Stop emergency-access alerts to someone who asked Health ID support to stop them.' },
    { path: '/admin/approvals', title: 'Approvals', served: onMainBackend,
      visible: actor => APPROVAL_PERMISSIONS.some(code => actor.platformPermissions.includes(code)),
      description: 'Two-person Super Admin grants and authenticator resets.' },
    { path: '/admin/reviews', title: 'Identity review', visible: can('platform.identity-review.read'),
      description: 'Registration cases that need identity oversight.' },
    // hid-system ADR-066: every route of the queue needs platform.workforce.manage.
    { path: '/admin/clinicians', title: 'Clinician applications', served: onMainBackend, visible: can('platform.workforce.manage'),
      description: 'Doctors and nurses who applied by themselves: one Super Admin verifies, then a second Super Admin approves.' },
  ] },
  { title: 'Security', items: [
    { path: '/admin/audit', title: 'Audit', visible: can('platform.audit.read'),
      description: 'Platform and facility audit events.' },
    { path: '/admin/security', title: 'My security', served: onMainBackend, visible: can('platform.admin.access'),
      description: 'Your authenticator, recovery codes and sessions.' },
  ] },
  { title: 'Operations', items: [
    // Monitoring plan (3 Dec 2026): super admin only, as the overview's activity figures; read from AWS and our database.
    { path: '/admin/system-health', title: 'System health', visible: can('platform.dashboard.read'),
      description: 'Alarms, services, errors, messages, scheduled jobs, backups, releases, the security scan and spending.' },
    { path: '/admin/operations', title: 'Service health', visible: can('platform.operations.read'),
      description: 'Service checks and event delivery.' },
    { path: '/admin/integrations', title: 'Integrations', visible: can('platform.integration.read'),
      description: 'Provider status, routing, configuration and history.' },
    { path: '/admin/controls', title: 'Platform controls', visible: can('platform.control.read'),
      description: 'Maintenance and portal switches.' },
  ] },
  { title: 'Partners', items: [
    partnerArea('overview', 'Partner overview', 'The partner network: who is in it, what they registered and what they earned.'),
    partnerArea('members', 'Partners', 'Master partners and field agents: their team, invitation, agreement and earnings.'),
    partnerArea('facilities', 'Partner facilities', 'Facilities partners registered, and which became Health ID customers.'),
    partnerArea('sales', 'Sales', 'Sales to partners’ facilities, and the commissions each one earned.'),
    partnerArea('commissions', 'Commissions', 'What each partner earned, adjustments, and what is still to pay.'),
    partnerArea('payments', 'Payments to partners', 'Payments Health ID made to partners, and their reversal.'),
    partnerArea('catalogue', 'Services and rates', 'What partners can sell, the kinds of facility and each partner’s rates.'),
    partnerArea('agreements', 'Partner agreement', 'The agreement partners accept: its versions and who accepted them.'),
    partnerArea('reports', 'Partner reports', 'The hub’s reports over every partner, as a table or a spreadsheet file.'),
    partnerArea('activity', 'Partner activity', 'What partners and Health ID staff did in the Partner Hub.'),
    partnerArea('settings', 'Partner Hub settings', 'The hub’s name, support email and agreement.'),
  ] },
  { title: 'Commercial', items: [
    // GROWTH_DASHBOARD_SPEC.md: the growth and marketing role's page; each part says itself when the backend does not serve it yet.
    { path: '/admin/growth', title: 'Growth', visible: can('platform.growth.read'),
      description: 'Platform figures, the sales funnel and where people come from.' },
    { path: '/admin/pricing', title: 'Pricing', visible: can('platform.pricing.read'),
      description: 'The catalog the public website may display.' },
    { path: '/admin/demos', title: 'Demo requests', visible: can('platform.demo.read'),
      description: 'Requests submitted through the public website.' },
  ] },
]

export const NAVIGATION_ITEMS: readonly NavigationItem[] = NAVIGATION.flatMap(section => section.items)

/** The navigation item that owns a path, including its sub-pages (for example a facility). */
export function navigationItemFor(pathname: string): NavigationItem | undefined {
  return NAVIGATION_ITEMS.find(item => pathname === item.path || pathname.startsWith(`${item.path}/`))
}

/** Whether the configured backend serves this area. */
export function isServed(item: NavigationItem): boolean { return item.served?.() ?? true }

/** Whether this administrator may open this area on the configured backend. */
export function canOpen(item: NavigationItem, actor: AdminActor): boolean { return isServed(item) && item.visible(actor) }

/** The sections and items this administrator may see, without empty sections. */
export function visibleNavigation(actor: AdminActor): NavigationSection[] {
  return NAVIGATION.map(section => ({ ...section, items: section.items.filter(item => canOpen(item, actor) && (item.listed?.() ?? true)) }))
    .filter(section => section.items.length > 0)
}

/**
 * Capabilities the reference administration console describes but the backend
 * does not provide yet. They are listed, not imitated: no page, data or action
 * exists for them in this console.
 */
export const UNAVAILABLE_CAPABILITIES: ReadonlyArray<{ title: string; detail: string }> = [
  { title: 'Organization directory', detail: 'No admin endpoint lists or opens organizations. Facilities show their organization, and applications create or link one.' },
  { title: 'Support cases', detail: 'Support is account lookup, status and session revocation in Users & roles. There is no case, ticket or note service.' },
  { title: 'Security event metrics', detail: 'No aggregate endpoint exists. Filter Audit by outcome (for example denied) instead.' },
  { title: 'Legal holds and session-event review', detail: 'Not built in the backend yet (Stage 2A finding S7).' },
  { title: 'Billing, subscriptions and invoices', detail: 'No platform billing contract exists.' },
]
