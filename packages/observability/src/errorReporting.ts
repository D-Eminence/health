/**
 * Error reports for the Health ID websites, sent to Sentry without the Sentry SDK.
 *
 * The owner's rules (approved 2026-11-03): reporting starts only when a DSN is configured; there is no session
 * replay; nothing is sent but the error's type, its stack and the route name, and each report is tagged with the
 * build. So no input value, no URL with an id in it, no user id and no IP address.
 *
 * This is an allow-list, not a redactor. Each event is built from nothing, out of four things: the error's type (its
 * name, if it looks like a name), its stack frames (a script's own URL without query or hash, a function name that
 * looks like one, and line and column numbers), the route name (each path segment that is not a plain lowercase word
 * becomes `:id`) and the build. The error's message is never read into an event, and nothing about the browser, the
 * page or the person is added. Sentry's own SDK would collect breadcrumbs, the page URL, request headers and more by
 * default; a small reporter that cannot send them is easier to trust than a configuration that turns them off.
 *
 * Without a DSN (or with one that is not exactly a public DSN) nothing happens: no listener, no request.
 *
 * Besides errors that are thrown, a page reports the few failures it caught and handled that only the browser can see
 * (an allergy check that could not run for want of an answer, a device's offline queue that could not be opened) with
 * `reportHandled(code, ...)`: a synthetic error whose type is a fixed code (`ALLERGY_CHECK_FAILED`), never free text. A
 * server failure is never reported from the browser: the backend and AWS count those (monitoring plan, 3 Dec 2026). The
 * only tags an event can carry are on an allow-list, each checked against its own shape: the build, the page's route
 * name, the site (one of eight fixed names), the code, an HTTP status number, and, for a script or stylesheet that failed
 * to load, the kind of element and its origin.
 */

