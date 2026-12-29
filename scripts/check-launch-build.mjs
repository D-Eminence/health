#!/usr/bin/env node
/**
 * Launch build check for the patient portal.
 *
 * hid-system's staging step (infra/cloudflare/scripts/health-id-artifact.mjs,
 * `inspectHealthIdBuild`) refuses a Health-id build that carries Google
 * sign-in, a service worker, a web app manifest, a source map, or a file
 * outside index.html and content-hashed assets, or whose index.html is not
 * the Vite shell it allow-lists (`inspectIndexHtml`). This runs those rules
 * over apps/patient-web/dist, so a build that staging would refuse fails here
 * first. Google sign-in is off at launch: build without
 * VITE_HID_GOOGLE_CLIENT_ID.
 *
 * Two widenings. First, for the Health ID icon in the browser tab and on a
 * phone's home screen (hid-1.0 parity, 2026-10-28): the files in
 * apps/patient-web/public (PUBLIC_FILES: the web app manifest and its icons,
 * at fixed names) and the shell's links to them and theme-color meta. Second,
 * for "Notifications on this device" (B6, owner approval 2026-10-28): exactly
 * one service worker, /sw.js from apps/patient-web/public, which shows a fixed
 * notification on a push and opens Notifications on a tap and does nothing
 * else (inspectServiceWorker: no fetch handler, Cache API, storage, network,
 * imported script or message data), registered only by the chunk Vite makes
 * of apps/patient-web/src/pushDevice.ts (assets/pushDevice.<hash>.js), which
 * registers that file and nothing else. The production release
 * (scripts/build-production.py, the frontend Worker's ASSETS binding) serves
 * them; hid-system's stager, on its main branch only, must take the same
 * widenings before a Health-id build is staged there again, and its CSP's
 * `worker-src 'none'` would need `'self'` (and `manifest-src 'self'`).
 * Third, for Outreach with no signal (owner, 13 November 2026; and on the
 * hospital EHR's sites for a hospital outreach team, owner, 14 December 2026):
 * on Health ID Outreach's sites and the EHR's only, sw.js adds /sw-outreach.js
 * (its one importScripts, on those hosts only), the offline app shell
 * (inspectOutreachShell: the app's page and its content-hashed /assets/ files
 * in one versioned cache, never an /api/ answer; no storage, IndexedDB or
 * push), and the page registers the same /sw.js (at start-up on Outreach's
 * sites, from the Outreach page on the EHR's) from the chunk Vite makes of
 * apps/patient-web/src/outreachShell.ts (assets/outreachShell.<hash>.js).
 * Still refused: any other service worker (service-worker.js, workbox, a
 * worker anywhere but the root), a manifest naming one, any other manifest,
 * file or link.
 *
 * Not checked here: the public environment record, which depends on the
 * environment and host being staged.
 *
 * Run after `npm run build:patient-web`.
 */

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import process from 'node:process'

const root = process.cwd()
const dist = join(root, 'apps', 'patient-web', 'dist')

