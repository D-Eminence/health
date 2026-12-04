import { vi } from 'vitest'
import { startErrorReporting } from '@hid/observability'

/**
 * Error reporting started with a stub transport, for a test that checks what a page reports: the tags of each report
 * sent, in order, and the whole of what was sent (to check nothing else went with it). Stop it at the end of the test.
 */
export function listenForReports() {
  const send = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response(null)))
  const reporter = startErrorReporting({ dsn: 'https://0123456789abcdef0123456789abcdef@o1.ingest.de.sentry.io/1', build: 'test',
    environment: 'test', currentPath: () => '/', target: new EventTarget(), fetch: send })
  const bodies = () => send.mock.calls.map(([, init]) => String(init.body))
  return {
    tags: () => bodies().map(body => (JSON.parse(body.split('\n')[2] ?? '{}') as { tags: Record<string, string> }).tags),
    codes: () => bodies().map(body => (JSON.parse(body.split('\n')[2] ?? '{}') as { tags: Record<string, string> }).tags.code),
    sent: () => bodies().join('\n'),
    stop: () => reporter?.stop(),
  }
}
