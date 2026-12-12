/**
 * The Partner Hub's reports as CSV, built in the browser from the server's rows (contract 9.1): a UTF-8 byte order
 * mark, CRLF line ends, RFC 4180 quoting, and every cell that starts with = + - @, a tab or a carriage return written
 * after a single quote, so a spreadsheet never runs it as a formula. Ids stay out: the file says what a person reads.
 */

export type ReportCell = string | number | boolean | null | undefined
export type ReportRow = Readonly<Record<string, ReportCell>>

const BOM = '\uFEFF'

/** A column a person reads: not an internal id. */
export function shownColumns(rows: readonly ReportRow[]): string[] {
  const keys: string[] = []
  for (const row of rows) for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key)
  return keys.filter(key => !/Id$/.test(key) && key !== 'id')
}

/** "earnedKobo" → "Earned (₦)"; "memberName" → "Member name"; "joinedOn" → "Joined on". */
export function columnHeading(key: string): string {
  const money = key.endsWith('Kobo')
  const words = (money ? key.slice(0, -'Kobo'.length) : key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
  const text = words ? words[0]!.toUpperCase() + words.slice(1) : key
  return money ? `${text} (₦)` : text
}

/** A cell as the file writes it: kobo as naira with two decimals, yes or no, and nothing for a missing value. */
export function csvValue(key: string, value: ReportCell): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number' && key.endsWith('Kobo')) return (value / 100).toFixed(2)
  return String(value)
}

export function safeCsvCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

function quoted(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

export function reportCsv(rows: readonly ReportRow[]): string {
  const columns = shownColumns(rows)
  const lines = [columns.map(columnHeading), ...rows.map(row => columns.map(key => csvValue(key, row[key])))]
  return BOM + lines.map(line => line.map(cell => quoted(safeCsvCell(cell))).join(',')).join('\r\n') + '\r\n'
}
