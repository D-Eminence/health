#!/usr/bin/env node
/**
 * Whether a file has changed under the name it had, between two or more releases of the portal.
 *
 * Phones, browsers and Outreach's offline worker (apps/patient-web/public/sw-outreach.js) keep a file under /assets/ by
 * its name alone and never ask for it again. Were a release to have another file under that name, a phone would go on
 * with the old one beside the new ones. A name is the hash of what is in the file, all but one thing: Vite writes the
 * list of files to load ahead of a page in after that. The list follows from names the hash does count, so only a
 * change to how the list is made (a Vite version, `modulePreload` in vite.config.ts) can change a file and not its
 * name: compare the builds before and after such a change.
 *
 *   node scripts/check-asset-names.mjs <release> <release> [more releases]
 *
 * A release is a folder with a built site, or a release's manifest.json (scripts/build-staging.py: every site's files by
 * their SHA-256), of which each site is compared with the same site. Give all of one kind. Exit 1 when a name has two contents.
 */
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'

/** The files under assets/ of a release, by name (with the site, from a manifest), as SHA-256. */
async function assetsOf(release) {
  if ((await stat(release)).isDirectory()) {
    const names = await readdir(join(release, 'assets'))
    return Promise.all(names.map(async name => [`assets/${name}`, createHash('sha256').update(await readFile(join(release, 'assets', name))).digest('hex')]))
  }
  const { entries } = JSON.parse(await readFile(release, 'utf8'))
  return entries.flatMap(({ app, files }) => Object.entries(files).filter(([path]) => path.startsWith('assets/')).map(([path, sha]) => [`${app}: ${path}`, sha]))
}

async function compare(releases) {
  const [first, compared, changed] = [new Map(), new Set(), new Set()]
  for (const release of releases) {
    const assets = await assetsOf(release)
    for (const [name, sha] of assets) {
      if (!first.has(name)) { first.set(name, sha); continue }
      compared.add(name)
      if (first.get(name) !== sha) changed.add(name)
    }
    // A wrong folder would pass by having nothing to compare.
    if (assets.length === 0) throw new Error(`${release} has no files under assets/`)
  }
  if (compared.size === 0) throw new Error('they have no file in common')
  return { compared, changed }
}

const releases = process.argv.slice(2)
if (releases.length < 2) {
  process.stderr.write('Give two or more releases: folders with a built site, or manifest.json files.\n')
  process.exit(2)
}
try {
  const { compared, changed } = await compare(releases)
  for (const name of [...changed].sort()) process.stdout.write(`${name} has the same name and other content\n`)
  process.stdout.write(`Asset names: ${compared.size} files in more than one release, ${changed.size} with other content.\n`)
  process.exitCode = changed.size > 0 ? 1 : 0
} catch (error) {
  process.stderr.write(`These can't be compared: ${error.message}\n`)
  process.exitCode = 2
}