// hid-system's stager has Name-hash here. This build's files are named Name.hash, and its page's root div is not empty, so
// that an offline worker from before 29 December 2026 leaves them alone (apps/patient-web/vite.config.ts).
const HASHED_ASSET = /^assets\/[A-Za-z0-9][A-Za-z0-9_.-]*\.[A-Za-z0-9_-]{8}\.(?:js|css|png|svg|webp|jpe?g|gif|ico|woff2?)$/
const EARLIER_ROOT = /<div id="root"><\/div>/
// apps/patient-web/public, copied to the build root as they are: the shell links the first three, the manifest names
// the icons, and pushDevice.ts registers the worker; only these.
const PUBLIC_FILES = Object.freeze({
  'health-id.webmanifest': 'manifest',
  'icons/icon-48.png': 'icon',
  'icons/apple-touch-icon.png': 'apple-touch-icon',
  'icons/icon-192.png': 'manifest-icon',
  'icons/icon-512.png': 'manifest-icon',
  'icons/icon-maskable-512.png': 'manifest-icon',
  'sw.js': 'service-worker',
  'sw-outreach.js': 'outreach-shell',
})
const MANIFEST_ICONS = new Set(['icon', 'apple-touch-icon', 'manifest-icon'])
// The chunks Vite makes of apps/patient-web/src/pushDevice.ts and src/outreachShell.ts: the only code that may use the
// worker API, each registering /sw.js and nothing else.
const PUSH_DEVICE_CHUNK = /^assets\/(?:pushDevice|outreachShell)\.[A-Za-z0-9_-]{8}\.js$/
// What the push worker may not do: handle requests, use the Cache API, storage or the network, import code, or read
// a push's data. Matched on the file as served, comments included, so its comments may not name them either.
const WORKER_REFUSALS = Object.freeze([
  [/addEventListener\s*\(\s*['"`]fetch['"`]/, 'handles requests (a fetch listener)'],
  [/\bonfetch\b/, 'handles requests (onfetch)'],
  [/\bcaches\b/, 'uses the Cache API'],
  // The one script it may import, the offline app shell, and only on Outreach's own sites (inspectServiceWorker).
  [/\bimportScripts\b(?!\('\/sw-outreach\.js'\))/, 'imports scripts'],
  [/\bindexedDB\b/, 'uses IndexedDB'],
  [/\bfetch\s*\(/, 'calls fetch'],
  [/\bXMLHttpRequest\b/, 'uses XMLHttpRequest'],
  [/\bWebSocket\b/, 'opens a WebSocket'],
  [/\blocalStorage\b/, 'uses localStorage'],
  [/\bsessionStorage\b/, 'uses sessionStorage'],
  [/\.data\b/, 'reads a message\'s data'],
  [/\.on[a-z]+\s*=(?!=)/, 'assigns an event handler property'],
])
const WORKER_EVENTS = new Set(['push', 'notificationclick'])
// The offline app shell's line in sw.js: its one import, behind Outreach's own hosts and the hospital EHR's. Its failure
// is never caught: a worker without the offline part would take the place of one that has it.
const SHELL_IMPORT = /^const OFFLINE_SHELL_HOSTS = Object\.freeze\(\['outreach\.healthidentitydirectory\.com', 'outreach\.staging\.healthidentitydirectory\.com', 'ehr\.healthidentitydirectory\.com', 'ehr\.staging\.healthidentitydirectory\.com'\]\)\nif \(OFFLINE_SHELL_HOSTS\.includes\(self\.location\.hostname\)\) \{\n.*\n {2}importScripts\('\/sw-outreach\.js'\)\n\}$/m
// What the offline app shell may not do: use storage, IndexedDB or push, import code, or keep anything in a cache but its own.
const SHELL_REFUSALS = Object.freeze([
  [/\bimportScripts\b/, 'imports scripts'],
  [/\bindexedDB\b/, 'uses IndexedDB'],
  [/\bXMLHttpRequest\b/, 'uses XMLHttpRequest'],
  [/\bWebSocket\b/, 'opens a WebSocket'],
  [/\blocalStorage\b/, 'uses localStorage'],
  [/\bsessionStorage\b/, 'uses sessionStorage'],
  [/\bshowNotification\b|\bpushManager\b/, 'uses push or notifications'],
  [/\.on[a-z]+\s*=(?!=)/, 'assigns an event handler property'],
  [/caches\.open\s*\((?!SHELL_CACHE\))/, 'opens a cache other than its own'],
])
// sw.js names the content of sw-outreach.js, so that both change together and every browser fetches both of the same release.
const SHELL_CONTENT = /^\/\/ \/sw-outreach\.js: ([0-9a-f]{64})$/m
// Outreach's "No signal" page, by the name sw-outreach.js knows it by (NO_SIGNAL_PAGE): the page kept is replaced only by a release that has it.
const NO_SIGNAL_CHUNK = /^assets\/OfflineOutreach\.[A-Za-z0-9_-]{8}\.js$/
const SHELL_EVENTS = new Set(['install', 'activate', 'fetch', 'message'])
const TEXT_FILE = /\.(?:html|js|css|svg)$/
const GOOGLE_SIGN_IN = /accounts\.google\.com|\.apps\.googleusercontent\.com|\bgoogle\.accounts\.id\b|\/gsi\/client\b/

// hid-system's index.html allow-list, copied from health-id-artifact.mjs at
// hid-system main 51047e2 (unchanged at 585ef8d). It depends on the HTML and
// the file list only, not on the host or environment. The shell is the one
// Vite writes for Health-id: doctype, html, head with meta charset/viewport/
// robots, title, one module entry script, modulepreload and stylesheet links,
// comments, and a body with the root div, loading code and styles only from
// the build's own /assets/. Anything it cannot parse exactly is refused. A new
// element or meta name (theme-color, for example) needs hid-system to widen
// its SHELL_ELEMENTS first, then this copy.
const SHELL_TOKEN = new RegExp([
  '(?<comment><!--(?:[^<>!-]|-(?!-))*-->)',
  '(?<doctype><!doctype html>)',
  '<\\/(?<close>[a-z][a-z0-9]*)\\s*>',
  '<(?<open>[a-z][a-z0-9]*)(?<attributes>(?:\\s+[^\\s"\'<>\\/=]+(?:\\s*=\\s*(?:"[^"]*"|\'[^\']*\'|[^\\s"\'=<>`]+))?)*)\\s*(?<selfClosing>\\/?)>',
  '(?<text>[^<]+)',
].join('|'), 'iy')
const SHELL_ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y
const CROSS_ORIGIN = /^(?:|anonymous)$/
const SHELL_ELEMENTS = Object.freeze({
  html: Object.freeze({ allowed: { lang: /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/ }, required: [] }),
  head: Object.freeze({ allowed: {}, required: [] }),
  title: Object.freeze({ allowed: {}, required: [] }),
  body: Object.freeze({ allowed: {}, required: [] }),
  div: Object.freeze({ allowed: { id: /^root$/ }, required: ['id'] }),
  meta: Object.freeze({ allowed: { charset: /^utf-8$/i, name: /^(?:viewport|robots|theme-color)$/, content: /^[^<>]*$/ }, required: [] }),
  script: Object.freeze({ allowed: { type: /^module$/, crossorigin: CROSS_ORIGIN, src: 'asset' }, required: ['type', 'src'] }),
  link: Object.freeze({ allowed: { rel: /^(?:modulepreload|stylesheet|icon|apple-touch-icon|manifest)$/, crossorigin: CROSS_ORIGIN, href: 'asset',
    type: /^image\/png$/, sizes: /^\d{1,4}x\d{1,4}$/ }, required: ['rel', 'href'] }),
})
const VOID_ELEMENTS = new Set(['meta', 'link'])
const CLOSED_ELEMENTS = new Set(['html', 'head', 'title', 'body', 'div', 'script'])
const ASSET_EXTENSION = Object.freeze({ script: '.js', modulepreload: '.js', stylesheet: '.css' })

function parseShellAttributes(source) {
  const attributes = new Map()
  const duplicates = []
  let position = 0
  while (position < source.length) {
    SHELL_ATTRIBUTE.lastIndex = position
    const match = SHELL_ATTRIBUTE.exec(source)
    if (!match) return { attributes, duplicates, unparsed: source.slice(position) }
    const name = match[1].toLowerCase()
    if (attributes.has(name)) duplicates.push(name)
    else attributes.set(name, match[2] ?? match[3] ?? match[4] ?? '')
    position = SHELL_ATTRIBUTE.lastIndex
  }
  return { attributes, duplicates, unparsed: '' }
}

function checkShellElement(name, attributes, paths, refuse) {
  const rule = SHELL_ELEMENTS[name]
  for (const [attribute, value] of attributes) {
    const allowed = rule.allowed[attribute]
    if (allowed === undefined) {
      refuse(`has <${name} ${attribute}=…>; the ${attribute} attribute is not part of the Vite shell`)
    } else if (allowed !== 'asset' && !allowed.test(value)) {
      refuse(`has <${name} ${attribute}=${JSON.stringify(value)}>, which the Vite shell does not use`)
    }
  }
  for (const attribute of rule.required) {
    if (!attributes.has(attribute)) refuse(`has a <${name}> without ${attribute}`)
  }
  if (name === 'meta') {
    const keys = [...attributes.keys()].sort().join(',')
    if (keys !== 'charset' && keys !== 'content,name') refuse('has a <meta> that is neither a charset nor a viewport, robots or theme-color name')
    if (attributes.get('name') === 'theme-color' && !/^#[0-9a-f]{6}$/i.test(attributes.get('content') ?? '')) {
      refuse('has a theme-color that is not a #rrggbb colour')
    }
  }
  const reference = name === 'script' ? attributes.get('src') : name === 'link' ? attributes.get('href') : undefined
  if (reference === undefined) return
  // The icons and the manifest, each only from its own fixed file in the build (PUBLIC_FILES).
  const rel = name === 'link' ? attributes.get('rel') : undefined
  if (rel === 'icon' || rel === 'apple-touch-icon' || rel === 'manifest') {
    const file = reference.slice(1)
    if (!reference.startsWith('/') || PUBLIC_FILES[file] !== rel || !paths.includes(file)) {
      refuse(`links ${reference} as ${rel}, which is not the build's own ${rel} file`)
    }
    return
  }
  if (name === 'link' && (attributes.has('type') || attributes.has('sizes'))) refuse(`has a ${rel} link with type or sizes, which only an icon link takes`)
  const extension = ASSET_EXTENSION[name === 'script' ? 'script' : attributes.get('rel')]
  if (!reference.startsWith('/assets/') || !paths.includes(reference.slice(1))) {
    refuse(`loads ${reference} from outside its own /assets/ files`)
  } else if (extension !== undefined && !reference.endsWith(extension)) {
    refuse(`loads ${reference} as a ${name === 'script' ? 'script' : attributes.get('rel')}, which must be a ${extension} file`)
  }
}

function inspectIndexHtml(html, paths, failures) {
  const refuse = reason => failures.push(`index.html ${reason}`)
  let doctype = false
  let scripts = 0
  let position = 0
  while (position < html.length) {
    SHELL_TOKEN.lastIndex = position
    const match = SHELL_TOKEN.exec(html)
    if (!match) {
      refuse(`has markup outside the Vite shell at offset ${position} (${JSON.stringify(html.slice(position, position + 40))})`)
      return
    }
    position = SHELL_TOKEN.lastIndex
    const { comment, close, open, attributes: attributeSource, selfClosing, text } = match.groups
    if (match.groups.doctype !== undefined) {
      if (doctype || html.slice(0, match.index).trim() !== '') refuse('has a doctype that is not its first token')
      doctype = true
      continue
    }
    if (text !== undefined) {
      if (text.trim() !== '') refuse(`has text outside <title> (${JSON.stringify(text.trim().slice(0, 40))})`)
      continue
    }
    if (!doctype) {
      refuse('must start with <!doctype html>')
      return
    }
    if (comment !== undefined) continue
    if (close !== undefined) {
      if (!CLOSED_ELEMENTS.has(close.toLowerCase())) refuse(`has an unexpected end tag </${close}>`)
      continue
    }
    const name = open.toLowerCase()
    if (!Object.hasOwn(SHELL_ELEMENTS, name)) {
      refuse(`has a <${name}> element, which is not part of the Vite shell`)
      continue
    }
    const { attributes, duplicates, unparsed } = parseShellAttributes(attributeSource)
    if (unparsed !== '') refuse(`has a <${name}> whose attributes cannot be parsed (${JSON.stringify(unparsed.slice(0, 40))})`)
    for (const duplicate of duplicates) refuse(`has a <${name}> with a duplicate ${duplicate} attribute`)
    if (selfClosing !== '' && !VOID_ELEMENTS.has(name)) refuse(`has a self-closing <${name}/>`)
    checkShellElement(name, attributes, paths, refuse)
    if (name === 'script' || name === 'title') {
      // Raw text (script) or escapable raw text (title) runs to the end tag.
      const end = html.slice(position).search(name === 'script' ? /<\/script[\s/>]/i : /<\/title[\s/>]/i)
      if (end === -1) {
        refuse(`has an unclosed <${name}>`)
        return
      }
      const content = html.slice(position, position + end)
      if (name === 'script') {
        scripts += 1
        if (content.trim() !== '') refuse('has an inline script; the build must load code only from /assets/')
      } else if (content.includes('<')) {
        refuse('has markup inside <title>')
      }
      position += end
    }
  }
  if (!doctype) refuse('must start with <!doctype html>')
  if (EARLIER_ROOT.test(html)) refuse('has the root div as builds before 29 December 2026 had it, which their offline worker keeps (vite.config.ts)')
  if (scripts !== 1) refuse(`must load exactly one entry script (a module script from its own /assets/); it has ${scripts}`)
}

async function files(directory) {
  const found = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...(await files(path)))
    else found.push(path)
  }
  return found
}

function classify(path, failures) {
  const name = path.split('/').at(-1)
  if (/\.map$/i.test(path)) failures.push(`${path} is a source map`)
  // A worker-like name is accepted for exactly two files at the root: sw.js, the push worker (inspectServiceWorker), and
  // sw-outreach.js, the offline app shell it adds on Outreach's sites (inspectOutreachShell).
  else if (/^(?:service-worker|sw|workbox)(?:[-.][^/]*)?\.js$/i.test(name) && path !== 'sw.js' && path !== 'sw-outreach.js') failures.push(`${path} is a service worker`)
  else if ((/\.webmanifest$/i.test(name) || /^manifest(?:[-.][^/]*)?\.json$/i.test(name)) && !Object.hasOwn(PUBLIC_FILES, path)) {
    failures.push(`${path} is a web app manifest other than health-id.webmanifest`)
  } else if (path !== 'index.html' && !HASHED_ASSET.test(path) && !Object.hasOwn(PUBLIC_FILES, path)) {
    failures.push(`${path} is outside the expected set (index.html, content-hashed files under assets/ and the icon files)`)
  }
}

/** The manifest installs the portal and does nothing else: no service worker, and icons only from the build. */
function inspectManifest(source, paths, failures) {
  let manifest
  try { manifest = JSON.parse(source) } catch { failures.push('health-id.webmanifest is not JSON'); return }
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) { failures.push('health-id.webmanifest is not a JSON object'); return }
  if (Object.hasOwn(manifest, 'serviceworker')) failures.push('health-id.webmanifest names a service worker')
  for (const icon of Array.isArray(manifest.icons) ? manifest.icons : []) {
    const file = typeof icon?.src === 'string' && icon.src.startsWith('/') ? icon.src.slice(1) : ''
    if (!MANIFEST_ICONS.has(PUBLIC_FILES[file]) || !file.endsWith('.png') || !paths.includes(file)) {
      failures.push(`health-id.webmanifest names an icon (${String(icon?.src)}) that is not one of the build's icon files`)
    }
  }
}

/**
 * The push worker shows a fixed notification on a push and opens Notifications on a tap (B6), and does nothing else:
 * its only listeners are push and notificationclick, and it never handles a request, uses the Cache API, storage or
 * the network, imports a script, or reads what a push carries.
 */
function inspectServiceWorker(source, failures) {
  for (const [pattern, reason] of WORKER_REFUSALS) {
    if (pattern.test(source)) failures.push(`sw.js ${reason}`)
  }
  const listened = [...source.matchAll(/addEventListener\s*\(\s*(?:(['"`])([^'"`]*)\1|([^,)]*))/g)].map(match => match[2] ?? `(${match[3].trim()})`)
  for (const event of listened) {
    if (!WORKER_EVENTS.has(event)) failures.push(`sw.js listens for ${event}; only push and notificationclick are allowed`)
  }
  for (const event of WORKER_EVENTS) {
    if (!listened.includes(event)) failures.push(`sw.js does not listen for ${event}`)
  }
  if (!source.includes("'/notifications'")) failures.push("sw.js does not open '/notifications'")
  const imports = (source.match(/\bimportScripts\b/g) ?? []).length
  if (imports > 0 && (imports !== 1 || !SHELL_IMPORT.test(source))) {
    failures.push("sw.js imports /sw-outreach.js other than on Outreach's own sites and the EHR's, as a line of its own")
  }
}

/**
 * The offline app shell (sw-outreach.js) keeps the app's page and its hashed build files, in its own versioned cache,
 * and nothing else: it leaves /api/ alone, uses no storage, IndexedDB or push, imports nothing, and listens only for
 * install, activate, fetch and message.
 */
function inspectOutreachShell(source, failures) {
  for (const [pattern, reason] of SHELL_REFUSALS) {
    if (pattern.test(source)) failures.push(`sw-outreach.js ${reason}`)
  }
  const listened = [...source.matchAll(/addEventListener\s*\(\s*(?:(['"`])([^'"`]*)\1|([^,)]*))/g)].map(match => match[2] ?? `(${match[3].trim()})`)
  for (const event of listened) {
    if (!SHELL_EVENTS.has(event)) failures.push(`sw-outreach.js listens for ${event}; only install, activate, fetch and message are allowed`)
  }
  if (!/const SHELL_CACHE = 'hid-outreach-shell-v\d+'/.test(source)) failures.push('sw-outreach.js has no versioned cache of its own')
  if (!source.includes("url.pathname.startsWith('/api/')")) failures.push('sw-outreach.js does not leave /api/ alone')
}

/** The push worker names the content of the offline app shell, by its SHA-256: neither changes without the other. */
function inspectShellContent(worker, shell, failures) {
  const content = createHash('sha256').update(shell).digest('hex')
  if (SHELL_CONTENT.exec(worker)?.[1] !== content) failures.push(`sw.js does not name the content of sw-outreach.js: its line must be "// /sw-outreach.js: ${content}"`)
}

/** pushDevice's chunk registers /sw.js at most, and nothing else: every register() it makes names that file. */
function inspectPushDeviceChunk(path, source, failures) {
  const registered = [...source.matchAll(/\.register\s*\(\s*(?:(['"`])([^'"`]*)\1|([^,)]*))/g)].map(match => match[2] ?? `(${match[3].trim()})`)
  if (!registered.includes('/sw.js')) failures.push(`${path} does not register /sw.js`)
  for (const script of registered) {
    if (script !== '/sw.js') failures.push(`${path} registers ${script}; only /sw.js may be registered`)
  }
}

let paths
try {
  paths = (await files(dist)).map(path => relative(dist, path).split(sep).join('/')).sort()
} catch {
  process.stdout.write(`No build at ${relative(root, dist)}: run npm run build:patient-web first.\n`)
  process.exit(1)
}

const failures = []
if (!paths.includes('index.html')) failures.push('index.html is missing at the build root')
for (const path of paths) {
  classify(path, failures)
  if (!TEXT_FILE.test(path)) continue
  const source = await readFile(join(dist, path), 'utf8')
  if (/sourceMappingURL\s*=/.test(source)) failures.push(`${path} references a source map`)
  if (path.endsWith('.js') && /\bserviceWorker\b/.test(source)) {
    if (PUSH_DEVICE_CHUNK.test(path)) inspectPushDeviceChunk(path, source, failures)
    else failures.push(`${path} registers a service worker`)
  }
  if (path === 'sw.js') inspectServiceWorker(source, failures)
  if (path === 'sw-outreach.js') inspectOutreachShell(source, failures)
  if (GOOGLE_SIGN_IN.test(source)) {
    failures.push(`${path} carries Google sign-in (Google Identity Services or a Google OAuth client id)`)
  }
  if (path === 'index.html') inspectIndexHtml(source, paths, failures)
}
if (!paths.some(path => NO_SIGNAL_CHUNK.test(path))) failures.push('the build has no assets/OfflineOutreach.<hash>.js, the "No signal" page sw-outreach.js looks for')
if (paths.includes('sw.js') && paths.includes('sw-outreach.js')) {
  inspectShellContent(await readFile(join(dist, 'sw.js'), 'utf8'), await readFile(join(dist, 'sw-outreach.js')), failures)
}
if (paths.includes('health-id.webmanifest')) inspectManifest(await readFile(join(dist, 'health-id.webmanifest'), 'utf8'), paths, failures)

if (failures.length > 0) {
  process.stdout.write(`\nLaunch build check failed (${failures.length}):\n`)
  for (const failure of failures) process.stdout.write(`  ✗ ${failure}\n`)
  process.exit(1)
}
process.stdout.write(`Launch build check: ${paths.length} files; no Google sign-in, source map, or file outside assets/ but the icon files, their manifest, the push worker and Outreach's offline app shell; no service worker but sw.js, which shows a fixed notification and adds the offline app shell on Outreach's and the EHR's sites only, registered only by pushDevice's and outreachShell's chunks; index.html is the Vite shell with its icon links.\n`)
