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
  /**
   * Called with the first `headBytes` bytes or more, before the rest has arrived, and again with more of them each time
   * it answers false (it needs more), until it answers anything else. Its refusal stops the read. The bytes are its own
   * only until it answers.
   */
  readonly headBytes: number
  readonly onHead: (head: Uint8Array) => unknown
  /** See SignedStorageUrlOptions: true only in a local environment. */
  readonly allowLocalHttp?: boolean
  readonly signal?: AbortSignal
  readonly fetchImpl?: typeof fetch
}

/** What a stored object that can't be read says: nothing about links, storage or signing. */
const READ_FAILED = 'We couldn’t open this document. Please try again.'
/** The most memory set aside on a stored object's own word for its length (Content-Length); the rest is as it arrives. */
const LENGTH_TRUSTED = 64 * 1024 * 1024

/**
 * The bytes of a stored object at its signed link, read into memory: no Health ID cookies, nothing kept by the browser,
 * no referrer, no redirect followed. The storage must allow the page's origin to read it (the bucket's CORS); where it
 * doesn't, the browser gives no bytes and this refuses, as for any other failure.
 */
export async function readSignedObject(options: SignedObjectOptions): Promise<Uint8Array<ArrayBuffer>> {
  const url = assertSignedStorageUrl(options.url, { allowLocalHttp: options.allowLocalHttp, message: READ_FAILED })
  const refused = (code: string, status = 0, cause?: unknown) => new HidApiError(status, READ_FAILED, { code, retryable: false, cause })
  // One run of memory for the whole object, not its parts and then a copy of them all: a photo can be tens of megabytes.
  let bytes = new Uint8Array(0)
  let size = 0
  let headGiven = false
  try {
    const response = await (options.fetchImpl ?? globalThis.fetch)(url.toString(), {
      method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: options.signal,
    })
    if (!response.ok || !response.body) throw refused('STORAGE_READ_FAILED', response.status)
    const length = Number(response.headers.get('content-length'))
    if (length > 0 && length <= LENGTH_TRUSTED) bytes = new Uint8Array(length)
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (size + value.length > bytes.length) {
        const larger = new Uint8Array(Math.max(size + value.length, bytes.length * 2))
        larger.set(bytes.subarray(0, size))
        bytes = larger
      }
      bytes.set(value, size)
      size += value.length
      if (!headGiven && size >= options.headBytes) {
        try { headGiven = options.onHead(bytes.subarray(0, size)) !== false } catch (error) { void reader.cancel().catch(() => {}); throw error }
      }
    }
  } catch (cause) {
    if (cause instanceof HidApiError) throw cause
    throw refused(options.signal?.aborted ? 'REQUEST_CANCELLED' : 'NETWORK_ERROR', 0, cause)
  }
  if (!headGiven) throw refused('STORAGE_READ_FAILED')
  return bytes.subarray(0, size)
}
