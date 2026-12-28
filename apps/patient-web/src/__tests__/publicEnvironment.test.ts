import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** The portal reads its public variables by name, so only these are inlined into a build. */
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); document.head.replaceChildren() })

const read = async () => { vi.resetModules(); return (await import('../publicEnvironment')).PUBLIC_ENVIRONMENT }

describe('the portal public environment', () => {
  it('reads the patient chat switch, off unless it is exactly "true"', async () => {
    vi.stubEnv('VITE_HID_PATIENT_CHAT_ENABLED', 'true')
    expect((await import('../publicEnvironment')).PUBLIC_ENVIRONMENT.VITE_HID_PATIENT_CHAT_ENABLED).toBe('true')
    vi.resetModules()
    vi.stubEnv('VITE_HID_PATIENT_CHAT_ENABLED', '')
    expect((await import('../publicEnvironment')).PUBLIC_ENVIRONMENT.VITE_HID_PATIENT_CHAT_ENABLED).toBe('')
  })
  it('reads the build from its page, never from the code, so the code of two builds can be the same', async () => {
    document.head.innerHTML = '<meta charset="utf-8"><!-- Anything else --><!-- build abc123def456 --><title>Health ID</title>'
    vi.stubEnv('VITE_HID_BUILD', '0123456789ab')
    expect((await read()).VITE_HID_BUILD).toBe('abc123def456')
  })
  it.each([
    ['a page that names none', '<title>Health ID</title>'],
    ['a build made without one', '<!-- build %VITE_HID_BUILD% -->'],
    ['anything that is not a commit', '<!-- build abc123def456 <b> --><!-- build patient one -->'],
  ])('reads no build from %s', async (_what, head) => {
    document.head.innerHTML = head
    expect((await read()).VITE_HID_BUILD).toBeUndefined()
  })
  it('has the build in the page, where a release puts it', () => {
    expect(readFileSync(resolve(import.meta.dirname, '../../index.html'), 'utf8')).toContain('<!-- build %VITE_HID_BUILD% -->')
  })
  it('reads the error-reporting DSN by name', async () => {
    vi.stubEnv('VITE_HID_SENTRY_DSN', 'https://0123456789abcdef0123456789abcdef@o1.ingest.us.sentry.io/42')
    const environment = (await import('../publicEnvironment')).PUBLIC_ENVIRONMENT
    expect(environment.VITE_HID_SENTRY_DSN).toBe('https://0123456789abcdef0123456789abcdef@o1.ingest.us.sentry.io/42')
  })
  it('reads the approved support configuration by name without unrelated or staff variables', async () => {
    vi.stubEnv('VITE_HID_SUPPORT_CHAT_ENABLED', 'true')
    vi.stubEnv('VITE_HID_SUPPORT_CONTACT', 'mailto:support@healthidentitydirectory.com')
    vi.stubEnv('VITE_HID_UNRELATED_VALUE', 'unrelated')
    const environment = (await import('../publicEnvironment')).PUBLIC_ENVIRONMENT
    const names = Object.keys(environment)
    expect(environment.VITE_HID_SUPPORT_CHAT_ENABLED).toBe('true')
    expect(environment.VITE_HID_SUPPORT_CONTACT).toBe('mailto:support@healthidentitydirectory.com')
    expect(names).toContain('VITE_HID_PATIENT_CHAT_ENABLED')
    expect(names).not.toContain('VITE_HID_UNRELATED_VALUE')
    expect(names).not.toContain('VITE_HID_STAFF_PATIENT_CHAT_ENABLED')
  })
})
