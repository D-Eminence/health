# Frontend staging release

Source repository: `D-Eminence/Health-id`. Backend infrastructure remains in the
separate Terraform workspace. This repository builds static frontend archives,
not new database containers or Docker images.

## Public configuration and hosts

`config/staging.json` contains public configuration only. Each of the seven portal
builds uses its own HTTPS origin for browser requests. The Worker proxies only
`/api/v1` to the existing protected staging gateway. Secure cookies and CSRF
remain scoped to the originating hostname. The public website uses
`www.staging.healthidentitydirectory.com`, and links to the existing portal.

Provider widgets and login requests share the backend's product-specific
Turnstile action. Recovery runs on the canonical portal and returns only to a
known product. Existing admin bookmarks redirect to `/admin/...`.

## Error reporting

The portal and the public site can send error reports to Sentry (owner's
approval, 2026-11-03). It is on in production: `config/production.json` holds
the public DSN of the owner's website project in Sentry's EU region (ingest host
`o4512373598519296.ingest.de.sentry.io`). It is off in staging:
`config/staging.json` says `null`, and a build without a DSN adds no listener
and sends nothing.

To switch it on for another environment, set `sentry_dsn` to the Sentry project's
public DSN (`https://<32 hex key>@<host>[/<prefix>]/<project id>`; the release
check refuses anything else) and build a release. `build-staging.py` then gives
every app `*_SENTRY_DSN`; it gives every app `*_BUILD`, the first 12 characters
of the source commit, either way. Set it back to `null` and rebuild to switch it
off.

A report holds the error's type, its stack (script addresses without query or
hash, function names, line and column), the route name (`/card/:id`, never the
address itself), the environment's name and the build. It never holds the
error's message, anything typed into a page, a page address, a Health ID, an
email, a phone number, an account or user id, cookies or an IP address, and
there is no session replay. Each kind of error is sent once per page load, ten
reports at most.

In the Sentry project, before the first production release that carries the
DSN: turn on "Prevent Storing of IP
Addresses" and data scrubbing (the Data Scrubber with the default scrubbers),
under Security & Privacy. When a Content-Security-Policy is added (hand-off D6),
its `connect-src` must allow the ingest host the DSN names
(`https://o4512373598519296.ingest.de.sentry.io` for production), or reports are
blocked.

## Web analytics (website only)

Cloudflare Web Analytics measures the website, healthidentitydirectory.com, and
nothing else (owner's decision, 3 Dec 2026). The patient portal (app.), the
clinical sites (ehr., lab., pharmacy., migrate., outreach.) and admin. send it
nothing. Cloudflare's automatic beacon injection is set to "Enable with JS
Snippet installation", so Cloudflare no longer adds the beacon to any page; it
runs only where the public site's own code adds it
(`apps/public-web/lib/web-analytics.ts`, from `app/WebAnalytics.tsx` in the root
layout). That code adds Cloudflare's beacon script, once per page load, only when
all of these hold:

- the browser is on `healthidentitydirectory.com` (or `www.`, which today only
  redirects). The same pages open as the signed-out front page of the portal and
  of each product site, so the check is the browser's own hostname, not the build;
- the build is a production one (`NEXT_PUBLIC_HID_ENVIRONMENT=production`), never
  staging, local development or tests;
- the address is one of the website's own pages
  (`apps/public-web/lib/web-analytics-pages.ts`, checked against `app/` by
  `__tests__/webAnalytics.test.tsx`). The beacon reports the page's address, so
  the "page not found" page, which answers any address, including a card, share or
  invitation link sent to the website by mistake, is never measured. No page of the
  website carries a private code, token or id in its address; one that would must
  not be added to that list;
- the referrer is not another address of ours outside that list. The beacon also
  reports the referrer, and the site's Referrer-Policy
  (`strict-origin-when-cross-origin`) sends a same-origin referrer in full: the
  front page opened in a new tab from the "page not found" page at `/card/<code>`,
  or reached from it by a full page load, has that whole address as its referrer,
  so it is not measured either. A referrer from any `healthidentitydirectory.com`
  host must be one of the website's pages (the other sites send only their origin,
  `/`); one from another site, or none, is fine.

The script is the one Cloudflare injected before: the same versioned
`static.cloudflareinsights.com` address, Subresource Integrity hash and public
site token, configured as the dashboard's manual snippet (token only), so each
visit goes to `cloudflareinsights.com`. The injected configuration's `"r":1`
sent visits to the site's own `/cdn-cgi/rum`, which answers 404 once Cloudflare
no longer injects the beacon. Web Analytics sets no cookie and keeps nothing in the browser's
storage. It sends Cloudflare the page's address, the referrer and page-load
timings, and the request carries the IP address and user agent, as any request
does. Once loaded it also reports moves between the website's pages made
without a reload; the website's own links lead only to its listed pages. When a
Content-Security-Policy is added (hand-off D6), the website's `script-src` must
allow `https://static.cloudflareinsights.com` and its `connect-src`
`https://cloudflareinsights.com`, or the beacon is blocked.

`config/production-html-insertions.json` still lists the beacon Cloudflare used
to insert into the HTML, for the website alone: the production release accepts the
website's live HTML (`public`) when it differs from the build only by that one
script, which happens only while Cloudflare's automatic injection is still on (the
release asks for every page with `Cache-Control: no-cache`, so an older cached page
is not what it reads). On every other site (app., ehr., lab., pharmacy., migrate.,
outreach., admin.) the live HTML must match the build byte for byte, so any beacon
there fails the release (`LIVE_HTML_BYTES_DIFFER` with `analytics_beacon: true`
in its log, or `WORKER_DEEP_LINK_DIFFERS`; `BEACON_INSERTION_APPS` in
`scripts/deploy-production-workers.py`).
Turn automatic injection off before the next production release, or every site
but the website fails that check. Once it is off the entry changes nothing, and it
can be removed with `BEACON_INSERTION_APPS`.

