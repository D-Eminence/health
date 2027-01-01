import { typedText } from '../../../typedNumber'
import { normalizePhone } from '../pharmacy/walkIn'

/** The page that finds a request again, however old. */
export const REQUESTS_HREF = '/provider/laboratory/requests'
export const requestHref = (requestId: string) => `${REQUESTS_HREF}/${encodeURIComponent(requestId)}`

/** Said where nothing could be found by what was typed. */
export const SEARCH_BY = 'Type a request number, a phone number, or at least 3 letters of a name.'
export const SEARCH_MAX = 120

/** What is asked of the server for what was typed: a request's number, a phone number with its country code, or a name. Null where it is none of them. */
export function searchedFor(typed: string): string | null {
  const text = typedText(typed).replace(/\s+/g, ' ')
  const number = /^(L ?-? ?)?(\d{1,9})$/i.exec(text)
  if (number) return number[1] ? `L-${number[2]}` : number[2]!
  const phone = normalizePhone(text)
  if (/^[+\d][\d ().-]*$/.test(text) && /^\+\d{10,15}$/.test(phone)) return phone
  return (text.match(/\p{L}/gu) ?? []).length >= 3 ? text : null
}

/**
 * What was typed in the search of another page of the laboratory, on its way to this one. It can be a name or a phone number, so it is
 * never in an address, which a browser keeps, nor in its storage.
 */
let carried = ''
export const carrySearch = (typed: string) => { carried = typed }
export const carriedSearch = () => carried
