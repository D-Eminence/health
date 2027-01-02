import { staffSessionGeneration } from '../../../staff/session'
import { typedText } from '../../../typedNumber'
import { normalizePhone } from '../pharmacy/walkIn'

/** The page that finds a request again, however old. */
export const REQUESTS_HREF = '/provider/laboratory/requests'
export const requestHref = (requestId: string) => `${REQUESTS_HREF}/${encodeURIComponent(requestId)}`
/** Where its details are corrected. */
export const detailsHref = (requestId: string) => `${requestHref(requestId)}/details`

/** Where it is settled whose sample it is. */
export const whoseSampleHref = (requestId: string) => `${requestHref(requestId)}/whose-sample`

/** Where a request that was made for the wrong person is ended. */
export const wrongPersonHref = (requestId: string) => `${requestHref(requestId)}/wrong-person`

/** One test's own page. */
export const workHref = (workItemId: string) => `/provider/laboratory/work/${encodeURIComponent(workItemId)}`

/** Said where nothing could be found by what was typed. */
export const SEARCH_BY = 'Type a request number, a phone number, or at least 3 letters of a name.'
export const SEARCH_MAX = 120

/** What is asked of the server for what was typed: a request's number, a phone number with its country code, or a name. Null where it is none of them. */
export function searchedFor(typed: string): string | null {
  const text = typedText(typed).replace(/\s+/g, ' ')
  const number = /^(L ?-? ?)?(\d{1,9})$/i.exec(text)
  if (number) return number[1] ? `L-${number[2]}` : number[2]!
  const phone = normalizePhone(text)
  // Ten digits or more, or a country code and eight: the server's own rule, so that a short number isn't asked for in vain.
  const enough = text.trim().startsWith('+') ? /^\+\d{8,15}$/ : /^\+\d{10,15}$/
  if (/^[+\d][\d ().-]*$/.test(text) && enough.test(phone)) return phone
  return (text.match(/\p{L}/gu) ?? []).length >= 3 ? text : null
}

/** What was typed in the search of a list, as it is looked for among the requests: a sample's number is none of theirs. */
export const asRequest = (typed: string) => /^LAB-/i.test(typed.trim()) ? '' : typed

/**
 * What a request was last searched by at a laboratory, or was typed in the search of another of its pages on the way to this one. It can
 * be a name or a phone number, so it is never in an address, which a browser keeps, nor in its storage: in this module's memory only,
 * for the staff session that typed it.
 */
let last = { session: -1, facilityId: '', text: '' }
export const keepSearch = (facilityId: string, text: string) => { last = { session: staffSessionGeneration(), facilityId, text } }
export const keptSearch = (facilityId: string) => last.session === staffSessionGeneration() && last.facilityId === facilityId ? last.text : ''