## Repeatable builds

Use Node 22.23.2 and Python 3 from a clean committed checkout:

```text
npm ci
npm run audit:boundaries
npm run check
npm run test:edge
npm run test:release
npm run test:audit-gate
npm run audit:dependencies
npm run build:staging
python scripts/prepare-staging-workers.py --dry-run
```

The GitHub Actions `Staging frontend artifacts` workflow runs these commands and
uploads eight archives plus `manifest.json`. It runs when started by hand
(workflow_dispatch, on the branch whose head commit you mean to publish) and on
pushes to `staging-frontend-*` branches. On a pull request into `main` it runs
only when the pull request changes an input that only the staging build reads:
`config/staging.json`, `scripts/build-staging.py`,
`scripts/prepare-staging-workers.py`, `scripts/staging_release.py`,
`packages/config/src/environment.ts` or the workflow itself. It no longer runs on
every push to `main`. A change elsewhere that breaks only the staging build (not
the production one) is found when staging is next built. It requires no AWS credentials and
does not deploy or alter DNS. Artifacts bind the repository commit, lockfile,
public configuration, edge implementation and every asset's SHA-256. The release
publisher must validate these fields and a successful run at that exact commit.

The public site exports Next.js pages. Query-dependent facility forms hydrate
inside Suspense boundaries; images use bundled original assets, with no external
image service or Next.js server. Security headers come from the Worker.

## Deployment and acceptance

The infrastructure workspace's component publisher retains prior Worker
deployments, publishes archives to the existing protected S3 backup bucket and
deploys only exact staging hosts. It checks the current backend separately from
the frontend commit. The previous full-release receipt stays intact.

Deploy admin first, then the other portals. Check HTTPS, asset hashes, deep links,
same-origin API responses, authorized sessions, CSRF, reload, logout, recovery
and Google popup behavior. Retain the previous Worker version IDs for rollback.

Public forms require the Identity service's exact `www.staging` origin and
Turnstile public actions; the portal rollouts do not depend on that added public
host. Complete those scoped backend changes before deploying the public website.

Each product site (`ehr`, `lab`, `pharmacy`, `migrate`, `outreach`) and the
patient portal (`staging`) answers its `/` to someone not signed in there with a
landing page from the public site: a product's page, or the public site's
`/patients` page on the portal. It gets it through a service binding,
`PUBLIC_SITE`, to the public site's Worker (`hid-public-staging`), which
`prepare-staging-workers.py` declares. Someone signed in there (a non-empty
`hid_access_csrf` cookie) goes from a product site's `/` to `/provider`, and
gets the portal at the portal's `/`. The public site's Worker must exist when a
site that binds to it is uploaded; it is never deleted. A site whose binding is
missing answers its `/` to someone not signed in with a plain "not available
right now" page and keeps every other address. After deploying, check in a
private window that each product site's `/` shows its landing page with its own
canonical address and the portal's `/` the patient page (canonical
`https://www.staging.healthidentitydirectory.com/patients`); after signing in,
that a product site's `/` opens its workspace and the portal's `/` the portal,
also from a link in another site (for example in webmail), where the landing
page asks once more from the site itself; and that the public site's `/products/<slug>` answers 308 to that product site
while its `/patients` stays where it is.

## After each website release: live check

Once a website release is live (staging or production), run the read-only live
check from the repository root:

```sh
npm run check:live-release                    # production
npm run check:live-release -- --env staging   # staging
```

It reads each site (`app`, `ehr`, `migrate`, `lab`, `pharmacy`, `outreach`,
hosts from `config/<env>.json`) the way a stranger's browser does: the page that
serves the portal build (`/sign-in`, or `/provider/sign-in` on a product site),
the scripts it loads and the scripts those load, on that site's own address
only, and, where an expectation asks for it, the front page's HTML. It makes GET
requests only, signs in to nothing, sends no cookie and no patient data, never
reads an API address, and follows a redirect only within the same site. It
prints a `PASS` or `FAIL` line for each expectation on each site and a summary,
and exits 0 when all pass, 1 when any fails, and 2 when a site could not be read
(the output names it).

Before each release, update `EXPECTATIONS` at the top of
`scripts/check-live-release.mjs`: for each PR in the release, the exact words it
ships (`expect: 'present'`) and the words it removes (`expect: 'absent'`),
copied from the source, curly apostrophes included. Words built from a template
literal are split around each `${...}`, so use a fixed run of words. Words that
ship switched off prove only that the code shipped; #227's entry shows how the
switch next to them is read. An expectation for a PR that is not live yet keeps
`enabled: false` (or is run with `--enable <id>`); flip it when that PR is live.
When a later release rewords or removes words an earlier expectation checks,
update or retire that expectation and name the PR that changed them (#240's
entry, reworded by #315, shows how).
`--list` shows the list, and `--only <site>` checks one site. To try a change to
the list, serve a local build and pass `--base-url-override <site>=<url>`.

## Developer handoff

The supplied new patient UI does not render the `importedRecords` response from
the current EHR service, and its API registry has no chatbot integration. These
are recorded frontend feature gaps; the migrated database and backend endpoints
remain intact. This release does not claim those UI journeys are implemented.
Admin roles, QoreID activation and provider sandbox acceptance are governed
separately from a successful frontend deployment.
