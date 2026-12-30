import type { ClearedCounts } from './tabMemory'

export const registrations = (count: number) => `${count} registration${count === 1 ? '' : 's'}`
export const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`

/** What was cleared from this device past its 14 days: counts only, never whose. */
export function clearedText({ registrations: many, checks, sensitive }: ClearedCounts): string {
  const what = [many > 0 ? registrations(many) : '', checks > 0 ? `health checks for ${people(checks)}` : '', sensitive > 0 ? `sensitive results for ${people(sensitive)}` : ''].filter(Boolean)
  return `Health ID never took these in the 14 days they can stay on this device: ${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0]}. If you have them on paper, record them again.`
}
