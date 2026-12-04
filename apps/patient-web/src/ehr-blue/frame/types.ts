import type { ReactElement, ReactNode } from 'react'
import type { StaffSession } from '../../staff/api'

/**
 * How much of a page runs on Health ID today:
 * - `live`: fully on today's API;
 * - `partial`: on today's API, but something is missing, worded differently or still a sample (What's left says so);
 * - `sample`: no backend yet. Fictional data, kept in memory only, reset by a reload, under EhrSampleBanner.
 */
export type EhrBluePageStatus = 'live' | 'partial' | 'sample'

/**
 * One page of the blue EHR. Each folder's `pages.ts` exports `pages: EhrBluePage[]`; routes.tsx finds them all
 * (`import.meta.glob('./*\/pages.ts')`). A page whose permission the working facility lacks is hidden, and refused if
 * opened, but only when it is live or partial: sample pages always show.
 */
export interface EhrBluePage {
  /**
   * Under /provider, without a leading slash: '' is Home, 'laboratory' is /provider/laboratory. Ending in '/*', the page
   * also takes every address below it (read the rest with useBluePage().rest). A page from another folder with the same
   * path replaces the frame's stand-in for it, in the same place in the sidebar.
   */
  readonly path: string
  /** The sidebar group, as the design names it: 'Clinical', 'Diagnostics'… '' for Home, which has no heading. */
  readonly group: string
  readonly label: string
  readonly icon?: ReactNode
  /** The facility permission the page needs (Identity's code, such as 'lab.work-item.read'). */
  readonly permission?: string
  /**
   * Other facility permissions, any one of which opens the page as `permission` does (Scan paper records: 'ocr.job.read'
   * or the front desk's 'ocr.job.read-own', hid-system 0136). Only with `permission`.
   */
  readonly orPermissions?: readonly string[]
  readonly status: EhrBluePageStatus
  readonly element: ReactElement
  /**
   * What the page's address shows when `visible` or the permission turns the page down: the page's own words, as
   * today's page gives them ("Health ID support manages who works at …"). Left out, the frame's: "… unavailable", with
   * the plain sentence that the role doesn't include it (LivePages.tsx PageUnavailable), for a missing permission; and
   * where `visible` turns the page down, `whyHidden`, or else "… is part of the Health ID demo only" (DeniedPage), so a
   * page that uses `visible` for any other reason gives its own. It stands in for the page, so it makes no request of
   * its own.
   */
  readonly refusal?: ReactElement
  /**
   * What the page's address shows where `visible` turns the page down, to a session that holds the page's permission:
   * why it is not shown yet, in the page's own words (the billing pages: checking, can't be reached, or not switched on
   * here: commerce/BillingHidden.tsx). A session without the permission is told the page is not open to its role
   * (PageUnavailable) instead, whatever `visible` says. Left out, the demo's words (DeniedPage).
   */
  readonly whyHidden?: ReactElement
  /**
   * Whether the page shows for this session at all, beyond its permission (how the facility signed up, a setting…).
   * Left out, it shows wherever its permission allows. A page it hides is left out of the sidebar, search and Home's
   * shortcuts, and says it is not open here if its address is opened.
   */
  readonly visible?: (session: StaffSession) => boolean
  /**
   * Whether the page has a sidebar entry and a search result for this session; left out, it has both wherever it is
   * allowed. Unlike `visible`, the address still opens: Choose workspace is the account menu's facility switch at every
   * facility, and a design review entry only at the demo facilities.
   */
  readonly listed?: (session: StaffSession) => boolean
  /**
   * Where `listed` reads something besides the session (an answer the page has learned from the backend), a way to hear
   * that it changed: called with a function to call on each change, it returns the function that stops listening (as
   * useSyncExternalStore's subscribe). The sidebar and search then ask `listed` again at once, with no new session.
   * Left out, `listed` is asked again only when the session changes. With it, the frame asks `listed` on each change
   * for every session, also one the page is not shown to, so `listed` must stay quick and change nothing.
   */
  readonly listedChanges?: (onChange: () => void) => () => void
  /**
   * true: a page every staff product's site lists and opens (EHR, Lab, Pharmacy, Outreach, Migrate), as each keeps its
   * facility's own pages (product.ts), wherever the product is decided from, its address or the permissions. Its own
   * permission and `visible` still decide who sees it. A product site lists it only where the site serves its address
   * (productSites.ts servedHere): an address another product's site owns is sent there before the frame loads, so a
   * page under it stays off that site. Left out, the product decides (product.ts productLists).
   */
  readonly everyProduct?: boolean
  /**
   * The path of the page whose tabs this page joins, as the design draws Insurance & Claims (Claims | Policies) and
   * Supply (Stock | Procurement): it has no sidebar entry of its own, the frame draws the tabs above the heading, and the
   * sidebar marks the page it joins as current.
   */
  readonly tabOf?: string
  /** The page's own name among its tabs, when other pages join it ('Claims' for Insurance & Claims). Else its label. */
  readonly tabLabel?: string
  /**
   * A '/*' page whose list and open record are views of one page (Pharmacy's prescriptions/:id): it stays mounted as
   * the address below it changes, so the list's state lives on. The frame keys its error boundary by the page instead.
   */
  readonly keepsState?: boolean
  /**
   * false: a page whose address only forwards to one of the pages that join it (Laboratory, to its Work list): it gathers
   * their tabs but draws no tab of its own.
   */
  readonly ownTab?: boolean
}