const DSN_PATTERN =
  /^https:\/\/([0-9a-f]{32})@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})((?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*)\/([0-9]{1,20})$/

/** A path segment kept in a route name: a lowercase word or words joined by hyphens. Anything else is an id. */
const ROUTE_WORD = /^[a-z][a-z-]{0,39}$/
const MAX_ROUTE_LENGTH = 200

const MAX_FRAMES = 40
const MAX_STACK_LENGTH = 50_000
const CHROME_FRAME = /^\s*at\s+(.*)$/
const LOCATION = /^(.*):(\d+):(\d+)$/
const NATIVE_CODE = '[native code]'
/**
 * A function name: one word without spaces (dots, brackets and <> allowed), with a space only where an engine puts one:
 * after Chrome's `new ` or `async `, before Chrome's ` [as alias]`, or in Safari's `global code` and kin. So free text
 * such as a person's name on a message line is never sent as a function.
 */
const FUNCTION_NAME = /^(?:(?:(?:new|async) )?[\w$.<>[\]]+(?: \[as [\w$.<>]+\])?|(?:global|module|eval) code)$/
const MAX_FUNCTION_NAME_LENGTH = 80
/** What Chrome writes in place of url:line:col when a frame has no script: built-in code or Promise.all's index. */
const CHROME_PLACE = /^(?:native|<anonymous>|index \d+)$/
const SCRIPT_PATH = /\.[mc]?js$/
const ANONYMOUS = '<anonymous>'
/** What Chrome writes before the message on a stack's first line: nothing, or the error's name and ": ". */
const MESSAGE_PREFIX = /^(?:[^\n]{1,100}: )?$/

const TYPE_NAME = /^[A-Za-z_$][\w$.]{0,59}$/
const BUILD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const ENVIRONMENT_NAME = /^[a-z][a-z0-9-]{0,31}$/
const MECHANISM_NAME = /^[a-z][a-z0-9_.-]{0,31}$/

/** Thrown errors (and failed loads) sent per page load at most. */
const DEFAULT_MAX_REPORTS = 10
/**
 * Handled failures (reportHandled: a probe's code, a failed allergy check) sent per page load at most, counted apart
 * from the errors that are thrown, so they never use up the budget a real crash in the same tab needs.
 */
const DEFAULT_MAX_HANDLED_REPORTS = 5

/** The sites a report can name. */
export const REPORTING_SITES = ['app', 'ehr', 'lab', 'pharmacy', 'migrate', 'outreach', 'admin', 'public'] as const
export type ReportingSite = (typeof REPORTING_SITES)[number]

/** A fixed failure code: capitals, digits and underscores, never free text. */
const FAILURE_CODE = /^[A-Z0-9_]{2,64}$/
/** The elements whose failed load is reported, by their tag name: a script or a stylesheet breaks the page. */
const RESOURCE_ELEMENTS: ReadonlySet<string> = new Set(['script', 'link'])
/** What a resource's origin is reported as when its URL has none of its own. */
const LOCAL_SCHEMES: ReadonlySet<string> = new Set(['data', 'blob'])
const ORIGIN = /^https?:\/\/[a-z0-9.-]{1,253}(?::[0-9]{1,5})?$/

export interface SentryDsn {
  readonly publicKey: string
  readonly host: string
  readonly projectId: string
  /**
   * Where events are posted. The key travels in the query, so the request needs no custom header and stays a CORS
   * simple request: no preflight, nothing for the ingest host to allow but the origin.
   */
  readonly endpoint: string
}

export interface StackFrame {
  readonly filename: string
  readonly function: string
  readonly lineno?: number
  readonly colno?: number
}

export interface ReportedException {
  readonly type: string
  readonly stacktrace?: { readonly frames: readonly StackFrame[] }
  readonly mechanism: { readonly type: string; readonly handled: boolean }
}

/** Every tag an event can carry. Each is checked against its own shape, and dropped when it does not match. */
export interface ReportedTags {
  readonly build: string
  readonly route: string
  readonly site?: ReportingSite
  /** A fixed failure code (`reportHandled`). */
  readonly code?: string
  /** An HTTP status number, as Sentry tags are text. */
  readonly status?: string
  /** The kind of element that failed to load: script or link. */
  readonly resource?: string
  /** The origin a failed resource came from (`data` or `blob` for one with none of its own). */
  readonly origin?: string
}

/** What a handled failure may carry besides its code. Anything that does not match its shape is dropped. */
export interface HandledFailureDetails {
  /** The HTTP status of a failed request (0 for no answer). */
  readonly status?: number | null
}

/** How often a handled failure may be sent. */
export interface HandledFailureOptions {
  /**
   * At most once per page load, whatever the route or status: for a failure a page meets again and again by design (a
   * check not offered on every prescription, an offline store private browsing never opens).
   */
  readonly oncePerPageLoad?: boolean
}

/** Everything an event holds. Nothing else is ever added. */
export interface ReportedEvent {
  readonly event_id: string
  readonly timestamp: number
  readonly platform: 'javascript'
  readonly level: 'error'
  readonly environment: string
  readonly release: string
  readonly tags: ReportedTags
  readonly exception: { readonly values: readonly ReportedException[] }
  readonly sdk: { readonly name: 'hid.observability'; readonly version: '1'; readonly settings: { readonly infer_ip: 'never' } }
}

export interface ReportInput {
  readonly error: unknown
  /** The route name, or a path to make one from: it is passed through `routeName` either way. */
  readonly route: string
  readonly build: string
  readonly environment: string
  /** How the error arrived: `onerror`, `onunhandledrejection`, `react`, `react.boundary`, `handled`. */
  readonly mechanism: string
  /** True for an error the page caught (an error boundary, a handled failure). Defaults to false. */
  readonly handled?: boolean
  /** The site the page is: one of REPORTING_SITES, else no tag. */
  readonly site?: string
  /** The words a route name keeps (see routeName). */
  readonly routeWords?: ReadonlySet<string>
  /** A synthetic failure: its fixed code is the exception's type, and it has no stack. */
  readonly code?: string
  readonly details?: HandledFailureDetails
  /** A script or stylesheet that failed to load: the element kind and its origin. */
  readonly resource?: string
  readonly origin?: string
}

export type ReportTransport = (url: string, init: RequestInit) => unknown

export interface ErrorReportingOptions {
  /** The public DSN. Missing or not exactly a public DSN: reporting stays off. */
  readonly dsn: string | null | undefined
  /** The build the site was made from (the first 12 characters of its commit). */
  readonly build: string
  /** The environment's name: `production`, `staging` or `local`. */
  readonly environment: string
  /** The page's path when an error happens; only its route name is sent. */
  readonly currentPath: () => string
  /** Where `error` and `unhandledrejection` are heard. Defaults to `window` in a browser. */
  readonly target?: EventTarget
  /** Defaults to the browser's fetch. */
  readonly fetch?: ReportTransport
  /** Reports of thrown errors (and failed loads) sent per page load at most. Defaults to 10. */
  readonly maxReports?: number
  /** Handled failures (reportHandled) sent per page load at most, a budget of their own. Defaults to 5. */
  readonly maxHandledReports?: number
  /** The site the page is: one of REPORTING_SITES; anything else sends no site tag. */
  readonly site?: string
  /**
   * The words a route name keeps: every lowercase path segment not on the list becomes `:id`. Without a list, any
   * plain lowercase word is kept (the reporter's rule before the list).
   */
  readonly routeWords?: Iterable<string>
}

export interface ErrorReporter {
  /**
   * Reports an error caught elsewhere (a React root or error boundary). `handled` is true for one a boundary caught
   * and showed. Never throws.
   */
  report(error: unknown, mechanism?: string, handled?: boolean): void
  /**
   * Reports a failure the page caught and handled, by a fixed code (`/^[A-Z0-9_]{2,64}$/`, anything else is dropped),
   * with an HTTP status at most. Never throws.
   */
  reportHandled(code: string, details?: HandledFailureDetails, options?: HandledFailureOptions): void
  /** Removes the listeners; later reports are dropped. */
  stop(): void
}

/** The parts of a public DSN, or null for anything that is not exactly one (reporting then stays off). */
export function parseDsn(dsn: unknown): SentryDsn | null {
  if (typeof dsn !== 'string' || dsn.length > 512) return null
  const match = DSN_PATTERN.exec(dsn)
  if (!match) return null
  const [, publicKey = '', host = '', prefix = '', projectId = ''] = match
  return {
    publicKey,
    host,
    projectId,
    endpoint: `https://${host}${prefix}/api/${projectId}/envelope/?sentry_key=${publicKey}&sentry_version=7`,
  }
}

/**
 * The route name of a path: no query or hash, and every segment that is not a plain lowercase word replaced by
 * `:id`. `/card/abc123` is `/card/:id`; `/provider/patients/HID-ADA2345` is `/provider/patients/:id`.
 *
 * Given the site's route words, a lowercase segment is kept only when it is one of them: a token or a name that happens
 * to be one lowercase word (`/card/abcdefgh`) becomes `:id` too.
 */
export function routeName(pathname: string, words?: ReadonlySet<string>): string {
  const path = (typeof pathname === 'string' ? pathname : '').split(/[?#]/, 1)[0] ?? ''
  const segments = path.split('/')
    .filter(segment => segment !== '')
    .map(segment => (ROUTE_WORD.test(segment) && (words === undefined || words.has(segment)) ? segment : ':id'))
  let name = `/${segments.join('/')}`
  while (name.length > MAX_ROUTE_LENGTH) {
    segments.pop()
    name = `/${segments.join('/')}/*`
  }
  return name
}

/**
 * The frames of a Chrome or Edge (`    at fn (url:line:col)`), Firefox or Safari (`fn@url:line:col`) stack, oldest
 * first as Sentry expects, at most the 40 nearest the throw. A file is kept only as an http(s) script URL's origin and
 * path; page URLs, blob:, data:, eval and extension sources become `<anonymous>`. A function name that does not look
 * like one becomes `?`.
 */
export function parseStack(stack: string): StackFrame[] {
  if (typeof stack !== 'string' || stack === '') return []
  const lines = stack.slice(0, MAX_STACK_LENGTH).split('\n')
  const chrome = lines.some(line => CHROME_FRAME.test(line))
  const frames: StackFrame[] = []
  for (const line of lines) {
    if (frames.length >= MAX_FRAMES) break
    const frame = chrome ? chromeFrame(line) : geckoFrame(line)
    if (frame) frames.push(frame)
  }
  return frames.reverse()
}

/** An Error's name if it looks like a type name, else `Error`; a thrown or rejected value that is not an Error is named for how it arrived. */
export function errorType(value: unknown, source: 'throw' | 'rejection' = 'throw'): string {
  if (!isError(value)) return source === 'rejection' ? 'NonErrorRejection' : 'NonErrorThrow'
  const name = read(() => value.name)
  return typeof name === 'string' && TYPE_NAME.test(name) ? name : 'Error'
}

/** One event, from the allow-list only. The error's message is never read into it. */
export function buildEvent(input: ReportInput): ReportedEvent {
  const build = plainName(input.build, BUILD_NAME, 'unknown')
  const mechanism = plainName(input.mechanism, MECHANISM_NAME, 'generic')
  const code = typeof input.code === 'string' && FAILURE_CODE.test(input.code) ? input.code : undefined
  const type = code ?? errorType(input.error, mechanism === 'onunhandledrejection' ? 'rejection' : 'throw')
  const frames = code === undefined && isError(input.error) ? parseStack(stackWithoutMessage(input.error)) : []
  return {
    event_id: eventId(),
    timestamp: Date.now() / 1000,
    platform: 'javascript',
    level: 'error',
    environment: plainName(input.environment, ENVIRONMENT_NAME, 'unknown'),
    release: build,
    tags: { build, route: routeName(input.route, input.routeWords), ...extraTags(input, code) },
    exception: {
      values: [{
        type,
        // Sentry refuses an empty frame list, so a value with no readable stack sends none.
        ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
        mechanism: { type: mechanism, handled: input.handled === true },
      }],
    },
    sdk: { name: 'hid.observability', version: '1', settings: { infer_ip: 'never' } },
  }
}

/** The tags beyond the build and the route, each only when it matches its own shape. */
function extraTags(input: ReportInput, code: string | undefined): Omit<ReportedTags, 'build' | 'route'> {
  const tags: { -readonly [K in keyof ReportedTags]?: ReportedTags[K] } = {}
  const site = (REPORTING_SITES as readonly string[]).includes(input.site ?? '') ? input.site as ReportingSite : undefined
  if (site) tags.site = site
  if (code) tags.code = code
  const status = read(() => input.details?.status)
  if (typeof status === 'number' && Number.isInteger(status) && status >= 0 && status <= 599) tags.status = String(status)
  if (typeof input.resource === 'string' && RESOURCE_ELEMENTS.has(input.resource)) tags.resource = input.resource
  if (typeof input.origin === 'string' && (ORIGIN.test(input.origin) || LOCAL_SCHEMES.has(input.origin))) tags.origin = input.origin
  return tags
}

const reporters = new WeakMap<EventTarget, ErrorReporter>()
/** The reporter started last and not stopped: what the module's own reportHandled sends through. */
let active: ErrorReporter | null = null

/**
 * Reports a failure the page caught and handled, through the reporter started last; nothing happens while reporting is
 * off. For code that has no reporter to hand (a page's catch, @hid/http's failure hook). Never throws.
 */
export function reportHandled(code: string, details?: HandledFailureDetails, options?: HandledFailureOptions): void {
  active?.reportHandled(code, details, options)
}

/**
 * Starts reporting when `dsn` is a public DSN, and returns null (having done nothing) otherwise. Listens on the target,
 * once per target however often it is started, for `error` and `unhandledrejection`; in the capture phase for a script
 * or stylesheet that failed to load; and for Vite's `vite:preloadError` (a chunk that could not be loaded). The same
 * failure (its type, code, status, route and the frame it was thrown from) is reported once per page load, and at most
 * `maxReports` reports are sent per page load, with handled failures (reportHandled) counted apart, up to
 * `maxHandledReports`, so they never crowd out a crash.
 */
export function startErrorReporting(options: ErrorReportingOptions): ErrorReporter | null {
  const dsn = parseDsn(options.dsn)
  if (!dsn) return null

  const target = options.target ?? (typeof window === 'undefined' ? undefined : window)
  const existing = target ? reporters.get(target) : undefined
  if (existing) return existing

  const send: ReportTransport = options.fetch ?? ((url, init) => globalThis.fetch(url, init))
  const budget = (value: number | undefined, fallback: number) => Number.isSafeInteger(value) && (value ?? 0) >= 0 ? value as number : fallback
  const maxReports = budget(options.maxReports, DEFAULT_MAX_REPORTS)
  const maxHandledReports = budget(options.maxHandledReports, DEFAULT_MAX_HANDLED_REPORTS)
  const routeWords = options.routeWords === undefined ? undefined : new Set(options.routeWords)
  /** Each kind of failure sent in this page load. */
  const seen = new Set<string>()
  /** The codes sent once per page load (HandledFailureOptions.oncePerPageLoad). */
  const sentOnce = new Set<string>()
  /** Reports sent in this page load: thrown errors, and handled failures apart. */
  const sent = { thrown: 0, handled: 0 }
  let stopped = false

  const deliver = (input: Omit<ReportInput, 'route' | 'build' | 'environment' | 'site' | 'routeWords'>) => {
    if (stopped) return
    try {
      const kind = input.mechanism === 'handled' ? 'handled' : 'thrown'
      if (sent[kind] >= (kind === 'handled' ? maxHandledReports : maxReports)) return
      const route = read(() => options.currentPath())
      const event = buildEvent({
        ...input,
        route: typeof route === 'string' ? route : '/',
        build: options.build,
        environment: options.environment,
        ...(options.site === undefined ? {} : { site: options.site }),
        ...(routeWords === undefined ? {} : { routeWords }),
      })
      const key = sameErrorKey(event)
      if (seen.has(key)) return
      seen.add(key)
      sent[kind] += 1
      const pending = send(dsn.endpoint, {
        method: 'POST',
        body: envelope(event),
        keepalive: true,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        mode: 'cors',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      })
      // A report that cannot be sent is dropped: it is never logged, retried or reported.
      Promise.resolve(pending).catch(() => undefined)
    } catch {
      // Reporting must never be the cause of another error.
    }
  }

  const report = (error: unknown, mechanism = 'generic', handled = false) => {
    deliver({ error, mechanism, handled: handled === true })
  }

  const reportFailure = (code: string, details?: HandledFailureDetails, how?: HandledFailureOptions) => {
    // A code that is not a fixed code is never sent, not even in part.
    if (typeof code !== 'string' || !FAILURE_CODE.test(code)) return
    if (read(() => how?.oncePerPageLoad) === true) {
      if (sentOnce.has(code)) return
      sentOnce.add(code)
    }
    deliver({ error: null, code, mechanism: 'handled', handled: true, ...(details === undefined ? {} : { details }) })
  }

  const onError = (event: Event) => {
    const { error, message } = event as Event & { readonly error?: unknown; readonly message?: unknown }
    // A script from another origin throws as "Script error." with nothing else: nothing to report.
    if (error == null && typeof message === 'string' && /^Script error\.?$/.test(message)) return
    report(error, 'onerror')
  }
  const onRejection = (event: Event) => {
    report((event as Event & { readonly reason?: unknown }).reason, 'onunhandledrejection')
  }
  /** A script or stylesheet that failed to load: its kind and origin only. Its own errors are onError's. An image is not reported. */
  const onLoadFailure = (event: Event) => {
    const element = read(() => event.target) as (EventTarget & { readonly tagName?: unknown }) | null | undefined
    if (!element || element === target) return
    const tag = read(() => element.tagName)
    const kind = typeof tag === 'string' ? tag.toLowerCase() : ''
    if (!RESOURCE_ELEMENTS.has(kind)) return
    const source = read(() => (element as { readonly src?: unknown }).src) || read(() => (element as { readonly href?: unknown }).href)
    deliver({ error: null, code: kind === 'script' ? 'SCRIPT_LOAD_FAILED' : 'RESOURCE_LOAD_FAILED', mechanism: 'onerror.resource',
      handled: false, resource: kind, ...originOf(source) })
  }
  /** Vite's event for a chunk that could not be loaded after a deploy (an old page asking for a removed file). */
  const onPreloadError = () => {
    deliver({ error: null, code: 'CHUNK_LOAD_FAILED', mechanism: 'vite.preload', handled: false })
  }

  const reporter: ErrorReporter = {
    report,
    reportHandled: reportFailure,
    stop() {
      stopped = true
      if (active === reporter) active = null
      if (!target) return
      target.removeEventListener('error', onError)
      target.removeEventListener('error', onLoadFailure, true)
      target.removeEventListener('unhandledrejection', onRejection)
      target.removeEventListener('vite:preloadError', onPreloadError)
      if (reporters.get(target) === reporter) reporters.delete(target)
    },
  }

  if (target) {
    target.addEventListener('error', onError)
    target.addEventListener('error', onLoadFailure, true)
    target.addEventListener('unhandledrejection', onRejection)
    target.addEventListener('vite:preloadError', onPreloadError)
    reporters.set(target, reporter)
  }
  active = reporter
  return reporter
}

/** The origin of a resource's URL (`data` or `blob` for one with none of its own); nothing for anything else. */
function originOf(source: unknown): { origin?: string } {
  if (typeof source !== 'string' || source === '') return {}
  try {
    const url = new URL(source)
    if (url.protocol === 'data:' || url.protocol === 'blob:') return { origin: url.protocol.slice(0, -1) }
    return url.protocol === 'https:' || url.protocol === 'http:' ? { origin: url.origin } : {}
  } catch {
    return {}
  }
}

function chromeFrame(line: string): StackFrame | null {
  const match = CHROME_FRAME.exec(line)
  if (!match) return null
  const rest = (match[1] ?? '').trim()
  if (rest === '') return null
  const open = rest.endsWith(')') ? matchingParenthesis(rest) : -1
  const name = open > 0 ? rest.slice(0, open).trim() : undefined
  const location = open >= 0 ? rest.slice(open + 1, -1) : rest
  // Text that is not a frame (a message or cause line that starts with "at") has no real location.
  if (!LOCATION.test(location) && !CHROME_PLACE.test(location)) return null
  return frame(name, location)
}

/** The index of the `(` that the final `)` closes, or -1. Eval frames nest a location inside the location. */
function matchingParenthesis(text: string): number {
  let depth = 0
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const character = text[index]
    if (character === ')') depth += 1
    else if (character === '(') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function geckoFrame(line: string): StackFrame | null {
  // The last @: a function name that holds one is then refused whole rather than cut into something that passes.
  const at = line.lastIndexOf('@')
  if (at < 0) return null
  const location = line.slice(at + 1).trim()
  // Text that is not a frame (a message, say) has no line and column.
  if (location !== NATIVE_CODE && !LOCATION.test(location)) return null
  const name = line.slice(0, at).trim()
  return frame(name === '' ? undefined : name, location)
}

function frame(name: string | undefined, location: string): StackFrame {
  const match = LOCATION.exec(location)
  const lineno = match ? position(match[2]) : undefined
  const colno = match ? position(match[3]) : undefined
  return {
    filename: scriptUrl(match ? match[1] ?? '' : location),
    function: name !== undefined && name.length <= MAX_FUNCTION_NAME_LENGTH && FUNCTION_NAME.test(name) ? name : '?',
    ...(lineno === undefined ? {} : { lineno }),
    ...(colno === undefined ? {} : { colno }),
  }
}

function position(digits: string | undefined): number | undefined {
  const value = Number(digits)
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** An http(s) script's origin and path; anything else, a page's own URL included, is `<anonymous>`. */
function scriptUrl(file: string): string {
  if (!/^https?:\/\//.test(file)) return ANONYMOUS
  let url: URL
  try {
    url = new URL(file)
  } catch {
    return ANONYMOUS
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !SCRIPT_PATH.test(url.pathname)) return ANONYMOUS
  return `${url.origin}${url.pathname}`
}

function isError(value: unknown): value is Error {
  if (value instanceof Error) return true
  // An Error from another realm (a frame) fails instanceof but keeps its tag.
  return read(() => Object.prototype.toString.call(value)) === '[object Error]'
}

/**
 * The stack without the message. Chrome starts a stack with "<name>: <message>", and the message may be anything the
 * page held: a message line shaped like a frame would otherwise be read as one. Firefox and Safari start with a frame,
 * so the message is removed only from the start, never from wherever it first appears.
 */
function stackWithoutMessage(error: Error): string {
  const stack = read(() => error.stack)
  if (typeof stack !== 'string') return ''
  const message = read(() => error.message)
  if (typeof message !== 'string' || message === '') return stack
  const start = stack.indexOf(message)
  return start >= 0 && MESSAGE_PREFIX.test(stack.slice(0, start)) ? stack.slice(start + message.length) : stack
}

function plainName(value: string, pattern: RegExp, fallback: string): string {
  return typeof value === 'string' && pattern.test(value) ? value : fallback
}

/**
 * Two reports are the same failure when they have the same type and code, status and route, and were thrown from the
 * same place: so a value thrown without a stack is reported once per route.
 */
function sameErrorKey(event: ReportedEvent): string {
  const [value] = event.exception.values
  const top = value?.stacktrace?.frames.at(-1)
  const { tags } = event
  return JSON.stringify([value?.type, tags.code, tags.status, tags.route, tags.resource, tags.origin,
    top?.filename, top?.function, top?.lineno, top?.colno])
}

function envelope(event: ReportedEvent): string {
  return [
    JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString() }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n')
}

function eventId(): string {
  const bytes = new Uint8Array(16)
  try {
    globalThis.crypto.getRandomValues(bytes)
  } catch {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Reads a value that a getter, a proxy or a hostile object could make throw. */
function read<T>(get: () => T): T | undefined {
  try {
    return get()
  } catch {
    return undefined
  }
}
