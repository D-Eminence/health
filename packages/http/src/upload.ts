import { HidApiError } from './errors'
import { PLAIN } from './plain'

/** What every failed upload says: nothing about links, storage or signing. */
const UPLOAD_FAILED = 'We couldn’t upload this document. Please try again.'

/** Short-lived object-storage URL returned by EHR's upload-intent command. */
export interface PresignedUpload {
  readonly method: 'PUT'
  readonly url: string
  readonly expiresInSeconds: number
  readonly requiredHeaders: Readonly<Record<string, string>>
}

export interface SignedStorageUrlOptions {
  /**
   * Accept plain http to this machine (localhost, 127.0.0.1, [::1]). Only a
   * local environment, whose object storage runs without TLS, passes true.
   */
  readonly allowLocalHttp?: boolean
  /** The refusal's code and user-facing message. */
  readonly code?: string
  readonly message?: string
}

const THIS_MACHINE = ['localhost', '127.0.0.1', '[::1]']

/**
 * A signed object-storage link the backend handed over, parsed, or a refusal:
 * https only, with no user name or password, and plain http only to this
 * machine when the caller allows it. Anything else (javascript:, data:, blob:,
 * http to another host, a value that is not a URL) is never fetched or opened.
 */
export function assertSignedStorageUrl(value: string, options: SignedStorageUrlOptions = {}): URL {
  let url: URL | null
  try { url = new URL(value) } catch { url = null }
  const local = options.allowLocalHttp === true && url?.protocol === 'http:' && THIS_MACHINE.includes(url.hostname)
  if (!url || (url.protocol !== 'https:' && !local) || url.username || url.password) {
    throw new HidApiError(400, options.message ?? 'We couldn’t open this document. Please try again.', {
      code: options.code ?? 'INVALID_STORAGE_URL', retryable: false,
    })
  }
  return url
}

export interface PresignedUploadOptions {
  readonly url: string
  readonly body: Blob | ArrayBuffer
  readonly requiredHeaders: Readonly<Record<string, string>>
  /** See SignedStorageUrlOptions: true only in a local environment. */
  readonly allowLocalHttp?: boolean
  readonly signal?: AbortSignal
  readonly fetchImpl?: typeof fetch
}

/**
 * The required headers, less any the signer already put in the link's query: the AWS SDK's presigner moves
 * x-amz-checksum-* and x-amz-meta-* there and signs them as query parameters. S3 refuses an x-amz-* header that the
 * signature does not cover, so sending one of those again as a header would fail the upload.
 */
function uploadHeaders(url: URL, requiredHeaders: Readonly<Record<string, string>>): Headers {
  const inQuery = new Set([...url.searchParams.keys()].map(name => name.toLowerCase()))
  const headers = new Headers()
  for (const [name, value] of Object.entries(requiredHeaders)) {
    if (!inQuery.has(name.toLowerCase())) headers.set(name, value)
  }
  return headers
}

/** Sends bytes directly to the exact signed storage URL, without HID cookies. */
export async function uploadPresignedObject(options: PresignedUploadOptions): Promise<void> {
  const url = assertSignedStorageUrl(options.url, {
    allowLocalHttp: options.allowLocalHttp, code: 'INVALID_UPLOAD_URL', message: UPLOAD_FAILED,
  })

  let response: Response
  try {
    response = await (options.fetchImpl ?? globalThis.fetch)(url.toString(), {
      method: 'PUT',
      body: options.body,
      headers: uploadHeaders(url, options.requiredHeaders),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: options.signal,
    })
  } catch (cause) {
    if (options.signal?.aborted) throw new HidApiError(0, PLAIN.stopped, {
      code: 'REQUEST_CANCELLED', retryable: false, cause,
    })
    throw new HidApiError(0, UPLOAD_FAILED, {
      code: 'NETWORK_ERROR', retryable: false, cause,
    })
  }

  if (!response.ok) throw new HidApiError(response.status, UPLOAD_FAILED, {
      code: 'UPLOAD_FAILED', retryable: false,
    })
}

export interface SignedObjectOptions {
  readonly url: string
  /** Called once, with the first `headBytes` bytes or more, before the rest has arrived. Its refusal stops the read. */
  readonly headBytes: number
  readonly onHead: (head: Uint8Array) => void
  /** See SignedStorageUrlOptions: true only in a local environment. */
  readonly allowLocalHttp?: boolean
  readonly signal?: AbortSignal
  readonly fetchImpl?: typeof fetch
}

/** What a stored object that can't be read says: nothing about links, storage or signing. */
const READ_FAILED = 'We couldn’t open this document. Please try again.'

/**
 * The bytes of a stored object at its signed link, read into memory: no Health ID cookies, nothing kept by the browser,
 * no referrer, no redirect followed. The storage must allow the page's origin to read it (the bucket's CORS); where it
 * doesn't, the browser gives no bytes and this refuses, as for any other failure.
 */
export async function readSignedObject(options: SignedObjectOptions): Promise<Uint8Array<ArrayBuffer>> {
  const url = assertSignedStorageUrl(options.url, { allowLocalHttp: options.allowLocalHttp, message: READ_FAILED })
  const refused = (code: string, status = 0, cause?: unknown) => new HidApiError(status, READ_FAILED, { code, retryable: false, cause })
  const parts: Uint8Array[] = []
  let size = 0
  let headGiven = false
  const joined = () => {
    const bytes = new Uint8Array(size)
    let at = 0
    for (const part of parts) { bytes.set(part, at); at += part.length }
    return bytes
  }
  try {
    const response = await (options.fetchImpl ?? globalThis.fetch)(url.toString(), {
      method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: options.signal,
    })
    if (!response.ok || !response.body) throw refused('STORAGE_READ_FAILED', response.status)
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
      size += value.length
      if (!headGiven && size >= options.headBytes) {
        headGiven = true
        try { options.onHead(joined()) } catch (error) { void reader.cancel().catch(() => {}); throw error }
      }
    }
  } catch (cause) {
    if (cause instanceof HidApiError) throw cause
    throw refused(options.signal?.aborted ? 'REQUEST_CANCELLED' : 'NETWORK_ERROR', 0, cause)
  }
  if (!headGiven) throw refused('STORAGE_READ_FAILED')
  return joined()
}
