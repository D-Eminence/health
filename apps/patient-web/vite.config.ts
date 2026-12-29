import { defineConfig, loadEnv, type Plugin, type Rolldown } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
// By path rather than through @hid/config: Vite loads this file with Node and
// leaves package imports to Node, which cannot load that package's TypeScript.
import { assertPublicEnvironment } from '../../packages/config/src/guards'
import { PORTAL_HOSTNAMES } from './src/productHostname'

/**
 * Refuses to build (or serve) when a VITE_HID_ variable is named like a secret
 * or holds a credential. Everything under that prefix can reach the bundle, so
 * the check runs before anything is written: the one in env.ts runs in the
 * browser, after the value has shipped.
 */
function publicEnvironmentGuard(): Plugin {
  return {
    name: 'hid-public-environment-guard',
    configResolved(config) {
      assertPublicEnvironment(Object.fromEntries(Object.entries(config.env)
        .filter(([key, value]) => key.startsWith('VITE_HID_') && typeof value === 'string')))
    },
  }
}

/**
 * Which file of the build a module goes in, so that a changed word on one page gives a new name to that page's file and the
 * few small ones that name it, and phones load only those again. A file's name is the hash of what it says, the names of
 * the files it imports among that, so a new name spreads to every file that imports it: a change to something most pages
 * use still changes most files.
 *
 * - NAMING: the modules that name the pages' files or list the pages. Any changed page changes them, so nothing may import
 *   the files they are in. `null` leaves them where the build puts them.
 * - A module opened by an import() is the start of its own file, as always.
 * - `outreach`: what only Outreach uses. Volunteers' phones load it on weak signal, so it doesn't change with the EHR's other pages.
 * - `shared`: all the rest, stylesheets included.
 *
 * `entriesAware` divides the last two by the pages that load them: a file holds what exactly the same pages need, so nothing
 * loads sooner than it is needed and no files import each other in a circle. buildFiles.test.ts holds all of this.
 */
const NAMING = /\/(?:index\.html|src\/(?:main|App|staff\/App|ehr-blue\/(?:EhrBlueApp|routes|frame\/BlueFrame|departments\/pages))\.tsx?)$/
const OUTREACH = '/src/ehr-blue/departments/outreach/'

function fileOfModule(id: string, build: Rolldown.ChunkingContext): string | null {
  if (id.startsWith('\0') || NAMING.test(id) || build.getModuleInfo(id)?.dynamicImporters.length) return null
  return !id.endsWith('.css') && onlyOutreachUses(id, build) ? 'outreach' : 'shared'
}

/** Whether all that imports a module, directly or through others, is Outreach's own, up to the modules that name pages. */
function onlyOutreachUses(module: string, build: Rolldown.ChunkingContext): boolean {
  const users = new Set([module])
  for (const id of users) {
    if (NAMING.test(id)) continue
    if (!id.includes(OUTREACH)) return false
    for (const user of build.getModuleInfo(id)?.importers ?? []) users.add(user)
  }
  return true
}

/** `entriesAware` adds the pages to a name (shared~index~App...): left out, as the offline worker keeps no file named with a ~. */
const plainName = (name = '') => (name.includes('~') ? name.slice(0, name.indexOf('~')) : '[name]')

/**
 * The authenticated Health ID portal.
 *
 * Vite rather than Next.js, deliberately. Every screen here renders data that
 * belongs to a signed-in patient, provider, or administrator. There is nothing
 * to pre-render or cache at the edge. The browser uses a same-origin gateway
 * route for cookie sessions, while server rendering would add a PHI-handling hop.
 */
export default defineConfig(({ mode }) => {
  const localGateway = loadEnv(mode, process.cwd(), '').HID_LOCAL_GATEWAY_ORIGIN ?? 'http://localhost:3000'
  const target = new URL(localGateway)
  if (!['http:', 'https:'].includes(target.protocol) || target.pathname !== '/' || target.search || target.hash) {
    throw new Error('HID_LOCAL_GATEWAY_ORIGIN must be an HTTP origin.')
  }
  return {
    // Only VITE_HID_ variables reach the bundle. Anything else stays server-side.
    envPrefix: 'VITE_HID_',
    plugins: [publicEnvironmentGuard(), react(), tailwindcss()],
    server: {
      port: 3200,
      strictPort: true,
      // The hosts the portal opens a workspace on; the preview server takes this list too.
      allowedHosts: [...PORTAL_HOSTNAMES],
      proxy: { '/api/v1': { target: target.origin, changeOrigin: true } },
    },
    preview: { port: 3200, strictPort: true },
    build: {
      // The portal's source, comments included, is not published beside it.
      sourcemap: false,
      rollupOptions: {
        // Importing the staff app does nothing by itself, so a page that takes only `useStaff` from it imports staffContext.ts alone.
        treeshake: { moduleSideEffects: [{ test: /\/src\/staff\/App\.tsx$/, sideEffects: false }] },
        output: {
          chunkFileNames: ({ name }) => `assets/${plainName(name)}-[hash].js`,
          assetFileNames: ({ names }) => `assets/${plainName(names[0])}-[hash][extname]`,
          codeSplitting: {
            groups: [
              { name: 'vendor-react', test: /node_modules.*\/(?:react-dom|react)\//, priority: 1 },
              { name: 'vendor-router', test: /node_modules.*\/react-router/, priority: 1 },
              { name: fileOfModule, entriesAware: true, includeDependenciesRecursively: false },
            ],
          },
        },
      },
    },
  }
})
