import { vi } from 'vitest'
import { startErrorReporting } from '@hid/observability'

/**
 * Error reporting started with a stub transport, for a test that checks what a page reports: the tags of each report
 * sent, in order, and the whole of what was sent (to check nothing else went with it). Stop it at the end of the test.
 */
/**
 * Takes out what is random or a time (UUIDs, 32-hex event ids, ISO and epoch times), so a check that a reading's digits
 * ("187") were not sent is not tripped by an event id that happens to hold them ("…ccb187d…").
 */
export function withoutRandom(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b[0-9a-f]{32}\b/gi, '<id>')
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<time>')
    .replace(/\b\d{10,}(\.\d+)?\b/g, '<epoch>')
}

export function listenForReports() {
  const send = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response(null)))
  const reporter = startErrorReporting({ dsn: 'https://0123456789abcdef0123456789abcdef@o1.ingest.de.sentry.io/1', build: 'test',
    environment: 'test', currentPath: () => '/', target: new EventTarget(), fetch: send })
  const bodies = () => send.mock.calls.map(([, init]) => String(init.body))
  return {
    tags: () => bodies().map(body => (JSON.parse(body.split('\n')[2] ?? '{}') as { tags: Record<string, string> }).tags),
    codes: () => bodies().map(body => (JSON.parse(body.split('\n')[2] ?? '{}') as { tags: Record<string, string> }).tags.code),
    sent: () => bodies().join('\n'),
    /** What was sent, without its random ids and times (withoutRandom): for checking a reading's digits were not sent. */
    sentPlain: () => withoutRandom(bodies().join('\n')),
    stop: () => reporter?.stop(),
  }
}
