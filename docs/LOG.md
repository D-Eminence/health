# Integration log

## 2026-10-04: unified portal integration

- Audited the frontend against `hid-system` commit `c4b5445`. `Dashboard.zip`,
  `HID.html` and `hid-1.0` were used as visual/workflow references; backend
  routes and DTOs came from `hid-system`.
- Kept the public Next.js site separate from one Vite authenticated portal
  origin. Patient routes, `/provider/*` and `/admin/*` now mount under that
  portal. Public calls use the commercial pricing and demo endpoints; quote
  prices remain quotes.
- Connected supported patient, provider and platform screens to registered
  `/api/v1` browser requests, cookie sessions, CSRF and permission-aware UI.
  Provider coverage includes clinical records and versioned status changes,
  active Lab order creation, prescription handoff, Lab accession/specimen
  custody and execution/results, pharmacy, OCR and staff outreach.
- Added patient NIN re-verification, provider facility audit with server
  pagination, and provider registration-case review/enrollment by case ID.
  The registration screen checks the backend's NIN capability before offering
  new case creation. Staff and platform password reset use the existing public
  OTP service with their respective Turnstile actions.
- Added direct-route portal tests covering patient, provider and admin entry
  points. Local checks and builds are code-level verification; no deployed
  browser or staging acceptance is recorded.
- Confirmed with the user that no staging environment exists. Production needs
  same-origin `/api/v1` forwarding for host-only Strict cookies. A portal host
  outside the backend Turnstile allowlist needs a backend configuration change.
- Recorded patient consent and organization application backend defects,
  emergency detailed-chart restriction, non-persistent facility selection,
  Lab draft activation, registration-case continuity, cross-origin CORS
  mismatches, provider configuration gates and missing reference workflow contracts in
  [open questions](./OPEN-QUESTIONS.md).

## 2026-10-08: Phase 4 Stage 2B platform admin security

- Wired `apps/patient-web/src/admin` to the hid-system Stage 2A backend
  (`phase-4-stage-2-backend-security` at `7cbbf98`).
  - MFA sign-in, enrolment with one-time recovery codes, and recovery-code
    sign-in.
  - Step-up on `STEP_UP_REQUIRED`, which repeats the same command once.
  - Two-person approvals.
  - Own and per-account session management.
  - A restricted, confirmed export.
  - Backend problem codes mapped to messages; expiry warning and session-end
    notices.
- Shared transport:
  - download responses;
  - a refresh opt-out for one-time codes;
  - a fix so a cancelled shared read no longer cancels it for another caller.
- Verified with unit/component tests and a local Chromium run against the
  Stage 2A Identity API. Details and remaining items:
  [Phase 4 Stage 2B](./PHASE_4_STAGE_2B_FRONTEND_SECURITY.md).

## 2026-10-08: Phase 4 Stage 3 admin consolidation

- Consolidated `apps/patient-web/src/admin` as the one platform admin, with:
  - a grouped navigation map that also guards routes and sub-pages;
  - not-found and access-denied pages;
  - one module per area.
- Completed the backend-supported surfaces:
  - an overview of backend totals and waiting work;
  - application review (verify CAC, approve into a new or existing
    organization, reject);
  - facility filters, paging and detail;
  - users and roles search and paging;
  - the full audit filters and fields;
  - integration settings, history and route choices;
  - demo, review and delivery-failure views.
- Hardening:
  - confirmations survive the refresh after a change;
  - 409 refusals are explained;
  - settings are shown only for allow-listed keys;
  - user search terms are kept out of URLs;
  - the session warning no longer misses a window recorded just before it
    subscribed.
- No backend, dependency or Stage 2 security change. Verified with component
  tests and local Chromium runs against the Stage 2A Identity API. These found
  two backend defects in platform controls (a missing runtime grant, and a
  change command that always fails), fixed in D-Eminence/hid-system#20
  (merged into `phase-3-patient-safety`, not deployed). Details and gaps:
  [Phase 4 Stage 3](./PHASE_4_STAGE_3_ADMIN_CONSOLIDATION.md).

## 2026-10-09: Phase 4 governed access for providers

- Selected by an evidence-based capability audit of both repositories as the
  highest-priority unfinished capability: providers could not see their own
  access requests. Through hid-system `aa72e83` that route answered `403` for
  every clinician because of a missing runtime grant. The backend fix is
  D-Eminence/hid-system#26.
- Access requests: status filter (sent to the backend), and plain wording for a
  refusal (`CONSENT_COMMAND_DENIED`, facility errors), also on the dashboard tile.
- Patient access: the grant that opened a record comes from the lookup's
  `consentGrantId`, so a record opened from an approved request can be closed.
  Before, only a PIN or emergency grant opened during the same page visit could.
  The lookup types now match the backend (`consentGrantId`, `gender`, `version`).
- Clinical record: change forms appear only when `POST /identity/consent-status`
  reports `writeAllowed`, and stay hidden if the check fails. A patient PIN
  grants reading only, so the forms used to fail with `403 CONSENT_REQUIRED`.
- Component tests cover each behaviour; five of the seven fail on the previous
  pages. No staging or browser acceptance against a deployed backend.
- Access requests also show what became of each approval: the grant's outcome
  (active until a time, expired, closed by you, revoked), how access was given
  (patient approval or PIN), and **Close access** for an active grant. These
  fields come from hid-system migration 0074; with an earlier Identity build
  the page shows the request status as before.
- Merged to `main`, not deployed: D-Eminence/Health-id#18 and
  D-Eminence/Health-id#19 here, and D-Eminence/hid-system#26 and
  D-Eminence/hid-system#28 in the backend. The hid-system release checklist
  (`docs/PHASE_4_STAGE_5_RELEASE_READINESS.md`) lists the deployment order:
  0074, then the role bootstrap at once, then Identity. It also lists the
  staging browser check of the full request, approve, close and revoke loop.

## 2026-10-09: Phase 4 Stage 6 OCR backend (no portal code change)

- hid-system D-Eminence/hid-system#30 (migration 0075) affects the provider
  portal's OCR pages without any change here:
  - patient confirmation and publication had always failed under the
    least-privilege OCR runtime, because row-level security refused their
    outbox insert. They now commit;
  - a second confirmation of the same job version answers
    `409 OCR_PATIENT_ALREADY_CONFIRMED`, which the confirmation form shows as
    an error;
  - the job lookup by document, the validation list and the publication list
    are now audited and linked to the patient on the server.
- Response shapes are unchanged, and every OCR call already sends
  `X-Facility-ID` and `X-Purpose-Of-Use`. Verification was local only (unit,
  SQL and synthetic rehearsal in hid-system). The staging OCR check is S4b of
  the hid-system release checklist.

## 2026-10-09: Phase 4 Stage 7 backend (no portal code change)

- D-Eminence/hid-system#32 (migration 0076) changes three backend behaviours
  that the portal already handles:
  - **Admin console MFA.** A sign-in, step-up, recovery-code regeneration or
    enrolment could deadlock with a second Super Admin's approval of an MFA reset
    of the same account, and then failed with `500`. It now waits for the
    approval and is refused with
    `401 MFA_CHALLENGE_INVALID`, for a sign-in or enrolment, or
    `403 PLATFORM_SESSION_REQUIRED`, for a step-up or regeneration. The console
    already restarts sign-in on the first (`SignIn.tsx`) and treats the second
    as an ended platform session (`admin/api.ts`).
  - **Parallel MFA attempts.** MFA requests of one administrator now run one at
    a time. Parallel second-factor attempts, such as a double-submitted
    step-up, are checked against the failure limit one after another, so the
    limit holds; past it the console shows its existing `MFA_RATE_LIMITED`
    message (`admin/problems.ts`). A second password step supersedes the
    first's challenge, as a sequential one already did.
  - **OCR patient confirmation and validation.** The database now refuses a
    confirmation or validation when it cannot read a compared value (the source
    document, the extraction, or the session's account or membership). It also
    refuses a confirmation that names another member than the signed-in one.
    The portal always sends the signed-in member's own context, so its requests
    are unchanged. Under a database owner that cannot read the source document
    (hid-system release checklist P8), every confirmation now fails (`500`),
    where before one for any patient was accepted.
- Verification was local only: unit tests, a two-connection race in the
  Identity runtime verifier, a SQL suite and the synthetic rehearsal in
  hid-system. No staging run exists.

This log records implementation scope, not a release sign-off. The reference
[gap map](./HEALTH_ID_COMPLETE_FRONTEND_GAP_MAP.md) is a baseline audit rather
than a live completion tracker.

## 2026-10-11: launch-readiness review (patient portal, EHR, Migrate/OCR)

- Compared every browser route in the registry with hid-system `main` at
  `54f79d2`: all 172 exist (the two gateway health checks are served by
  nginx). Request bodies for patient, EHR and OCR calls match their DTOs under
  the services' strict validation.
- Recorded the launch blockers found in hid-system in
  [open questions](./OPEN-QUESTIONS.md): patient-scoped reads refused for cookie
  sessions, the OCR purpose of use, the OCR runtime locks, OCR review and
  publication retry, and logout after an idle period.
- Fixed in this repository (branch `claude/launch-readiness-fixes`):
  - Patient sign-out after more than 15 minutes idle ends the server session.
    It restores the session once and repeats the logout, but never for another
    account.
  - Linking Google during enrollment keeps the patient at the step they had
    reached, instead of sending them back to the contact step.
  - A clinical record closes when the access check is refused with 403 or 404,
    as when a grant has expired, been revoked or been closed. Before, the chart
    stayed open with each action failing.
  - OCR: a job is offered for creation only after a lookup has answered that
    none exists, so a failed lookup cannot create a duplicate. A clean
    clinical document links to OCR, handing over its IDs in router state, not
    in the URL.
- Component tests only. No browser, staging or deployed-backend run.

## 2026-10-11: EHR clinical corrections

- Checked against hid-system `main` at `54f79d2` (`ehr/shared/clinical.dto.ts`
  and the diagnoses, vitals and lab-requests services and migrations).
- A diagnosis can be changed: clinical status, verification (including entered
  in error) and notes, with the loaded row version and a reason. Only changed
  fields are sent, because `UpdateDiagnosisDto` has no `status` and EHR refuses
  unknown fields. A diagnosis marked entered in error offers no further change.
- Vitals can be corrected. EHR appends a correction and keeps the recorded
  values, so the record shows the latest correction as current and the
  recorded values beneath it. A correction is prefilled with the current values
  and a retry reuses its idempotency key. If the correction cannot be read, the
  record says so and offers no further correction.
- A lab request's status can change only while it is a draft (cancel, mark
  entered in error). EHR does not pass status changes to Lab, so nothing is
  offered for an active or on-hold request, and draft to active is not offered
  because it never reaches Lab.
- Recorded the backend gaps in [open questions](./OPEN-QUESTIONS.md): changes
  to a request Lab has accepted, and corrected vitals in the patient's record.
- Builds on D-Eminence/Health-id#29 (vitals input limits), merged into this
  branch.
- Component tests only. No browser, staging or deployed-backend run.

## 2026-10-11: clinical record paging

- Checked against hid-system `main` at `54f79d2`. Encounters and each
  encounter's notes, vitals, diagnoses, prescriptions and lab requests come 50
  to a page, newest first, with an opaque `nextCursor` and no total. Documents,
  note revisions and vital corrections are not paged by the backend.
- The clinical record showed only the first 50 of each. It now pages encounters
  and record lists the way the reference design (`Dashboard.zip`, record lists
  in `src/workflows.tsx`) does: "Previous page", "Page N" and "Next page" in a
  navigation landmark, shown only when there is more than one page and disabled
  at either end. The backend gives no total, so there is no "of M".
- A change re-reads the page shown, as a request of its own, so it never takes
  the answer of a read started before the change. A new encounter or record
  goes back to the first page, where it is. Changing the patient, facility,
  encounter or tab starts at the first page. A cursor the backend no longer
  accepts starts the list again, and says so.
- Paging never changes the encounter being documented: only choosing a row or
  starting an encounter does. A new encounter is documented even when its start
  time puts it past the first page. An unsaved record draft is cleared when
  another encounter is chosen, instead of being saved against it. The list marks
  the encounter being documented and says when it is on another page; a refresh,
  or a status change refused because the encounter changed meanwhile, reads that
  encounter again, so its status and version stay current.
- The pager sits above the list. Its buttons are marked unavailable rather than
  disabled, so the one pressed keeps keyboard focus, and the page reached is
  announced. A failed page read is reported beside the list.
- Fixed a race found on the way: a re-read after a change that finished after
  the clinician had moved to another tab replaced that tab's rows. A re-read
  after a change reads the page last asked for, so a page move made while the
  change was saving is not undone.
- Recorded in [open questions](./OPEN-QUESTIONS.md) that EHR's cursor keeps only
  milliseconds, so rows within the same millisecond as a page's last row can be
  skipped.

## 2026-10-11: OCR patient confirmation retry

- Checked against hid-system `main` at `54f79d2` (`ocr.service.ts`
  `confirmPatient`). OCR takes one patient confirmation per job version, and
  answers a second with `409 OCR_PATIENT_ALREADY_CONFIRMED`. It replays a
  confirmation sent again with the same `Idempotency-Key`.
- The portal sent a new key on every attempt, so a retry after a confirmation
  that had been recorded (for example, when the response was lost) was refused
  with that 409 and the form stayed. A retry of the same confirmation now
  reuses its key, and if the job turns out to be confirmed already the page
  reloads the job and says so. The job status shows when its source patient
  was confirmed.
- Component tests only. No browser, staging or deployed-backend run.

## 2026-10-11: staff session landing (#25, #30)

- Checked against hid-system `main` at `54f79d2`. A staff session that ends,
  expires or is revoked gets only a generic `401 AUTHENTICATION_REQUIRED`, every
  refresh rotates the session, a refresh token presented twice revokes the whole
  session (`token.service.ts`), and logout ends whichever session the cookies
  carry.
- Lands D-Eminence/Health-id#25 (session end) and D-Eminence/Health-id#30
  (session lock) through D-Eminence/Health-id#34, with `main` merged in. The
  provider portal confirms a refused session with the server before acting,
  locks the workspace while it asks, ends it cleanly once the server confirms,
  and keeps each session's requests to itself. It locks when the page is hidden
  or left, and hears sign-ins and sign-outs from other tabs and the patient
  portal. The full behaviour is in [open questions](./OPEN-QUESTIONS.md),
  "Staff session end".
- Fixed in review before landing:
  - Refreshes take turns across windows, with the patient portal's, where the
    browser supports Web Locks. A window that waited reads the session the
    other refresh left before refreshing again, so two windows do not present
    the same refresh token.
  - Signing in (staff, patient password, patient Google) waits its turn, so
    another window's refresh cannot replace the new session's cookies.
  - Sign-out from a locked workspace asks the server first and signs out only a
    session that is still this account's.
  - A session change announced while the portal is still opening is checked
    once the workspace opens, instead of being missed.
  - A document handed from an encounter's Documents to OCR opens there only
    for the same account and facility, and only once, so it is not reapplied
    by back or forward navigation or after another account signs in.
- Recorded in [open questions](./OPEN-QUESTIONS.md): logout cannot be limited
  to the session the portal means to end, so a sign-in in another window
  between the check and the logout is still signed out. hid-system branch
  `claude/session-logout-and-refresh-kind` (unmerged) proposes `X-HID-Client`
  on refresh; the portals will send it once that is deployed.
- Component tests only. No browser, staging or deployed-backend run; Web Locks
  and `BroadcastChannel` are stubbed in the tests.

## 2026-10-11: Markdown audit against `main`

- Checked every Markdown file in the repository against `main` at `101cd62`,
  and backend claims against hid-system `main` at `54f79d2`. Each stale claim
  was checked a second time before it was changed. Dated records (this log and
  the phase reports) keep their original text, with a "since changed" note
  where they read as current.
- The provider organization application has no backend argument mismatch:
  hid-system migration `0052_authoritative_cac_identity.sql` replaced the
  six-argument function with the five-argument one the service calls. The
  architecture notes, gap map and open questions said submission was blocked.
  The public `/provider/apply` page sends providers to the portal's
  `/provider/enroll`; the form that submits an application directly is not on
  any page.
- The gap map now marks as built what `main` has: patient and provider
  sign-in and sessions, Google sign-in and enrollment, the single portal, the
  clinical record (encounters, vitals with corrections, notes with revisions,
  diagnoses, prescriptions and lab requests, all paged), and OCR validation and
  patient confirmation. It no longer says patient grant revocation, account
  deletion and consent decisions lack patient-scoped routes.
- The architecture notes describe the per-host Turnstile actions hid-system
  accepts and the action staff sign-in sends; README and architecture name the
  hid-system commits the integration was checked against.
- Open questions now say the patient consent fixes are on hid-system `main`
  (not deployed), the staff sign-in host action is on `main`, and neither
  portal sends `X-HID-Client` yet. The Stage 2B report notes the backend gaps
  hid-system Stage 4A has since closed.
- `apps/public-web/AGENTS.md` again matches the block `next dev` writes, so
  running it no longer rewrites the file. The motion README lists the
  components that exist and drops the removed tilt card.
- Docs only; no code change.

## 2026-10-11: sign-out in the session turn

- Found by the final review of D-Eminence/Health-id#34; the gap predates it.
  hid-system's logout, once accepted, clears the session cookies in its answer
  (`auth.controller.ts`; a refused logout clears nothing), and ends whichever
  session the cookies carry. A sign-out in one window answered after a sign-in
  in another, so the new sign-in was lost and that window showed "Your session
  has ended".
- Staff and patient sign-outs now take the same Web Locks turn as refreshes and
  sign-ins (`signOutInTurn`), and so does provider enrollment activation, which
  also signs in. Before the logout, the server is asked whose session the
  browser holds, and the logout is sent only while it is still this account's.
  Another account signed in meanwhile, staff or patient, is left alone: logout
  would otherwise end it. The provider portal asks when its sign-out had to
  wait; the patient portal, which does not hear other windows sign in, always
  asks. (Since changed: the patient portal now listens on the same channel and
  still always asks before signing out; see the 2026-10-12 readiness series.)
- A refused question is handled as a refused sign-out: the session is restored,
  and its account confirmed, before the logout is sent again. hid-system also
  answers 401 when it cannot check a session, so a 401 is not taken as this
  account's. Any other failure stops the sign-out, and the page reports it as
  failed.
- hid-system's staff actor carries no `kind`; only patient and platform actors
  do. The patient portal now recognises its own session by `kind: 'patient'`
  and the subject, in the new check and in the existing restore after an idle
  sign-out, so it never ends a staff session of the same person (one account
  can hold both). The provider sign-out names its account when it starts, and
  checks the session against it and against any session it restores, so
  leaving the workspace while it waits does not drop it.
- Recorded in [open questions](./OPEN-QUESTIONS.md): a sign-out that waited for
  another window's sign-in leaves the session it meant to end alive on the
  server until its idle limit, though it is no longer in this browser.
- The patient sign-out tests now mock the environment as one object, as the
  real getter caches it; a new object each render had rebuilt the client and
  checked the session again on every render.
- Component and unit tests only, with fake Web Locks. No browser, multi-window,
  staging or deployed-backend run.

## 2026-10-12: provider password recovery from product sites

- Checked against hid-system `main` at `54f79d2` (`turnstile.service.ts`).
  `staff-reset`, the check that starts a staff password reset, is accepted only
  on `www.healthidentitydirectory.com` and `staging.healthidentitydirectory.com`.
  Each staff product host accepts only its own sign-in action, so the
  "Forgot your password?" link on the provider sign-in page, which stayed on
  the product host, led to a recovery page the backend refuses. That applied to
  `ehr` as well as `lab`, `pharmacy`, `migrate` and `outreach`.
- Decided: recovery stays on the main site, and the backend allowlist is
  unchanged. On a staff product host, in production or staging, the link now
  goes to the main site's `/provider/recover` and says resets are done there.
  The admin site gets the same link: it accepts only `admin-login` and
  `admin-reset`. Elsewhere (www, staging, local) it stays on the site.
  `/provider/recover` opened directly on a product or admin host (a bookmark,
  history) shows that notice and link instead of a form the backend refuses,
  and the admin approval message no longer says product-site setup is coming. The link is built only
  from fixed addresses (`staffRecoveryHref` in `productHostname.ts`, shared with
  the admin approval message and the route), copies nothing from the hostname
  and carries no return address. The recovery page follows no return address
  either, and after a reset its sign-in link stays on the main site.
- The recovery flow itself (requests, Turnstile action, success and failure)
  is unchanged. The gap map's password recovery row, still marked BUILD, now
  says BUILT.
- Component and unit tests only. hid-system's Cloudflare configuration serves
  www with its own `apps/web` today, not this portal, so the links cannot be
  checked live until the portal is deployed there. No browser, staging or
  production run.

## 2026-10-12: narrow screens and keyboard focus (accessibility audit, first batch)

- The gap map has no accessibility row; its only responsive row is "Shared
  visual system/responsiveness", marked IMPROVE. An audit of the launch screens
  (patient sign-in, enrollment, recovery and records; provider sign-in, the
  workspace and the clinical record; OCR) against WCAG 2.2 AA and the reference
  design's rules found 51 issues; a second reviewer confirmed 49 and refuted 2.
  Each was checked in the code, and the layout ones measured in headless
  Chromium against a build of `main` with the API mocked.
- This batch fixes the narrow-screen layout and focus visibility (audit ids
  PEHR-01, A11Y-BR-01, A11Y-BR-03, PR-01, PA-09, PA-01, PR-02, A11Y-BR-02):
  - Below 900px the provider workspace grew to its navigation strip's width
    (573 to 614px at 320 to 390px), so every provider page scrolled sideways.
    The single column is now `minmax(0, 1fr)`, as are the two-column forms
    below 700px.
  - Long values without spaces widened the page: file and facility names in
    the patient records (415px at 320px) and access (390px at 320px) lists and
    the clinical record's documents, and a long email repeated on enrollment's
    code step (472px at 320 to 390px). They now wrap. A list item's trailing
    note wraps anywhere only on a phone, where the item is one column; beside
    the title column it wraps between words, because wrapping anywhere there
    split short notes ("Uncontrolle" / "d").
  - Cloudflare's Turnstile widget is at least 300px wide, so at 320px every
    sign-in and recovery page was wider than the screen (354px; 340px for
    provider sign-in). A slot narrower than 300px now gets the compact widget
    (`turnstileSize` in `Turnstile.tsx`, also used by provider sign-in).
  - Tabbing backwards put focused controls under the sticky patient header and
    provider top bar: one to three focus stops per patient page, and the
    facility selector on the clinical record at 390px. The page now keeps 80px
    clear at the top (`scroll-padding-top`), more than any sticky header
    (patient 67px, provider 62px, admin mobile 56px).
  - Below 900px the navigation is a horizontal strip, and Chromium leaves a
    focused link that is partly showing where it is, so tabbing backwards left
    links as slivers at the strip's edge. For keyboard focus only, the strip,
    and never the page, now scrolls by the part cut off (`revealFocusedLink`).
- The review of the first version found that it scrolled the page from the
  focus event: presses on a nav link near the top of the screen were lost (48
  of 132 in the reviewer's test) and the page jumped back to the navigation
  when the tab or window was focused again. Moving the strip under a pointer
  press lost the click too. All three are fixed and measured: no lost presses
  on patient or provider links at 390 and 1280px, including on a link only
  partly showing, and no page movement on refocus.
- Measured after the change, in headless Chromium: no page overflow at 320,
  360, 390, 768 or 1280px on eleven screens (`/sign-in`, `/enroll`, `/recover`,
  `/provider/sign-in`, `/provider/recover`, `/records`, `/access`, `/settings`,
  `/provider/patients`, `/provider/ocr`, and `/provider/clinical` with a patient
  open on the Documents tab; 19 of the 55 overflowed before), nor on
  enrollment's code step at 320 to 390px; no word split in list notes from 320
  to 1440px; and no focus stop hidden or partly visible when tabbing backwards
  through patient settings and overview and the provider clinical record at
  390 and 1280px. The widget renders compact (146px tall) at 320px and full
  size at 390px.
- Regression tests guard the stylesheet rules by the value that wins at each
  width (`NarrowLayout.test.ts`, since jsdom lays nothing out), the widget size
  (`TurnstileSize.test.tsx`, provider sign-in tests) and the navigation strip
  (`NavStripFocus.test.tsx`, the staff session tests).
- Remaining confirmed findings, by audit id, most severe first (41):
  - High: OCR-A11Y-01 (focus lost after each OCR step); PEHR-02 (the facility
    selector switches facility as soon as its value changes); PEHR-03 (the
    Health ID field disables its buttons without saying why).
  - Medium: PA-07, OCR-A11Y-05, PEHR-08 (input borders 1.28:1); A11Y-BR-05,
    OCR-A11Y-03, PEHR-07, A11Y-BR-06 (success and warning badges and text below
    4.5:1); PEHR-06 (provider links look like plain text); PR-03 (patient
    actions drop focus to the page); PA-02, PA-03, PA-04, A11Y-BR-04 (focus
    after a step change in enrollment and recovery); PA-05, PEHR-04,
    OCR-A11Y-02 (errors not tied to their fields); PEHR-05 (one page title for
    every provider page).
  - Low: A11Y-BR-07, PEHR-12 (faint small text); OCR-A11Y-08, PA-08
    (placeholder contrast); PEHR-09, A11Y-BR-08 (two h1 headings on the clinical
    record); OCR-A11Y-09, PEHR-13 (states with no h1 or main landmark);
    OCR-A11Y-06 (Patient ID required only visually); PEHR-10 (tab roles without
    tab panels); PEHR-11 (focus after opening a patient); PEHR-14 (Field hint
    and error ids never referenced); PA-06, PR-08 (field errors for NIN, code
    and password); PA-10 ('Request another code' clears the contact); PA-11 (the
    Google button's disabled state); PA-12, PR-06 (page titles); PR-04, PR-05
    (focus after 'Try again' and 'Revoke access'); PR-07 (the Access PIN field
    does not say 4 to 8 digits).
- Headless Chromium on this machine only; no other browser, assistive
  technology, device, staging or production run.

## 2026-10-12: portal-named session cookies, the three high accessibility findings, recovery hosting (accessibility audit, second batch)

- **Session cookies (`X-HID-Client`).** hid-system #39 (on `main` at `522fb2e`,
  not deployed) reads `X-HID-Client` on cookie `POST /api/v1/auth/refresh` and
  `/auth/logout`. While the other portal's sign-in could still be renewed, it
  refuses it with `403 SESSION_CLIENT_MISMATCH`, rotating and ending nothing and
  keeping the cookies. Health-id sent no header, so a provider tab that had not
  heard of a patient's sign-in could end it on sign-out, and either portal's
  refresh could rotate the other's.
  - `@hid/http`, in cookie mode, now sends the client's own `clientId`
    (`patient-web` or `staff-web`) on those two POSTs and on no other call. It
    is sent on every attempt, and a caller's header cannot replace it.
  - Patient portal: a sign-out refused this way ends only its local session
    and announces nothing, since the cookies did not change. A refresh refused
    this way already ended the session as a 401.
  - Provider portal: a refused refresh is the ended session it is (as
    `CSRF_VALIDATION_FAILED`), and a refused sign-out completes locally. Neither
    retries.
  - CSRF, Origin and cookie handling are unchanged. Expiry, a refused refresh
    (401), a missing refresh cookie (403 CSRF), network failures and 503s keep
    their own handling.
  - Tests: the shared client's header tests; patient and provider portal tests
    (`PatientSessionClient.test.tsx`, `staff/SessionClient.test.tsx`); and
    `SharedBrowserSession.test.tsx`, both real portals in one document against a
    model of #39's cookie contract. 18 fail on `main` `1b17b5c`.
  - Local integration: Health-id's client against a local Identity built from
    hid-system `522fb2e` (Postgres 16, migrations 0001 to 0077). One cookie jar
    was shared by both clients, with the Origin header, a real CORS preflight
    and the CSRF cookie. 138 of 140 checks passed:
    - each portal refreshes and signs out only its own sign-in;
    - the other portal's sign-in is refused with no cookie set and the refresh
      token unchanged;
    - the refresh-cookie path behaves the same;
    - the header appears only on the two POSTs;
    - the preflight admits `x-hid-client`.
  - The two failures are one backend defect (next item).
- **Backend contract mismatch, reported, not fixed here.** At `522fb2e`, a
  cookie sign-out whose live access cookie is a staff sign-in, refused for
  `SESSION_CLIENT_MISMATCH` or `CSRF_VALIDATION_FAILED`, answers
  `503 DEPENDENCY_UNAVAILABLE` instead of the documented 403.
  - Cause: the global `AuditInterceptor` audits the refusal as
    `api.post./api/v1/auth/logout` for the staff actor with no facility, which
    `AuditService.assertActorFacility` refuses.
  - Nothing is ended. The frontend does not treat a 503 as a mismatch.
  - See [open questions](./OPEN-QUESTIONS.md), "Refused staff cookie sign-out
    answers 503".
- **OCR-A11Y-01 (high).** Each OCR step removed the control that ran it, so
  focus fell to the page and nothing said whether the step worked.
  - After create, retry, validate or reject, confirm and publish, once the job
    and its evidence have been read again, focus moves to where the work
    continues: the source patient confirmation, the review and publication
    history, or Job status.
  - A status region mounted throughout says what was recorded, naming the next
    step only when it is shown.
  - A refused request keeps its message and values, and gives focus back to its
    control once that control is enabled again. A refused retry is reported in
    the retry form.
  - A field refused before sending shows its error at the field, tied to it,
    and takes focus. This also fixes OCR-A11Y-02 (medium).
  - The provider workspace moves focus to a new page's heading when a page
    change takes away the control the user was on: Back, Forward, or a
    document's Extract with OCR (`staff/pageFocus.ts`; since moved to
    `src/pageFocus.ts`, shared by both portals).
  - Tests: `OcrFocus.test.tsx` (31; 21 of the first 26 fail on `main`, and the
    five added after review fail before their fix; four refused-request cases
    need a real browser, because jsdom keeps focus on a disabled control).
- **PEHR-02 (high).** The "Working at" list switched facility as soon as its
  value changed, so one arrow key on a closed list closed the open patient.
  - Choosing a facility now only proposes it. A question names the current and
    proposed facilities, and that the open patient record will close.
  - Switch facility confirms it, with the same `POST /api/v1/auth/facility`.
    Cancel keeps the current facility and returns focus to the list.
  - The confirm button stays enabled while the switch runs, so focus stays on
    it. After the switch, focus moves to the overview's heading.
  - A proposal is dropped when the account or its facility changes (refresh,
    another tab, lock, next session).
  - Backend dependency: the choice is not kept across a reload. `/auth/session`
    resolves the primary facility, else the first by name (see open questions).
  - Tests: `FacilitySwitch.test.tsx` (9; 8 fail on `main`). The 14 switches in
    `SessionEnd.test.tsx` now choose and confirm, with unchanged assertions.
- **PEHR-03 (high).** A Health ID in the wrong format disabled both access
  buttons silently.
  - The format check is unchanged (HID_PATTERN, as hid-system's DTOs) and runs
    when either form is sent.
  - A hint states the format, and an empty or mistyped Health ID is reported at
    the field: marked invalid, tied to the message, focused, nothing sent.
  - The message is also an alert, new for each refusal, because Enter in the
    focused field does not move focus.
  - Tests: `PatientHealthIdField.test.tsx` (9; 6 of the first 8 fail on
    `main`, and the added one fails before its fix).
- **PEHR-11 (low)** is covered by the same page-change focus.
  - Opening a patient moves focus to the clinical record's heading, and a
    facility switch from the overview to its heading.
  - Tests: `staff/PageFocus.test.tsx` (4; 2 of the first 3 fail on `main`, and
    the added one fails before its fix).
- **Recovery and hosting.**
  - Checked in headless Chromium with the API mocked. On the six staff product
    and admin hosts, in production and staging, provider sign-in links to
    `/provider/recover` on www or staging. Opening `/provider/recover` there
    directly shows the notice and that link, not a form, and sends no request.
    A crafted `returnTo` or `next` never appears in a link. www and staging
    show the form, and the admin host keeps its platform recovery form.
  - The links are not live. At hid-system `522fb2e`, `www` and `staging` are
    served by the `hid-web` worker with hid-system's own `apps/web`, which has
    no `/provider/recover`: its catch-all redirects to `/`, and its staff reset
    is on `/hospital/auth`. Each product host is served by its own hid-system
    app, and Health-id has no deployment configuration.
  - The links work once this portal serves the product hosts and www (or at
    least `/provider/recover` there). D-Eminence/hid-system#41 (open) adds that
    fixed route to hid-system's `apps/web`, so they also work with today's
    hosting once it is released. Nothing was deployed and no DNS or hosting
    setting was changed.
- **Launch readiness, by workflow and level of evidence:**
  - Patient (enrollment, sign-in, records, access, sign-out): component tests.
    Headless Chromium, with the API mocked, only rendered the sign-in,
    enrollment (to its code step), recovery, records, access and settings
    screens at 320 to 1280px (layout and focus visibility), and checked the
    refresh header and a refused refresh on `/settings`. No patient workflow,
    sign-out included, was driven in a browser. The cookie refresh and sign-out
    contract is checked against a local Identity through Health-id's client,
    not through the patient screens. Not verified in staging or production.
  - Provider (sign-in, patient access, clinical record, facility switch,
    sign-out, recovery): component tests. Driven in headless Chromium with the
    API mocked: patient access (the Health ID field), the facility switch from
    the clinical record and from Patient access, the OCR steps, a sign-out
    refused as a mismatch, and the recovery links. Sign-in was not submitted
    in a browser. The local Identity run covers staff sign-in, refresh and
    sign-out through the client. Product-host recovery and sign-in await the
    hosting above. Not verified in staging or production.
  - Migrate/OCR: code level and headless Chromium with the API mocked only. No
    local OCR service was run, since extraction needs Textract. Migrate project
    and bulk work has no backend contract (`MigrateGap`). Not verified in
    staging or production.
- **Review.** An adversarial review, with each finding put to a second
  reviewer to refute, confirmed nine findings and refuted one. Session security
  had none: it also checked two real tabs with Web Locks and BroadcastChannel.
  The fixes are in their own commit, with tests that fail before it:
  - Major: after a refused request, focus went back to the submit control even
    when the user had gone to another field while it ran. Their typing was cut
    short, and a space then pressed the button, so a review or confirmation
    could be recorded with a cut-short reason. Focus now goes back only when it
    was lost.
  - A late step move took focus from a field the user had gone to, and a later
    lookup could bring back an old message. The move now leaves the user's
    focus alone, and a lookup or Document ID edit cancels it.
  - A step or a page change during a workspace lock lost its focus move. Both
    now wait for the workspace to open.
  - The Health ID error from Enter in the field was not announced. It is now an
    alert.
  - A switch from a page other than the overview briefly focused the old
    page's heading. It no longer does.
  - Docs: the facility a reload shows (the primary, else the first by name),
    and two claims of browser checks that had not been run. Both checks were
    added and pass.
  - Pre-existing, recorded in open questions: a publication that failed in its
    owning service cannot be retried from the portal.
- **Verification:**
  - `npm test`: 1007 tests passed.
  - `typecheck`, the patient app's `tsc --noEmit`, `lint`, `audit:boundaries`
    and `git diff --check` all passed.
  - Both builds passed. The public site was built in the main checkout at
    `8b56680`, before the review fixes, which change no file it uses;
    Turbopack does not build from this worktree's linked dependencies.
  - Headless Chromium on the built portal, with the API mocked, passed 39 of
    39 checks:
    - the headers;
    - by keyboard, each OCR step (find, create, validate, reject, confirm,
      publish, retry) and each refusal (find, create, review, confirm,
      publish, retry);
    - typing elsewhere during a refused request or a late step;
    - Back to OCR;
    - ArrowDown and the switch, from the clinical record and from Patient
      access;
    - the Health ID field and its alert;
    - the recovery links on 14 hosts.
  - The width matrix from the first batch showed no overflow at 320 to 1280px
    on its 55 screen and width pairs, and no focus stop hidden when tabbing
    backwards. The new question, Health ID error and OCR field error fit at
    320, 360 and 390px.
  - No other browser, assistive technology, device, staging or production run.
    This is not a claim of WCAG conformance.
- Remaining confirmed findings, by audit id, most severe first (36):
  - High: none.
  - Medium:
    - PA-07, OCR-A11Y-05, PEHR-08: input borders 1.28:1.
    - A11Y-BR-05, OCR-A11Y-03, PEHR-07, A11Y-BR-06: success and warning badges
      and text below 4.5:1.
    - PEHR-06: provider links look like plain text.
    - PR-03: patient actions drop focus to the page.
    - PA-02, PA-03, PA-04, A11Y-BR-04: focus after a step change in enrollment
      and recovery.
    - PA-05, PEHR-04: errors not tied to their fields.
    - PEHR-05: one page title for every provider page.
  - Low:
    - A11Y-BR-07, PEHR-12: faint small text.
    - OCR-A11Y-08, PA-08: placeholder contrast.
    - PEHR-09, A11Y-BR-08: two h1 headings on the clinical record.
    - OCR-A11Y-09, PEHR-13: states with no h1 or main landmark.
    - OCR-A11Y-06: Patient ID required only visually.
    - PEHR-10: tab roles without tab panels.
    - PEHR-14: Field hint and error ids never referenced.
    - PA-06, PR-08: field errors for NIN, code and password.
    - PA-10: 'Request another code' clears the contact.
    - PA-11: the Google button's disabled state.
    - PA-12, PR-06: page titles.
    - PR-04, PR-05: focus after 'Try again' and 'Revoke access'.
    - PR-07: the Access PIN field does not say 4 to 8 digits.
- **Second review, before publication.** A second adversarial review of the
  whole branch (session security, the focus fixes, the facility switch, the
  docs), each finding put to a second reviewer to refute, confirmed eight
  findings, all minor or nits, and refuted one. Session security again had
  none. Fixed, with tests that fail before the fix (six):
  - A refused OCR step answered while the workspace was locked never got focus
    back: the session check's heading counted as the user's own choice. The
    focus request now waits until the workspace opens, and is used once.
  - A facility switch made on the overview had neither the lock wait nor the
    user-focus guard: answered while locked it left focus on the page, and it
    took focus from a link the user had moved to. It now waits for the
    workspace and leaves the user's focus alone.
  - An unconfirmed facility stayed in the "Working at" list on every page,
    while every request still went to the facility in use. Opening another page
    now discards it, as Cancel does.
  - A Health ID refused from a button was spoken twice: focus moved to the
    field described by the message, which was also a new alert. It is an alert
    only when focus stays in the field (Enter).
  - Docs: the launch-readiness evidence above now says what was run in a
    browser; the OCR publication retry is folded into the existing open
    question with the correct backend codes; the facility a session read
    returns with `X-Facility-ID` is stated. The Document ID edit that cancels a
    pending step now has its own test (it fails at `b223151`).
- **Backend dependencies, as of this publication:**
  - hid-system #39 (on `main` `522fb2e`, not deployed): `X-HID-Client`. This
    branch works with earlier Identity builds on the same origin, which ignore
    the header.
  - D-Eminence/hid-system#42 (open): refused session-route requests answer
    their 400, 401 or 403 and are audited, instead of 503. The portals already
    handle those answers and never read a 503 as a mismatch.
  - D-Eminence/hid-system#41 (open): `/provider/recover` on hid-system's
    `apps/web`.
  - Facility kept across reloads: no backend contract yet; see
    [open questions](./OPEN-QUESTIONS.md), "Facility selection after reload".

## 2026-10-12: enrollment and password recovery, one step at a time (accessibility audit, third batch)

Eight findings from the second batch's list of 36, in the patient and provider
sign-up and recovery forms: PA-02, PA-03, PA-04 and A11Y-BR-04 (focus after a
step change), PA-05 (the password mismatch), PA-06 (field errors for the NIN,
code and password), PA-10 (the contact cleared for another code) and PA-12
(page titles). The forms are `/enroll`, `/recover`, `/provider/recover` (and
`/admin/recover`, the same component).

- **Focus after each step.** Each step replaced the form before it and the
  submit button was disabled while it ran, so focus fell to the page after every
  step and after every refusal. `useStepFocus` (`apps/patient-web/src/authSteps.ts`)
  now moves it, once the new step is on screen, to that step's field: the NIN,
  contact, code or password. At the end it moves to the confirmation heading
  ("Your Health ID is ready.", "Password reset complete."). After a refused step
  it goes back to the field. "Start again" (provider recovery) and "Request
  another code or change contact" (enrollment) move it too. Focus the person has
  moved elsewhere while a step runs, including another field of the same form,
  stays where it is. Opening the page, or resuming an enrollment already under
  way, moves nothing.
- **Field errors.** A refusal about the step's field is now tied to it: the field
  is marked `aria-invalid` and described by the error as well as its hint. That
  covers a value refused as malformed or wrong (`400`, `422`, such as
  `NIN_NOT_VERIFIED`, `OTP_INVALID` and `PASSWORD_INVALID`), a wrong or expired
  recovery code on the code step (`403 OTP_INVALID_OR_EXPIRED`), and a contact
  already used by a Health ID (`409 CONTACT_ALREADY_REGISTERED`). On the
  password step the same `403` means the verification ran out, so the password
  field stays valid. A missing security check (`400 TURNSTILE_REQUIRED`), a
  request key refused (`400 IDEMPOTENCY_KEY_INVALID`), rate limits and outages
  leave the field valid too. The error shows at the top of the form. It is an
  alert when it is not about the field, or when the step was sent with Enter in
  the field; sent from the button, focus moves to the field, whose description
  says it, so it is not also an alert (it would be spoken twice).
- **Password mismatch (provider and platform recovery).** "Passwords do not
  match." is now in a polite live region, announced once when it appears, and
  the confirm field is marked invalid and described by it. It appears once the
  confirmation differs from the password, not while it is still being typed and
  agrees so far.
- **Another code.** "Request another code or change contact" comes back to the
  contact just used, filled in, instead of an empty field. It cannot be used
  while a code is being checked.
- **Page titles.** Sign-in, enrollment and recovery name the tab ("Sign in ·
  Health ID", "Get your Health ID · Health ID", "Reset your password · Health ID",
  and "… · Health ID Provider" or "… Platform"), and give the earlier title back
  when they close. Patient portal pages and provider pages keep one title
  (PR-06, PEHR-05 below). (Since changed: every patient and provider page now
  names its tab; see the 2026-10-12 readiness series.)
- No request, contract or backend change. The Turnstile, the challenge and the
  verification token are handled as before.
- **Tests:** `apps/patient-web/src/__tests__/AuthStepFocus.test.tsx`, 21 cases.
  Each step is submitted with focus on its button, as a keyboard user does,
  unless the case is about Enter in the field. 11 of the first 13 fail against
  the forms before this change; the other two guard what must not change (focus
  moved elsewhere is kept; opening at a resumed stage moves nothing). The review
  below added 8: 6 fail on the reviewed commit (`aa2602a`), 1 more there was
  updated, and two guard that opening `/recover` and `/provider/recover` moves
  nothing.
- **Review.** An independent review found no blocker. Fixed: a verification that
  ran out on the password step marked the password invalid (major); focus was
  taken back from another field of the same form; a field error from the button
  was spoken twice; the security-check and request-key 400s counted as field
  errors and `CONTACT_ALREADY_REGISTERED` did not; the mismatch showed on the
  first keystroke; "Request another code" worked during a check; two test gaps.
- **Browser check:** headless Chromium against the built portal with the API
  mocked, at 390px, every step submitted from the keyboard, 19 of 19 checks:
  - each step's focus, including Chromium's own blur of the disabled button;
  - the invalid state and description after a wrong code and a refused NIN;
  - the mismatch live region;
  - the contact kept for another code;
  - the titles.
  No other browser, assistive technology or device. This is not a claim of WCAG
  conformance.
- **Remaining confirmed findings (28), by audit id, most severe first** (since
  changed: all 28 are fixed in source by the 2026-10-12 readiness series):
  - Medium:
    - PA-07, OCR-A11Y-05, PEHR-08: input borders 1.28:1.
    - A11Y-BR-05, OCR-A11Y-03, PEHR-07, A11Y-BR-06: success and warning badges
      and text below 4.5:1.
    - PEHR-06: provider links look like plain text.
    - PR-03: patient actions drop focus to the page.
    - PEHR-04: provider field errors not tied to their fields.
    - PEHR-05: one page title for every provider page.
  - Low:
    - A11Y-BR-07, PEHR-12: faint small text.
    - OCR-A11Y-08, PA-08: placeholder contrast.
    - PEHR-09, A11Y-BR-08: two h1 headings on the clinical record.
    - OCR-A11Y-09, PEHR-13: states with no h1 or main landmark.
    - OCR-A11Y-06: Patient ID required only visually.
    - PEHR-10: tab roles without tab panels.
    - PEHR-14: Field hint and error ids never referenced.
    - PR-08: the portal's NIN error.
    - PA-11: the Google button's disabled state.
    - PR-06: patient portal page titles.
    - PR-04, PR-05: focus after 'Try again' and 'Revoke access'.
    - PR-07: the Access PIN field does not say 4 to 8 digits.

## 2026-10-12: backend dependencies merged in hid-system (docs only)

No portal code change. The hid-system fixes this portal depends on are merged
into hid-system `main` (`6b49a06`). None is released or deployed, and no
staging or live run covers them; the next action for each is a hid-system
release.

- **D-Eminence/hid-system#42** (merged at `e4295d0`): a refused request on an
  Identity session route (sign-out, facility selection, session read, service
  session, Google link) answers its own 400, 401 or 403 and is audited as its
  `auth.*` session event, instead of `503`. The portals already handle those
  answers, and neither reads a `503` as a session mismatch.
- **D-Eminence/hid-system#46** (merged at `6b49a06`): EHR and OCR answer a
  staff refusal made before a facility is bound (`400 FACILITY_REQUIRED`,
  `403 FACILITY_ACCESS_DENIED`, and EHR's runtime-control refusals) with its
  own status, and audit it, instead of `503`. A database fault in EHR's
  runtime-control check answers `503 PLATFORM_CONTROL_UNAVAILABLE` instead of
  `401`, so the portal no longer reads it as a signed-out session.
- **D-Eminence/hid-system#41** (merged at `63201b1`): hid-system's `apps/web`,
  which serves `www` and `staging` today, has the fixed `/provider/recover`
  route that the product-host recovery links point to.
- **Still open: D-Eminence/hid-system#47** (ADR-046): Identity keeps the
  facility a staff sign-in chose across reload and refresh. Its migration was
  renumbered from 0079 to 0080 when hid-system #45 took 0079. It is up to date
  with `main` and its local checks pass, including the PostgreSQL verifier with
  #42's audit interceptor registered. It waits on the backend owner's release
  decision and deploy order (0080 and the role bootstrap before that Identity
  takes traffic). D-Eminence/Health-id#42 (draft) reads its
  `facilitySelection` and waits on it and on the product decision of when to
  ask. (Since changed: Health-id #42 merged into `main` before hid-system#47,
  since it works without the field; see the 2026-10-12 readiness series.)
- **Backend follow-ups found and not fixed:** patient-only routes
  (`GET /identity/me`, EHR `GET /ehr/me/records`) answer `503` to a staff
  sign-in instead of `403 PATIENT_SESSION_REQUIRED`; Identity's own
  runtime-control check can answer `401` on a database fault; and the audit
  rows for these refusals do not record the refusal code. See
  [open questions](./OPEN-QUESTIONS.md).

## 2026-10-12: the working facility across reloads

- **Backend contract (D-Eminence/hid-system#47, open, not merged).**
  `POST /auth/facility` checked the membership and audited the choice but
  stored nothing, so a reload moved a provider back to the primary facility.
  #47 (ADR-046, migration 0080) keeps the
  choice per sign-in and reports `facilitySelection` on staff session reads,
  refresh and sign-in: `selected`, `default` (none chosen) or `reselect` (the
  facility chosen is no longer one of the actor's active facilities, so the
  default is reported). The choice authorizes nothing: `X-Facility-ID` is still
  checked on every request. It is up to date with hid-system `main` `6b49a06`
  (#41, #42 and #46 merged), which carries #34's 0078 and #45's 0079 (the patient PIN actor window); #47's
  migration was renumbered from 0079 to 0080 when #45 merged. 0080 and the
  role bootstrap must be applied before that
  Identity takes traffic: without the table, staff session reads and refresh
  answer 503 (a refresh keeps its rotation), and no provider page loads. A
  failed selection read is a 503, never a facility the user did not choose;
  the portal shows its "Session unavailable" state with Try again.
- **Portal (`apps/patient-web/src/staff`).** The staff session type reads the
  optional field (`facilityChoiceNeeded` in `facilitySelection.ts`). While the facility is
  unresolved, `reselect`, or `default` for someone with more than one
  facility, the shell opens no page, sends no page request and hides "Working
  at"; it asks "Where are you working?" with the person's facilities as
  options, none preselected. Continue sends the same `POST /auth/facility` as a
  switch; a refusal (`403 FACILITY_ACCESS_DENIED` when the membership ended
  meanwhile, `400`) is shown and the question stays. After the choice the page
  asked for opens, its requests name that facility, and focus moves to its
  heading. With `selected`, a reload keeps the facility chosen. An Identity
  without the field (today's) behaves as before. Nothing about the facility is
  kept in browser storage. The choice belongs to the sign-in, so a session
  read can report another tab's later choice; a tab adopts a session only on
  load, sign-in or its own choice, so a refresh or session check never moves
  it to another facility.
- **Decision left open (product):** the portal asks at every sign-in when the
  person has more than one facility, since otherwise the server's default would
  be used without their choosing it. Asking only on `reselect` is the
  alternative.
- **Tests:** `apps/patient-web/src/staff/FacilityChoice.test.tsx`, 12 cases:
  reselect on reload (no page, no request, nothing preselected; then the
  chosen facility on every request and focus on the heading), reselect with one
  facility left after a membership ended, a choice refused as `403` and as
  `400`, Continue with nothing chosen, a page opened by its address, `default`
  with two facilities and with one, `selected` on reload, no field, a later
  switch, and a refresh that reports another tab's choice. 7 fail before the
  change; the other 5 guard what must not change.
- **Since changed, before #42 merged** (see the 2026-10-12 readiness series):
  the whole sidebar, not only "Working at", is left out while the portal asks;
  any `facilitySelection` value it does not know asks too, with `null` or no
  field as before; a refresh or session check never moves a tab to another
  facility, and when it finds the tab's own facility gone, the tab closes the
  open page and patient, cancels requests still naming it, and asks again,
  with or without the field; and `FacilityChoice.test.tsx` had 40 cases when
  #42 merged (41 in the final tree).

## 2026-10-12: readiness series (visual system, facility chooser, provider clinical, OCR and Outreach, patient portal, admin and public)

An audit of Health-id `main` at `c880421` against hid-system `main` at
`6b49a06` (read-only) recorded 340 findings: 91 frontend-actionable, 113
backend, 16 infrastructure, 32 product decisions, 41 stale doc statements, 43
already resolved and 4 not defects. A second reviewer confirmed 290, refuted 2
and left 1 uncertain (47 needed no verdict). The frontend findings were fixed
in six PRs, all merged into Health-id `main` (`0eda90f`); the backend,
infrastructure and product items went to the hid-system owner as the
[backend hand-off](./BACKEND_OWNER_HANDOFF.md); this entry's docs PR records
both. hid-system was not changed.

- **#44, visual system (`claude/a11y-visual-system`, merged).**
  - Tokens (`packages/ui/src/tokens.css`): `--color-line-control` `#898989` for
    form-control boundaries (3.50:1 on white, 3.29 on `surface-sunk`, 3.24 on
    `surface-tint`; was `#e3e3e3`, 1.28:1); `--color-positive-ink` `#007a39`
    and `--color-caution-ink` `#8f5f00` for status text (Badge success 4.89:1
    and warning 5.06:1 on their tints over white, at least 4.52:1 over the
    other light surfaces a badge sits on; `.staff-success` 5.46:1);
    `--color-faint` `#7b7b7b` to `#6f6f6f` (5.02:1 on white down to 4.53:1 on
    `surface-hover`), also used for patient and admin placeholders. The dark
    palette has the new tokens; the unused `--color-soft` is gone.
  - Shared `Input`, `Select` and `Textarea` show a focus outline, brand or
    critical, since an invalid control is red at rest. A `Field` gives its
    error, otherwise its hint, to its control as `aria-describedby`, and an
    error sets `aria-invalid` and the critical border. The controls moved to
    the `'use client'` module `Field.tsx`, because a context in
    `primitives.tsx` fails `next build`.
  - Provider links are underlined in the brand colour; workspace modules are
    cards; section headings, toolbars and details have rules.
  - Public site: the demo dialog's and `/about`'s own controls use
    `line-control`; the search shortcut hint is 6.43:1; a refused demo service
    or notes field is marked invalid. Commit `d5e0aa2` says it fixed the
    `/provider/apply` application form; that form was never rendered, the
    change was reverted (`01475ba`), and #48 (admin and public) deletes it.
  - Fixes PA-07, PA-08, PEHR-06, PEHR-07, PEHR-08, PEHR-12, PEHR-14,
    OCR-A11Y-03, OCR-A11Y-05, OCR-A11Y-08, A11Y-BR-05, A11Y-BR-06 and
    A11Y-BR-07. Tests: `ColourContrast.test.tsx` (both apps),
    `StaffLinkStyles.test.ts`, `FieldDescription.test.tsx`. Failing first, per
    the batch record: 44 of the first 48 cases in the portal's
    `ColourContrast.test.tsx` failed on `main`, and its 9 later link-contrast
    cases failed without the link rules; 8 `StaffLinkStyles.test.ts` cases
    failed on `main`; and 9 checks across `FieldDescription.test.tsx`, the
    Outreach hint test in `Operations.test.tsx` and the registry-hint assertion
    in `ProviderCompletionForm.test.tsx` failed on `main`.
- **#42, facility chooser (`claude/facility-selection`, merged).** While the
  facility is unresolved (`reselect`, `default` with more than one facility,
  or a `facilitySelection` value the portal does not know) no page and no
  sidebar show, and the question offers the person's facilities with nothing
  preselected; it takes focus once the workspace opens, holds its options
  while the choice saves, and words a `403 FACILITY_ACCESS_DENIED` as "You are
  no longer active at" the facility's name. Without the field (hid-system `main` today)
  load and sign-in are as before. With or without it, a refresh or session
  check that finds the tab's facility gone closes the open page and patient,
  cancels protected requests still naming it (any header case), and asks
  again. It merged before hid-system#47 for that reason. Tests:
  `FacilityChoice.test.tsx` (40 cases at #42's head `336d1e7` and 41 in the
  final tree, one added in #45; 27 of the first 34 fail on `c880421`),
  `staff/session.test.ts` (6 cases, 3 of them added by #42),
  `NarrowLayout.test.ts`.
- **#45, provider clinical (`claude/provider-clinical-readiness`, merged).**
  - Emergency summary: the sections EHR returns beyond encounters and notes
    (diagnoses, prescriptions, lab requests, documents) show only with each
    one's read permission, current entries first, with a truncation notice
    per section; documents are listed, never opened; vitals are left out
    because EHR sends them uncorrected; prescription dates show as calendar
    days. Emergency access and the PIN are offered only when the role can then
    open the record, Close my grant only with `identity.consent.write`, and a
    PIN typed with spaces is read as Identity reads it.
  - Safety warnings (hand-off A1, A3): an encounter's status form says its
    orders are not cancelled and Pharmacy and the Laboratory are not told; an
    active or on-hold prescription's status form says Pharmacy is not told and
    may still dispense the version it was sent; the lab-request form says a
    draft is never sent to the Laboratory. These warnings hold for every
    released hid-system build; see "hid-system `main` moved on" below for what
    its `main` has since merged. (Since changed: the hid-system alignment PR, Health-id #49,
    rewords the prescription and lab-request warnings and offers activation to
    a role that may send to Lab; see the 2026-10-13 entry.)
  - Pharmacy's dispensing card shows route and instructions (PHARM-01). The
    Lab and Pharmacy lists say, at 200 items, that newer ones cannot be
    reached (A2). EHR forms mirror the DTO limits and name refused fields
    (EHR-FORMS-01). Document links must be `https` before an upload or
    download opens them (SEC-SIGNED-URL-SCHEME), and sizes sent as text are
    read as numbers (EHR-DOCS-01).
  - Accessibility: PEHR-04, PEHR-05, PEHR-09 with A11Y-BR-08, PEHR-10,
    PEHR-13, NEW-PEHR-ACTION-FOCUS (the provider counterpart of OCR-A11Y-01
    and PR-03), NEW-PEHR-DETAIL-RUNON and NEW-LAB-HISTORY-EXPANDED. Refresh
    buttons keep focus while their read runs.
  - Tests: `EmergencySummary`, `PatientAccess`, `ClinicalNotes`,
    `Prescriptions`, `ClinicalDocuments`, `RefreshFocus`,
    `FieldProblemsPerForm` and `OperationsActionFocus`.
- **#46, OCR and Outreach (`claude/ocr-outreach-readiness`, merged).**
  - OCR publication keeps one Idempotency-Key per request in page memory
    (never browser storage), reads the history again after any refusal, and
    offers Retry publication with the same key after OCR's 15 s wait, or to
    resume a pending or processing publication; a publication names what it
    made, and imported Lab or Pharmacy evidence is read on request (OCR-02,
    OCR-04, GAP-L86, GAP-L87). OCR IDs are checked as UUIDs at their fields.
  - Outreach campaigns are read-only, saying campaign management is not yet
    available, because Identity refuses `outreach.campaign.write` (ADR-045;
    OUTREACH-01, GAP-L93). A registration case is resent with the same
    `localCommandId` and temporary ID, its fields checked after trimming
    (OUTREACH-02, GAP-L94).
  - Accessibility: OCR-A11Y-06, OCR-A11Y-09 (OCR and workspace state screens,
    the platform console's session screens included, are main landmarks;
    OCR's and the provider workspace's have an h1), NEW-OCR-CREATE-DISABLED,
    NEW-OCR-RAWTEXT-SCROLL, NEW-OCR-REVIEW-HINT and NEW-PEHR-REQUIRED-MISMATCH.
    A field refused from Enter in that field is announced as an alert.
  - Tests: `OcrPublication`, `OcrFields`, `Outreach`, `OcrConfirmation`,
    `OcrStateScreens`, `ocrOutreachApi`.
- **#47, patient portal (`claude/patient-portal-readiness`, merged).**
  - Overview, records (every vital the aggregate returns, with units; EHR
    returns no vitals to a patient session, so none shows, see open
    questions),
    notifications in words, the Access PIN's rules, and the NIN's 11 digits
    stated and tied to their fields. Every page names its tab. Focus after
    actions, Try again and page changes reaches what loaded; success notices
    are status regions mounted once; repeated buttons name their item.
  - The patient's own access decisions send no `X-Purpose-Of-Use`
    (PW-PATIENT-PURPOSE-HEADER). A provider's sign-in in the shared cookies
    leaves the portal signed out, not in error (PW-STAFF-SESSION-IN-PATIENT-PORTAL).
    Each tab is bound to the patient it shows (SEC-PATIENT-XTAB): it listens
    on `hid-session-change`, re-checks after a minute away or an announcement,
    restores only its own patient, and blames another tab only with evidence.
    `@hid/http` gained `RequestSpec.reportUnauthorized` so session questions
    judge their own 401.
  - Accessibility: PR-03, PR-04, PR-05, PR-06, PR-07, PR-08, PA-11,
    NEW-PORTAL-STATUS-NOTICES, NEW-ENROLL-NIN-FORMAT,
    NEW-PATIENT-LINK-PAGE-FOCUS, NEW-PATIENT-STATE-NO-H1,
    NEW-UNSTATED-INPUT-RULES and NEW-AMBIGUOUS-ACTION-NAMES. Its verifier
    narrowed NEW-PATIENT-STATE-NO-H1 to the session check; the wrong-portal
    and not-permitted screens cannot be reached from the patient session and
    are unchanged.
  - `staff/pageFocus.ts` moved to `src/pageFocus.ts`, shared by both portals;
    `ItemName` is in `src/ItemName.tsx`.
- **#48, admin and public (`claude/admin-public-readiness`, merged).**
  - Public site: the demo role is held to 2 to 120 characters and focus goes
    to the first field to correct; the pricing parser leaves out a product the
    site does not present and still refuses a malformed row
    (PUB-PRICING-FAIL-CLOSED); the completion form checks the DTO's minimums
    and shows only the refusals hid-system words for the applicant
    (PUB-FORM-VALIDATION-DRIFT); the unused `ProviderApplicationForm` is
    removed and the portal's enrollment screen has a component test.
  - Console: the workspace is bound to the administrator who opened it
    (SEC-ADMIN-XTAB): a refresh for another administrator ends it, admin tabs
    announce on `hid-admin-session-change` as soon as the cookies change and
    re-check after 60 s away or a back/forward-cache restore, sign-out first
    asks whose session the cookies carry, and a closed workspace restores no
    session. `IDEMPOTENCY_KEY_REQUIRED` is mapped (ADMIN-IDEMPOTENCY-CODE).
    Controls and pricing writes have component tests; the admin suite is
    deterministic, and a "Load more" page clicked early is no longer dropped.
  - Build: the staging product and admin hosts open their workspaces, and the
    Vite dev and preview servers answer them; the portal build refuses a
    secret-like public variable (SEC-VITE-ENV-BUILD-GUARD) and reads each
    public variable by name, never the env object whole; it publishes no
    source maps (SEC-PUBLIC-SOURCEMAPS).
- **Accessibility outcome.** All 28 confirmed findings left after the third
  batch are fixed in source: 13 by #44, 6 by #45, 2 by #46 and 7 by #47
  (patient portal). So are the 13 NEW-* findings the audit added: 6 by #47,
  3 by #45 and 4 by #46. Remaining confirmed findings: 0.
  Checked for this entry against the combined tree (`9bff952`): the token
  values, the link and Field rules, a title for every patient and provider
  page, one h1 on the clinical record with a working tab set, a main landmark
  and h1 on each OCR and provider state screen and on the patient session
  check, the stated input rules, the Google button's disabled state and the
  OCR fields. Contrast is computed from the source token values (WCAG 2
  relative luminance), and the rest is checked in jsdom component tests. No
  browser, screen reader or other assistive technology was run in this
  series; this is not a claim of WCAG conformance. Residuals that are not
  audit findings (the console's session check has a main landmark but no h1,
  four provider layout classes without a rule, OCR step buttons using native
  `disabled`, a danger badge on tinted surfaces) are in
  [open questions](./OPEN-QUESTIONS.md).
- **Evidence.** Each branch ran `audit:boundaries`, `typecheck`, `lint`,
  `npm test` and the portal build on its final head:
  - #44 at `2f79377`: 87 files, 1157 tests. Its public-site Turbopack build
    could not run in the worktree (linked `node_modules`); the webpack build
    of the same tree passed.
  - #42 at `336d1e7`: 84 files, 1079 tests.
  - #45 at `cd55b33`: 102 files, 1231 tests.
  - #46 at `a29c252`: 89 files, 1113 tests; the public-site build passed at
    `2765940`, since the branch changes `packages/ui`.
  - #47 (patient portal) at `292aee7`: 1152 tests; 12 of 13 full-suite runs
    passed. The one failure captured was an admin list test under load, in
    code this PR does not touch, not checked against its base.
  - #48 (admin and public) at `88435bd`: 87 files, 1110 tests; both builds
    pass, the portal's `dist` holds no `.map` file, a build with
    `VITE_HID_STRIPE_SECRET=x` stops naming the key, and an unused variable is
    not inlined.
  - Combined tree `9bff952`, all six PRs joined by three integration merges
    whose conflicts kept both sides' behaviour: `audit:boundaries`,
    `typecheck`, `lint`, 130 files and 1684 tests, and both builds pass.
  - The counts above are for the tested heads. #46 merged at `c84a6ee`
    (22:00:55Z, `56ab31a`), #47 at `699f37d` (22:05:17Z, `d478c21`) and #48
    at `e675870` (22:11:41Z, `0eda90f`). Each merged head adds only merge
    commits (of `main` or of the other readiness branches) to the head tested,
    and `699f37d` also drops a trailing blank line. Health-id `main` at
    `0eda90f` differs from the combined tree `9bff952` only by that blank
    line in `PortalFocus.test.tsx`.
  - Each batch reports a failing-first test for each behaviour change, and an
    adversarial review of its PR; neither was re-checked for this entry. The
    review text the provider and facility batches received was cut off
    part-way, so any finding after the cut was not seen.
- **Backend dependencies** ([hand-off](./BACKEND_OWNER_HANDOFF.md) ids): the
  warnings and the cap notice stand in for A1, A3 and A2; the emergency summary
  waits on A11 and on decisions E1 and then B1; OCR resume on B5, OCR's purpose
  on E3 and B4; Outreach writes on E5 and B10; Lab and Pharmacy queues on E2
  and B2; onboarded organizations on E4 and B3; the facility chooser on C1 and
  E7 (hid-system#47, open; its migration 0080 must be renumbered, since
  hid-system `main` gave 0080 to hid-system#48); everything merged on
  hid-system `main` but unreleased (#31, #33 to #46, #48 to #53 and #55 to
  #62) on C2; hosting, Turnstile hosts, staging and secrets on D1 to D4.
  Items found after the hand-off was written are in open questions, "Found
  during the readiness series".
- **hid-system `main` moved on.** Between 14:39Z and 19:09Z, before this entry
  was written, hid-system `main` went from `6b49a06` to `bbc6e89`
  (hid-system#48 to #53 and #55 to #62); none is released. Among them: #48
  refuses a dispense of a prescription EHR has since changed (A1); #49 maps
  the platform MFA key in CDK (D4); #52 withholds emergency summary categories
  the reader may not read and reports per-section limits (A11, except
  corrected vitals); #55 answers recovery starts alike (A13); #56 sends an
  activated draft, a resumed hold or an edited active request to Lab (A3, but
  not a cancel or hold after acceptance); #59 lets only the uploader complete
  a document (A15); #60 answers a missing purpose header with
  `400 PURPOSE_OF_USE_REQUIRED` (A14(c)). The portal's warnings stay, since
  they hold for every released build. (Since changed: the hid-system alignment
  PR reads these changes; see the 2026-10-13 entry.) The audit, the hand-off and the rest of
  this entry describe `6b49a06`; open questions and the gap map note these
  changes where they apply.
- **Not verified.** No staging environment exists, so nothing ran against a
  deployed backend, staging or production. No browser or assistive-technology
  run was made in this series (the headless Chromium runs in the earlier
  batches are not repeated). #46, #47 and #48 merged after their counts were
  taken; the counts are from their tested heads and the combined tree.
- **Docs.** New `BACKEND_OWNER_HANDOFF.md`. The gap map, open questions,
  architecture notes and the Stage 2B and Stage 3 reports are brought in line
  with the combined tree and hid-system `6b49a06` (and `bbc6e89` where its
  later merges change a statement), including every statement
  in `docs/` that the audit's 41 doc-only findings named. Outside `docs/` and
  unchanged here: the `c4b5445` baseline comments in
  `packages/contracts/src/registry.ts`, `packages/api/src/services.ts` and
  `apps/patient-web/src/api.ts` (the audit re-checked the registry's Identity,
  admin and commercial routes against `6b49a06`, and each is still served,
  the two gateway health routes by nginx), the #42 pull request description, and
  hid-system's own `INTERFACE_CONTRACT.md`. Earlier entries in this log keep
  their text, with "since changed" notes where they read as current.

## 2026-10-13: hid-system alignment (the portal reads hid-system#48 and #50 to #61)

hid-system `main` moved from `6b49a06` to `bbc6e89` while the readiness series
merged (hid-system#48 to #53 and #55 to #62; none released). Those PRs change
answers the portal reads: the record summaries name what they withhold, EHR
sends a lab request to Lab on activation and resumption and can send one
again, Lab serves released results by EHR order, Pharmacy refuses changed
prescriptions, OCR names workload refusals, and Identity budgets recovery and
enrollment codes. The hid-system alignment PR (`claude/hid-system-alignment`,
Health-id #49: 31 commits on `main` `0eda90f`, final head `e42a0a2`, merged as
`cf32087`) makes the portal read each
change, and still handle the answer of a build without it. hid-system was not
changed.

- **Patient records (hid-system#52).** A section named in `withheld` says "Not
  yet shared with patients in Health ID." instead of having no entries;
  `truncated` and `limits` say when only the most recent are shown; the
  opening line names only the released sections, and none while the record is
  read or after it could not be. Tests: `PatientRecords.test.tsx`,
  `PortalRecords.test.tsx`.
- **Emergency summary (hid-system#52, #51).** A section EHR withheld from a
  role that may read it says it is not included; the truncation notice follows
  `truncated`, and the cap guess applies only to an EHR that reports none; the
  documents note says the listed documents passed the virus scan; the vitals
  note shows only when EHR released vitals; each lab request but a draft offers
  its released results under the emergency purpose. The role's own permission
  still gates each section. Test: `EmergencySummary.test.tsx`.
- **Lab requests (hid-system#56).** For a role holding `lab.work-item.accept`:
  active creation, "Activate and send to Lab", "Resume and send to Lab", and
  Send to Lab (`POST …/lab-work-item`, one key per attempt). Each `labHandoff`
  state is said: `accepted`; `already_accepted` (Lab holds an earlier version,
  so the change is not in Lab); `failed` (send it again, or, for
  `LAB_ORDER_NOT_CURRENT`, check the request, which changed again);
  `not_sent`; and none, from an EHR before hid-system#56 (Lab was not asked,
  or, for a resumption, not told). A create answered
  `409 LAB_HANDOFF_REFUSED` or `502 LAB_HANDOFF_UNCONFIRMED` reloads the list,
  clears the form and its key, and moves focus to the saved request's Send to
  Lab; the request ID in the problem detail is used only for focus, never
  shown, and a 201 with no body reads as an EHR before hid-system#56. Any
  other role creates drafts only, and notes say who can activate, resume or
  send. Hold,
  cancel, completion and entered in error stay unoffered for an active or held
  request. A warning says the list could not be reloaded only when it could
  not, and that it was reloaded only where the request changed under the
  change (Send to Pharmacy likewise). Tests: `LabRequestHandoff.test.tsx`,
  `ClinicalCorrections.test.tsx`, `labHandoffApi.test.ts`, and two registry
  cases in `packages/contracts/src/__tests__/boundaries.test.ts`.
- **Released Lab results (hid-system#51).** "View released results" under each
  lab request but a draft, for `lab.result.released.read`, read only when
  opened or refreshed and never merged with a read in flight, since Lab audits
  each read. Nothing released, no work item the reader can see
  (`404 LAB_WORK_ITEM_NOT_FOUND`), a Lab without the route and a refusal are
  each said. The revision list moved to `staff/labRevisions.tsx`, shared with
  the Laboratory's result history, which now shows when each revision was
  released (`releasedAt`). Tests: `LabReleasedResults.test.tsx`,
  `Laboratory.test.tsx`.
- **Prescriptions and Pharmacy (hid-system#48).** The status-change warning
  and the `409 IDEMPOTENCY_CONFLICT` message say only what holds with or
  without migration 0080: `c182ad8` replaced `8785204`'s wording, which held
  only once 0080 is deployed and dropped "you must contact the pharmacy". Send
  to Pharmacy reads the list again when the prescription changed under it.
  Pharmacy marks work "Not dispensable" after
  `409 PHARMACY_PRESCRIPTION_NOT_DISPENSABLE`, saying the prescription is no
  longer active at the version Pharmacy accepted (`ead16b4`), and its capped
  list says such work stays listed. Tests: `Prescriptions.test.tsx`,
  `Pharmacy.test.tsx`.
- **Documents (hid-system#59).** A document left `initiated` says the upload
  was not completed, that only the person who started it can finish it, and to
  upload the file again. Test: `ClinicalDocuments.test.tsx`.
- **Break-glass (hid-system#58).** `400 INVALID_CONSENT_COMMAND` says emergency
  access may not be enabled for this deployment. `886b7c9` softened
  `8b4928e`'s "is not enabled", since Identity gives that answer for a bad
  duration or reason too. Test: `BreakGlassRefusal.test.tsx`.
- **OCR (hid-system#60).** The three `503 …_SERVICE_AUTH_UNAVAILABLE` answers
  read as a failed connection between Health ID services;
  `OCR_PUBLICATION_IN_PROGRESS` also names "no attempts remain"; the
  publication key names the signed-in account. Test: `OcrPublication.test.tsx`.
- **Recovery (hid-system#55).** After a refused code, what a spent code budget
  does; "Start again for a new code", announced, once `resendAfterSeconds` has
  passed; "Use a different work email" (patient: "email or Health ID") at
  once. `0f3d86e` restored the immediate way back that `817bb92` had held for
  the wait. Tests: `RecoveryCodeBudget.test.tsx`, `AuthStepFocus.test.tsx`.
- **Enrollment (hid-system#50, #61).** A step's `404 ENROLLMENT_NOT_FOUND`, or
  a check that finds no enrollment once the page reached a step, returns to
  the NIN step, to continue with the same NIN and start key; the sign-out note
  says a sign-out ends an enrollment in progress; a refused code adds the
  budget note, cleared for a new code (`88459c7`); `429 ENROLLMENT_RATE_LIMITED`
  at activation says to wait about 15 minutes. Tests: `EnrollmentEnded.test.tsx`,
  `EnrollmentLimits.test.tsx`.
- **Contracts.** `ehr.labRequestLabWorkItem` (`POST`, `ehr.lab-request.write`
  and `lab.work-item.accept`) and `lab.releasedResultsForOrder` (`GET`,
  `lab.result.released.read`) in `packages/contracts/src/registry.ts`; the
  first is added to the staff app's EHR route grants.
- **Review.** A review of `065a1f9` raised 15 items. 12 were fixed in full and
  item 1 for its prescription half; its Lab half is the deploy order below.
  Items 7 (docs) and 8 (squashing two commits) were not done, because that
  batch's rules forbade editing `docs/*.md` and rebasing; item 7 is this
  entry's docs update.
- **Deploy order (open).** "Activate and send to Lab", "Resume and send to Lab"
  and Send to Lab need an EHR with hid-system#56, deployed after the Lab with
  it. Against an older EHR, activation leaves the request active and unsent
  (the page says so) and Send to Lab answers 404. No flag was added: the
  repository has none, and splitting the commits needed a rebase. See
  [open questions](./OPEN-QUESTIONS.md), "Found during the hid-system
  alignment".
- **Evidence.** At `6128d00`, as the batch reports: `audit:boundaries`,
  `typecheck`, `lint`, `npm test` and the portal build pass; the public-site
  build is not reported. `npm test` was re-run for this entry: 137 files, 1781
  tests (1684 in the readiness combined tree). The fix batch reports a test that
  failed first for each behaviour change, and that each of its nine commits
  (`c99154b` to `6128d00`) passes `tsc --noEmit` alone; neither was re-checked
  here. Two earlier commits, `04a847d` and `8b4928e`, fail `tsc` (TS2322 at the
  note panel's `onChanged`), fixed by `065a1f9`; the PR was merged with a merge
  commit, so a bisect across them meets that error. `88459c7`'s message names
  hid-system's `sendContact`; the method is `startContact`. A final focused
  review then checked every clinical-safety sentence against both hid-system
  `bbc6e89` and `6b49a06`; its eight findings (the resume message on an older
  EHR, the notes for a role that cannot send to Lab, refused versus
  unconfirmed handoffs, the other identifier during a recovery wait, an active
  create saved behind an error, untested focus, the Pharmacy message and a 201
  without a body) are fixed in `7b2dfd8` to `e42a0a2`, with 24 tests that
  failed first. At `e42a0a2` every gate passes: 137 files, 1811 tests.
- **Not verified.** Component and API-client tests with the network stubbed;
  no browser, runtime, staging or live hid-system run, and hid-system#48 to #61
  are unreleased. Behind hid-system's gateway as it stands, a create's
  `502 LAB_HANDOFF_UNCONFIRMED` and OCR's `503 …_SERVICE_AUTH_UNAVAILABLE`
  arrive as `503 UPSTREAM_UNAVAILABLE` (hand-off A8, A25), so the portal's
  handling of those codes takes effect only once A8 is fixed.
- **Docs.** `BACKEND_OWNER_HANDOFF.md` is replaced by its refresh to hid-system
  `bbc6e89`: A13 fixed; A1, A3, A5, A11, A14, A15, B6 and D4 partly fixed; new
  A25, B14, D8, D9 and E17 to E20; hid-system#47 must take 0083. Its new header
  lists what Health-id has addressed. The architecture notes, the gap map and
  open questions say what the alignment PR changed and correct what hid-system
  `bbc6e89` made untrue: Pharmacy's refusal of changed prescriptions, the
  summaries' `withheld` and `limits`, the Lab send-again route, released
  results, the new refusal codes and hid-system#47's renumbering.

## 2026-10-13: hid-system#64 and #65 (encounter status closes its records; modules closed at launch)

A read-only watch of hid-system `main` from `bbc6e89` to `b69a6ab` (merge of
hid-system#65) checked hid-system#63, #64, #54 and #65 against Health-id
`main` `82b474e`. None is released. hid-system was not changed. Two of them
made the portal show something untrue, and Health-id #51
(`claude/hid-system-64-65-alignment`) changes only that:

- **hid-system#64 (migration 0084).** Changing an encounter's status now
  closes its records in the same transaction. Cancelling cancels its draft,
  active and on-hold prescriptions and lab requests. Entered in error marks
  those orders, and its notes and diagnoses, entered in error. The encounter
  status form had warned that the change cancels none of its orders, and to
  cancel each one by hand. It now says what the change does, and still says
  that Pharmacy and the Laboratory are not told. EHR answers with the
  encounter alone, so after Cancel or Mark entered in error the records list
  shown is read again. Before, it kept showing the old statuses and offering
  changes that would fail.
- **hid-system#65.** The gateway proxies only Identity and EHR at launch. Every
  Lab, Pharmacy, OCR and Outreach route answers `404 API_ROUTE_NOT_FOUND` with
  no detail, while those modules' read permissions stay seeded, so the
  workspaces still open. They used to say "We could not find what you were
  looking for." next to a Refresh button. Now each says that the module is not
  in service on this deployment and that refreshing will not help. A module's
  own 404 keeps its message.
- **Judged optional, not changed** (open questions, "Found watching hid-system
  after the alignment"):
  - retracting a completed encounter, which hid-system#64 allows and lists as
    a Health-id follow-up;
  - hiding the forms the EHR now refuses with `409 ENCOUNTER_NOT_OPEN`;
  - the `X-Real-IP` that a Health-id Worker must set.
  hid-system#63 and #54 need nothing from the portal.
- **Deploy order.** The new encounter warning is true only against an EHR with
  hid-system#64, so this portal is to be deployed with or after it.
- **Evidence.** Each behaviour change has a test that failed first: 9 tests
  (the three encounter warning cases, two record reloads and four closed
  workspaces). A 404 that a module sends with its own code was already shown
  correctly and still is. An independent review of the PR found nothing
  blocking. Its minor findings were fixed, each first shown failing: one new
  case (the tab switch), and a documents assertion in the three warning cases,
  for 10 failing-first cases in all:
  - the warning now also says documents are not changed;
  - the reload reads the tab shown when the change is answered, which the
    clinician may have changed meanwhile;
  - the Outreach test checks both lists;
  - the gap map row and three hand-off citations are corrected.
  Not changed: re-reading the records after a 409 that shows someone else
  closed the encounter, which is the same staleness as any concurrent change.
  At the branch head every gate passes:
  - `audit:boundaries`, `typecheck` and `lint`;
  - `npm test`: 138 files, 1819 tests;
  - both builds;
  - `npm audit`: 0 vulnerabilities.
- **Not verified.** Component tests with the network stubbed. Nothing was run
  in a browser, at runtime, on staging or against a live hid-system.
- **Docs.** The architecture notes and open questions describe the new
  warning, the record reload, the closed modules and the `X-Real-IP`
  requirement, and the gap map's encounter row matches them. The backend hand-off gains a note for `b69a6ab`:
  - hid-system#47 must now take migration 0085 and conflicts in eight files;
  - ADR-047 is accepted (D9);
  - hid-system#65 addresses A7, not re-verified;
  - a new ask, MOD-1: withdraw closed modules' read permissions, or expose
    the enabled modules.

## 2026-10-14: patient enrollment after hid-system#68 (closed registration, contact proved again, saving the HID)

Read at hid-system `main` `8f3eff1`: the enrollment controller and service,
`docs/INTERFACE_CONTRACT.md` ("Enrollment availability and the
closed-registration answer"), ADR-048 and `PHASE_3_LAUNCH_DECISIONS.md` N1
and N2. hid-system was not changed.

- **Availability (FE-4).** Production keeps NIN-only enrollment closed until
  hid-system's N1 holder step ships, so every start answers 503. The page
  still asked for a NIN and a security check, and showed the refusal only
  after both were spent. It now reads
  `GET /identity/patient-enrollments/availability` with the enrollment check
  and offers the NIN step and Google sign-up only on `200 { open: true }`.
  - Any other body: a notice in Identity's own words ("New Health ID
    registration is not open yet. If you already have a Health ID, sign
    in."), with Sign in and Forgot password? links, no security check and no
    step list.
  - A failed read, a 503 included: "We could not check whether new Health ID
    registration is open", with Try again; focus follows Try again as it does
    for the enrollment check. It is never taken for a sign-out.
  - Unchanged: an enrollment in progress continues and an activated one shows
    its HID, since only a start is refused while closed; an open registration
    behaves as before; the start's own refusals are shown as before. One that a
    sign-in or sign-out ended while registration is closed is not told to
    enter its NIN again, because a resume with the same key is refused too.
  - The route is registered (`enrollment.availability`, public `GET`) and
    granted to patient-web only.
  - **Deploy order.** An Identity without hid-system#68 answers the read with
    404, which the page shows as a failed check, and offers no start. Deploy
    this portal with or after an Identity carrying hid-system#68.
  - Not changed: the sign-in page's "Get your Health ID" link and the public
    site's sign-up entry do not read availability; they lead to the notice
    (open questions).
- **Evidence.** 9 tests failed first (8 in `EnrollmentAvailability.test.tsx`,
  the registry case in `boundaries.test.ts`); 3 more guard what is unchanged.
  The existing enrollment tests now answer the read as open. Gates:
  `typecheck`, `lint`, `audit:boundaries` and `build:patient-web` pass;
  `npm test`: 139 files, 1831 tests.
- **Contact proved again (N2(c), ADR-048).** An activation whose contact was
  proved more than 30 minutes earlier answers
  `409 ENROLLMENT_CONTACT_REVERIFY_REQUIRED`, and Identity has already sent the
  enrollment back to the contact step without its contact. The page showed the
  message at the password step, where a second try was refused as
  `409 ENROLLMENT_STAGE_INVALID`, so only a reload helped. It now returns to
  the contact step with the contact typed on the page kept, clears the code and
  password, moves focus to the contact field and says why in an alert. Other
  activation refusals stay at the password step.
- **Saving the HID (N2(a), N2(b)).** The completion screen showed the HID
  without saying it may not be shown again. The activation response expires
  the enrollment cookie, and `GET .../current` shows the HID only if that
  response was lost, for 15 minutes after activation. The screen now asks the
  patient to write it down or keep it somewhere safe, says it may not be shown
  again, and says that with a verified phone the HID is how they sign in and
  reset the password (hid-system has not shipped N2(a), which sends it to the
  verified contact).
- **Evidence.** 3 tests failed first in `EnrollmentActivation.test.tsx` (the
  re-verification round trip, and the save note at activation and on a
  re-display); a fourth guards that other refusals stay at the password step.
  Gates: `typecheck`, `lint`, `audit:boundaries` and `build:patient-web` pass;
  `npm test`: 140 files, 1835 tests.
- **Not verified.** Component tests with the network stubbed. Nothing was run
  in a browser, at runtime, on staging or against a live hid-system.

## 2026-10-15: patient enrollment after review (a lost re-verification answer, an enrollment that ended while no start is offered)

Read at hid-system `main` `8f3eff1` (`patient-enrollment.service.ts`
`activate`, `resetStaleContact`; `docs/INTERFACE_CONTRACT.md`).

- **A lost re-verification answer.** Activation that finds a stale contact
  sends the enrollment back to the contact step, then answers
  `409 ENROLLMENT_CONTACT_REVERIFY_REQUIRED`. When that answer never reached
  the page (lost on the network, or it answered the same enrollment's
  activation in another tab), every further try was refused as not at the
  password step (`409 ENROLLMENT_STAGE_INVALID`, "Contact verification is
  required") and the page stayed there until a reload.
  - Now that refusal reads `GET .../current` and the page goes to the step
    Identity has: the contact step, or the code step when another tab already
    sent a new code, with the re-verification alert (worded for the code step
    there) and focus on the step's field.
  - If Identity still has the password step (the database check's "Enrollment
    conditions are not complete"), the refusal is shown there as before; if
    the read fails, its failure is shown (a 404 returns to the NIN step), and
    the next try reads again.
  - Unchanged: the direct 409 path, which needs no read; every other
    activation refusal (503, 429) stays at the password step without a read.
  - Evidence: 4 tests failed first in `EnrollmentActivation.test.tsx`; the
    case that asserted the stuck page now guards a 503 and a 429.
- **An enrollment that ended while availability was unknown.** When the
  availability read had failed (a 503 after its retries, or the 404 of an
  Identity without hid-system#68) and an enrollment in progress then ended
  here (`404 ENROLLMENT_NOT_FOUND` at a step), the page went to the NIN step,
  which shows only Try again in that state. Focus fell to the page, since
  nothing there was the step's focus target, and the alert said "Enter the
  same NIN to continue it" with no NIN field.
  - Now Try again is the step's focus target in that state, so focus goes
    there, and the alert says only that the enrollment ended until a read
    finds registration open; then the NIN field is shown and the alert asks
    for the same NIN.
  - Unchanged: a failed read at load and a Try again that fails again, which
    already moved focus to Try again; a closed registration, whose heading
    takes focus.
  - Evidence: 1 test failed first in `EnrollmentAvailability.test.tsx`, on
    focus and, with the focus fix alone, on the wording.
- **Reconnecting Google with no Google control.** An enrollment that
  required Google (`googleOnboardingRequired: true`, no pending Google
  sign-up) and then ended here returned to the NIN step still saying
  "Reconnect the Google account used to start this enrollment.", while a
  closed or unknown registration hides the Google sign-up, so the patient
  could not do it.
  - Now that line is shown only where a start is offered, as the Google
    section and the "Google identity confirmed" line already were.
  - Unchanged: the requirement is kept, so once a read finds registration
    open the line returns with the Google sign-up (guarded by a test); an
    enrollment in progress still shows it at every step.
  - Evidence: 2 tests failed first in `EnrollmentAvailability.test.tsx`
    (closed and unknown); 1 more guards the open case.
- **Gates** at each of the three commits: `typecheck`, `lint`,
  `audit:boundaries` and `build:patient-web` pass; `npm test`: 140 files,
  1840, 1841 and 1844 tests.
- **Not verified.** Component tests with the network stubbed. Nothing was run
  in a browser, at runtime, on staging or against a live hid-system.

## 2026-10-15: staff sign-in with an authenticator, part 1 (hid-system#71)

hid-system `main` `8f3eff1` has staff sign-in with an authenticator
(hid-system#71, ADR-054, migration 0088), the `403 NO_ACTIVE_FACILITY_MEMBERSHIP`
answer of hid-system#76 and the Turnstile contract of hid-system#79. None is
deployed. Against it, Health-id `main` `077b85c` could not sign staff in: it
took the password step's `{ status, expiresAt }` for a session, none of the
`/auth/mfa/*` steps was registered, and a `403 STAFF_MFA_REQUIRED` was handled
as an ordinary refusal ("Session unavailable" at load, a locked or still open
workspace mid-session). This branch (`claude/staff-mfa-signin`) lays the
plumbing; the second-step screens follow in part 2.

- **Shared MFA pieces.** The platform console's setup-key grouping, six-digit
  code rules and recovery-code step move to `src/mfa/` (`codes.ts`,
  `RecoveryCodes.tsx`, drawn with each portal's classes, button and file
  name), and `saveFile` to `src/download.ts`. The console looks and behaves as
  before; a characterization test pins its recovery codes.
- **Contracts.** `auth.staffMfaVerify`, `auth.staffMfaEnrollEmailCode`,
  `auth.staffMfaEnrollStart` and `auth.staffMfaEnrollActivate` are registered
  and granted to `staff-web` only. Staff verify takes a recovery code; there
  is no separate staff recovery-code route.
- **Staff API.** `verifyMfa`, `sendEnrollmentCode`, `startEnrollment` (with the
  emailed code, or none after provider activation) and `activateEnrollment`.
  Verify and activation wait for a sign-out or refresh in flight and take the
  session turn. `login` reads the answer as the second step or, from an
  Identity before #71, the session; anything else opens nothing.
- **`403 STAFF_MFA_REQUIRED`.** Treated as the end of the session: at load the
  refresh ends it and the portal goes to sign-in; mid-session, after a refused
  request, a facility switch or another tab's announcement, the portal asks
  the server and shows the session-ended screen. Both screens say Health ID now
  asks for an authenticator code. The staff client notes the session that
  heard the refusal, since the refresh clears the cookies and later answers no
  longer say why. A 503 still leaves the session alone.
- **Provider.** `login` (the password step) changes no state; `verifyMfa` and
  `activateEnrollment` forget other tabs' announcements made before they were
  sent; `completeSignIn` opens the workspace. The sign-in page opens an older
  Identity's session and, against #71, says it cannot ask for the code yet.
  Identity's own detail is shown for `403 NO_ACTIVE_FACILITY_MEMBERSHIP` and
  `STAFF_MFA_FACTOR_UNPROVEN`; there is no staff Google sign-in.
- **Departures from the investigation.** The registry header keeps its basis;
  the new routes carry their own `8f3eff1` note, as other additions do. The
  reason for an end is a per-session note in `staff/session.ts`, not the
  refused refresh's cause, which the HTTP client drops when a protected
  request's own refresh fails. `RecoveryCodes` takes the portal's button so
  the staff step can use `@hid/ui`. Activation announces to other tabs at
  once. Not done here: the admin copy for
  `409 MFA_ENROLLMENT_STAFF_SIGN_IN_REQUIRED`, the provider enrollment
  continuation and the QR code (part 2 and owner decisions).
- **Evidence.** 55 tests failed first across the five commits (12 shared
  pieces, 1 contracts, 15 API steps, 13 `STAFF_MFA_REQUIRED`, 14 two-step
  sign-in); 9 more were written as guards that already passed (the console's
  recovery codes, an ordinary end, the older Identity's session, Identity's
  refusal details, no Google). At the branch head every gate passes:
  `typecheck`, `lint`, `npm test` (144 files, 1883 tests), `audit:boundaries`
  and `build:patient-web`.
- **Not verified.** Component and API-client tests with the network stubbed.
  Nothing was run in a browser, on staging or against a live hid-system.

## 2026-10-15: staff sign-in with an authenticator, part 2 (hid-system#71)

Part 1 laid the plumbing; against hid-system `main` `8f3eff1` (not deployed)
the provider sign-in page still stopped after the password, provider
enrollment activation still reloaded into a workspace with no session, and
the platform console answered the dual-role enrolment refusal with "This item
changed". This part (`claude/staff-mfa-signin`) builds the screens.

- **QR code.** `src/mfa/OtpauthQr.tsx` draws the `otpauth://` URI Identity
  returns at enrolment start as inline SVG (one path, a four-module quiet
  zone, dark on light, presentation attributes only, as `style-src 'self'`
  allows), with `qrcode-generator` 2.0.4 (MIT, no dependencies) pinned
  exactly. No remote service sees the secret. The drawn modules were decoded
  back to the URI with jsQR outside the repository.
- **Staff second step** (`staff/routes/StaffMfaSteps.tsx`). `mfa_required`: the
  six-digit code or one recovery code. `mfa_enrollment_required`: an
  explanation and "Email me a code" (sent only on the press; sends and setup
  starts count against 5 per 15 minutes; "Send a new code" replaces it), the
  emailed code, the setup (QR code, grouped key, open-in-app link, deadline),
  the first code, and the ten recovery codes shown once; the workspace opens
  after "I have stored these recovery codes", with a session that does not
  keep them. Refusals: a wrong code is cleared and said at its field; 429,
  `503 MFA_UNAVAILABLE` and `MFA_ENROLLMENT_CODE_UNDELIVERABLE` keep the step;
  `MFA_CHALLENGE_INVALID` and `STAFF_MFA_FACTOR_UNPROVEN` (two platform
  administrators must reset the authenticator) go back to the password step;
  `MFA_ENROLLMENT_PROOF_REQUIRED` to the email step;
  `MFA_ENROLLMENT_PROOF_COMPLETE` on to setup with no code;
  `MFA_ENROLLMENT_PROOF_UNAVAILABLE` stops. Each step's heading takes focus;
  "Start again" waits for a step on its way. The password step says
  `STAFF_MFA_FACTOR_UNPROVEN` and `MFA_UNAVAILABLE` in the portal's words.
- **Provider enrollment.** Activation continues into the same steps on its own
  page, with no emailed code (the activation is the proof); an account that
  has an authenticator is asked for its code; the page reloads into the
  workspace only after the recovery codes. A lapsed challenge sends the
  administrator to `/provider/sign-in`. An older Identity's session still
  opens the workspace at once.
- **Platform console.** `409 MFA_ENROLLMENT_STAFF_SIGN_IN_REQUIRED` goes back
  to the credentials step and says to set the authenticator up at staff
  sign-in first.
- **Departures from the investigation.** The steps live in one component that
  the sign-in page and provider enrollment both draw, each with its own
  heading level, classes and button, since enrollment sits outside the
  provider workspace. The provider's context also offers the email code and
  setup start. Provider activation's setup starts on "Begin setup", not on
  arrival, so a remount never spends a start. Our words, not Identity's, for
  `STAFF_MFA_FACTOR_UNPROVEN` at the password step. The console's copy names
  the Provider Portal rather than linking to it: the admin host accepts no
  staff sign-in check. No `PasswordInput` exists on this base, so the
  password field is unchanged.
- **Evidence.** 33 tests failed first (4 QR, 24 sign-in steps of which 2 were
  part 1's expectations of "cannot ask for the code yet", 3 provider
  enrollment, 2 console). At the branch head every gate passes: `typecheck`,
  `lint`, `npm test` (146 files, 1914 tests), `audit:boundaries` and
  `build:patient-web`. One full run before the last style commit failed once in
  `OcrFocus.test.tsx` ("a short retry reason takes focus", a 1-second
  `waitFor` under load); it passes alone (three runs) and in the full re-run.
- **Review fixes.** A review found two minor defects; each test failed first.
  - Provider enrollment never told the other tabs that verify or activation
    set the session: the staff announcer posted only on the channel the tab
    listens with, and `/provider/enroll`, outside the workspace, listens on
    none. Its test passed only because it mocked the announcer. The announcer
    now goes through `announceSessionChange`, which opens a channel for the
    message when the tab has none (the workspace, which listens, is
    unchanged), and an older Identity's activation announces too. The test
    stubs `BroadcastChannel` instead; 3 cases failed before the fix.
  - `.staff-mfa p` matched a Field's error paragraph and, being in no layer,
    beat its `text-critical`: a refused code showed in the steps' grey. The
    rule is `.staff-mfa > p`. The sign-in tests read the unlayered rules and
    pin each refused code's error (id, class, description, alert); 4 cases
    failed before the fix. `.staff-card p` (on `main` before this branch)
    does the same to Field errors in the workspace's cards, Registration's
    among them; it is not changed here.
  - Every gate passes after each fix: `typecheck`, `lint`, `npm test` (146
    files, 1914 tests), `audit:boundaries`, `build:patient-web`.
- **Not verified.** Component tests with the network stubbed; nothing was run
  in a browser, with a real authenticator app, on staging or against a live
  hid-system. The QR code's look on a phone camera, and the email delivery of
  enrolment codes (an operator item), are unchecked.

## 2026-10-15: launch alignment with hid-system `main` `8f3eff1`

hid-system `main` at `8f3eff1` is what production is to run. Read-only, its
contract (`docs/INTERFACE_CONTRACT.md`) and code show five things Health-id
`main` `077b85c` gets wrong or does not use. Each is fixed on
`claude/launch-alignment-fixes` in its own commit, with tests that failed
first. hid-system was not changed.

- **Admin principal search and export (A24, hid-system#76).** The console sent
  the search term (a name or an email address) and the export's audited reason
  in `GET` query strings, which access logs keep. The search is now
  `POST /admin/principals/search` with `{ query, page, pageSize, status? }` and
  the export `POST /admin/principals/export` with `{ reason, query?, status? }`,
  both with the platform CSRF token. The export keeps its download transport,
  its row headers and its no-retry; the search, now a `POST`, is not repeated
  automatically either. The registry drops the `GET` forms, so neither can be
  sent with its terms in the URL. The screens are unchanged. Failing first: 6
  tests (the admin API's search, export and route list, the registry and the
  registered client).
- **Encounter close since hid-system#74 (migration 0090).** The status form
  said that a retraction left completed orders, vitals and documents unchanged.
  Since 0090 marking an encounter entered in error also marks its final vitals,
  its completed prescriptions and lab requests and its initiated or uploaded
  documents entered in error; cancelling still changes only open orders. The
  warning now says so. A close that would change a kind of record the actor may
  not write answers `403 ENCOUNTER_RETRACTION_NOT_PERMITTED` with nothing
  written; the form showed EHR's terse detail, and now says the role may not
  make that change, that nothing changed and to ask a colleague whose role may
  change all of the encounter's records, naming no kind of record, as EHR does
  not. It is not read as a stale encounter: nothing is read again, and the
  choice and reason stay. Not changed: the Documents tab is not read again
  after a retraction (at launch no role may retract an encounter holding an
  uploaded document), and a completed encounter is still offered no
  retraction. Failing first: 5 tests (the three warning cases and the two
  refusals).
- **Vitals entered in error (hid-system#74).** A vital now carries `status`,
  and one entered in error keeps its values but takes no correction
  (`409 VITAL_NOT_AMENDABLE`). The Vitals tab showed such a vital as current and
  offered "Correct these vitals", which EHR would refuse. It is now marked
  "Entered in error", says not to use the values, and offers no correction; its
  earlier corrections are still shown. A retraction, like a correction, raises
  the vital's row version, which EHR checks first, so a correction sent at the
  version loaded before either answers `412 VERSION_CONFLICT`; the 409 answers
  only the version of a vital already entered in error. Either now reads the
  vitals again, says whether they were marked entered in error or changed
  otherwise, and moves focus to the vital; the 412 used to show EHR's detail in
  the form, with the list unchanged and every resubmission refused. An EHR
  before #74 sends no status, and every vital stays correctable. Not added: the
  single-vital retraction route. Failing first: 3 tests (the marker, the marker
  with a correction, the refused correction), and on review 2 more: the
  refused correction, which had a 409 EHR does not give there, now with EHR's
  412, and a 412 for a vital corrected meanwhile. A 409 whose list cannot be
  read again, added then, passed before the change.
- **Patient routes answering `403 PATIENT_SESSION_REQUIRED` (hid-system#74 and
  #76, ADR-059; hand-off A9).** Every patient-only route now refuses a provider's or
  administrator's session so, where it used to answer a retried `503`. With a
  provider's sign-in live in the shared cookies, the patient pages showed "An
  active patient session is required" as if the page had failed. Now such a
  refusal makes the portal ask `GET /auth/session` whose session the browser
  holds, the question it asks when another tab announces a change, and the
  refusal reaches the page only once that is answered: a provider's session
  signs the tab out, so the page goes to sign-in, which says the sign-in
  changed elsewhere. The 403 alone ends nothing; a check the server cannot
  answer (a `503`) or one that finds this patient's own session changes
  nothing, and the page shows the refusal. No other 403 asks anything. Failing
  first: 5 tests (the session client's three cases, the shared-browser case
  and the records page).
- **Health ID Migrate card (hid-system#75, migration 0091).** OCR is closed
  at launch, and since 0091 no role holds any `ocr.*` permission, so the
  Document OCR workspace is hidden. The provider dashboard still showed every
  role a "Health ID Migrate" card leading to it, and `/provider/migrate` opened
  for anyone with its own link to Document OCR. Both now show only with
  `ocr.job.read`, as the OCR workspace does; the page otherwise says it is
  unavailable, with its own main landmark and h1 (the investigation asked for
  the route as well as the card). Failing first: 2 tests (the card hidden, the
  page unavailable).
- **Evidence and gates.** Each commit's failing and passing runs are kept
  outside the repository. At each commit `typecheck`, `lint`,
  `audit:boundaries` and `build:patient-web` pass, and `npm test` passes in
  full (from 138 files and 1819 tests on `main` to 140 files and 1837 tests).
- **Not verified.** Component tests with the network stubbed. Nothing was run
  in a browser, at runtime, on staging or against a live hid-system.
- **Deploy order.** The admin console needs an Identity with hid-system#76,
  and the encounter and vitals wording an EHR with hid-system#74: this portal
  is to be deployed with or after hid-system `8f3eff1`.

## 2026-10-15: the portal build is checked against hid-system's staging refusals

hid-system's staging step (`infra/cloudflare/scripts/health-id-artifact.mjs`,
read at hid-system `main` `94889fd`) refuses a Health-id build that carries
Google sign-in, a service worker (a `service-worker.js`, `sw.js` or
`workbox*.js` file, or `serviceWorker` in a script), a web app manifest, a
source map, or any file other than `index.html` and content-hashed files under
`assets/`. Nothing in Health-id checked this, so a branch could build a portal
that staging refuses and CI would pass: a review of the PWA branch found its
build kept Google's script loader with no Google client ID.

- `npm run audit:launch-build` (`scripts/check-launch-build.mjs`) runs those
  rules over `apps/patient-web/dist`. CI runs it after the builds, which have
  no Google client ID, as at launch. The environment record and the
  `index.html` shell depend on the host being staged and are left to the
  staging step.
- **Evidence.** A build of `main` `598ddc0` passes (13 files). Seven altered
  copies of that build each fail with their own reason: an added source map
  file, a `service-worker.js`, a `health-id.webmanifest`, Google's
  `gsi/client` URL in a script, a `robots.txt`, a `serviceWorker` registration
  in a script, and a `sourceMappingURL` comment.
- **Not verified.** The hid-system stager itself was not run; the rules were
  copied from it and must be kept in step when it changes.

## 2026-10-15: patient sign-up against hid-system `main` `f9dbaf0` (the NIN holder step and the facility route)

hid-system `main` `f9dbaf0` merged ADR-061 (#82, migration 0092: a NIN record
without a date of birth or gender), the NIN holder step (#84, ADR-062,
migration 0093: before a contact or a password the patient proves they hold the
NIN by a code texted to the phone on the NIN record) and the facility route
(#85, ADR-063, migration 0094: or in person at a participating facility), and
#86 (integration status and the "Health-id alignment" list,
`PHASE_4_STAGE_5_RELEASE_READINESS.md` section 3). None is deployed. The
patient's side of that list, with the owner's decision of 2026-10-14 (both
routes discoverable from the start, no fake confirmation, an existing Health ID
sent to account recovery, a pending facility check explained), is on branch
`claude/patient-signup-online`, rebuilt on Health-id `main` `55a50b0`. Three
commits of an earlier draft against a hid-system branch that `main` did not
adopt (routes `holder/code`, `holder/cancel`, `contact/holder-phone`) were
dropped; the Retry-After helper, the split of the enrollment stages and the
ADR-061 password step were kept unchanged (same trees).

- **Routes and shared client (rows 1, 14, 15).** The registry and the
  patient-web grant name `POST .../holder`, `/holder/verify`, `/facility-code`
  and `GET .../participating-facilities`; staff-web and admin-web are not
  granted them. Availability is `{ open, online, facility }`, `open` the only
  gate. `@hid/contracts` (`wire.ts`) and `@hid/api` (`services.ts`) follow.
- **NIN step (row 14).** It says how the NIN will be proved: a code to the phone
  linked to the NIN, and, for someone who lost their SIM, changed their number,
  has no phone linked to the NIN or can't get the code, an in-person check at a
  participating facility, linking to the public `/enroll/facilities`; or that
  either is not available. The button is "Continue". `503
  PATIENT_REGISTRATION_NOT_OPEN` shows the closed notice; a NIN lookup that
  could not be completed and any outage keep the step.
- **The holder step (rows 2 and 3, P31, P33).** "Prove this NIN is yours" offers
  both routes and sends nothing until one is chosen. Online: the code, its
  expiry, the resend wait (`Retry-After` when sent, else `GET .../current`'s
  `online.resendAfterSeconds`; Identity sends no `Retry-After`) and the three
  codes; every answer of the contract table, `NIN_HOLDER_ROUTE_UNAVAILABLE`
  (409 and 503), `NIN_HOLDER_ROUTE_LIMITED`, `OTP_RESEND_COOLDOWN`,
  `OTP_INVALID`, `NIN_HOLDER_PROOF_CONFLICT`, `OTP_DELIVERY_UNAVAILABLE` and
  `404`, is said, with the facility where the code cannot help. Facility: an
  in-person check of one original photo ID comes first, what to bring and the
  facilities are listed, the desk code is asked for only on request, shown
  again after a reload and replaced only if staff ask; "I have been checked"
  reads `GET .../current`, and its `404` (or one after any facility action)
  offers account recovery, sign-in or starting again, never "the same NIN". A
  Google sign-up is offered at the NIN step and after the proof, not while the
  NIN is being proved, and starting again carries nothing typed (the contact
  included) into the next registration.
- **Endings (rows 8, 9, 10).** `409 NIN_ALREADY_REGISTERED`, after a correct code
  or at activation: account recovery, sign-in and Health ID support with the
  problem's `correlationId`, the start key dropped. `409
  ENROLLMENT_HOLDER_PROOF_REQUIRED`: the NIN step with a new key. `404
  ENROLLMENT_NOT_FOUND` names its other causes (a later proof elsewhere, the
  24-hour expiry).
- **Date of birth and gender (row 6).** The password step asks for the fields
  `requiredProfileFields` names and shows ADR-061's three `400` refusals at them
  (kept commit).
- **Verify NIN (row 13).** The profile page's card is hidden until P27:
  hid-system answers it `503 QOREID_PATIENT_NIN_BINDING_DISABLED` by default.
- **Docs and comments (row 17).** The comments and docs that said a new start
  key is refused `409 NIN_ALREADY_REGISTERED`, the registry header citing
  `c4b5445` for every route, and hand-off E20(d) keeping the facility route out
  of scope are corrected.
- **Not on this branch.** The staff in-person check (row 4), the admin
  designation (row 5), the problem `fields` member (row 7) and the provider rows
  (11, 12, 16). Health ID support has no address yet (SUPPORT-CONTACT), so the
  page names it without a link.
- **Evidence and gates.** Each new commit's tests were written first and failed
  before its change: 5 (contracts and API), 13 (the NIN step, the public list,
  the route test and the 320px rule), 34 and a 320px rule (the holder step and
  the facility stage), 3 (activation refusals and the `404` text), 3 (the
  Verify NIN card) and 6 (fixes from a review of the branch: a `404` after a
  facility action, a cooldown or a `409 NIN_HOLDER_ROUTE_UNAVAILABLE` whose
  re-read finds the registration moved on or gone, the facility route closing
  before "I have been checked", Google while the NIN is proved, and a contact
  carried into a new registration). At each commit `audit:boundaries`, `typecheck`, `lint`,
  `vitest`, `build:patient-web` (local environment) and `audit:launch-build`
  pass; `vitest` went from 152 files and 1975 tests (after the routes) to 157
  files and 2028 tests. One full run failed two provider session-end tests on
  their 5-second timeout under load; they passed alone and on the next full
  run.
- **Compatibility.** Against today's deployed Identity, which answers
  availability `{ open: false }` and refuses every start, the page shows its
  closed notice as before. An Identity before #84 that answers `{ open: true }`
  gets the NIN step without the routes, and its `verify_contact` start goes on
  to the contact step as before.
- **Not verified.** Component tests with the network stubbed. Nothing was run in
  a browser, with a screen reader, at runtime, on staging or against a live
  hid-system; the 320px layout is checked from the stylesheet rules only.

## 2026-10-15: patient sign-up after a second review (the facility stage's start key, a completed registration, the holder proof conflict, announcements)

A second review of branch `claude/patient-signup-online` against hid-system
`main` `f9dbaf0` (`INTERFACE_CONTRACT.md`, "The NIN holder step" and
"Facility-assisted registration"; `patient-enrollment.service.ts`; 0094) found
six defects. Five commits fix them, each with failing tests written first.

- **The facility stage dropped the start key on a `404` (`826d396`; Health-id
  alignment row 10, P31).** A sign-in, refresh or sign-out in the browser
  expires only `hid_enrollment` (`auth.controller.ts` `clearEnrollmentCookie`).
  A start with the same key and NIN resumes the registration, with any
  recorded in-person check and no new NIN lookup (`resume`). The
  facility-stage `404` called `freshStart`. So after the sign-out note ("continue
  it by entering the same NIN"), Check again and the same NIN cost a second paid
  lookup and a second check at the facility, and an online proof was then
  refused `409 NIN_HOLDER_PROOF_CONFLICT`. The `404` now keeps the key and
  clears what was typed. "This registration has ended" still gives the staff
  member's direction first. It also names a sign-in or sign-out in this
  browser, and its Start again keeps the key. A `404` found by Check again just
  after the sign-out note goes to the NIN step, as the note says. A
  registration that is gone starts afresh with either key, and another NIN
  gets a new key. "Use a different NIN" and `429 ASSISTED_DESK_CODE_LIMITED`
  still start with a new key. 3 tests failed first.
- **The start's `409 IDEMPOTENCY_KEY_REUSED` invited a new paid start
  (`1205617`).** `resume` answers it only for another NIN or an active row, and
  the page binds the key to the NIN. So it means the registration this page
  started was activated (a lost activation answer, or another tab). The page
  said "That registration has ended. Select Continue to start again". It now
  shows "This registration was completed", with sign-in and account recovery,
  no NIN field and no new start. 1 test failed first; the branch had none for
  this answer.
- **`409 NIN_HOLDER_PROOF_CONFLICT` sent the registration to "Get my desk code"
  (`a8d26f7`).** 0094 answers it only when another registration of the NIN was
  already checked in person and is waiting for its contact and password.
  The page said "show your desk code" for a registration that had none. A second
  check would cost the staff and facility daily budgets and delete the
  registration already checked. The page now stays at the choice. It says to
  finish that registration on the phone used at the facility, and keeps the
  facility as the fallback. The text message route says why it can't help.
  The existing test was rewritten and failed first. The contract's looser
  wording is in [open questions](./OPEN-QUESTIONS.md).
- **A refusal after Enter in the password field was not announced
  (`74fe26a`; ADR-061, P29).** With a profile field on the step, that field is
  the focus target, and `onTarget()` was false in the password field. So a date
  refused on the page, `DATE_OF_BIRTH_INVALID`, `ENROLLMENT_PROFILE_REQUIRED`
  for another field and `PASSWORD_INVALID` were not alerts while focus stayed
  put. `sentFromField` (`authSteps.ts`) reads where focus really is. 4 tests
  failed first.
- **The facility check confirmation was a live region inserted with its text
  (`2504d72`).** The page's notice region now stays mounted, and the contact
  field that focus moves to is described by the notice. 1 test failed first.
- **Gates.** At each commit, `audit:boundaries`, `typecheck`, `lint`, `vitest`,
  `build:patient-web` (local environment) and `audit:launch-build` pass.
  `vitest` went from 157 files and 2028 tests to 157 files and 2037 tests.
- **Not verified.** These are component tests with the network stubbed. Nothing
  was run in a browser, with a screen reader, on staging or against a live
  hid-system. How each screen reader reads the mounted status region and the
  description is not checked.

## 2026-10-15: facility-assisted registration, staff and console (hid-system#85)

Read at hid-system `main` `f9dbaf0` (D-Eminence/hid-system#84, #85 and #86;
migration 0094, ADR-063): `docs/INTERFACE_CONTRACT.md` ("Facility-assisted
registration", and section 6 on a problem's `fields`),
`services/identity-api/src/identity/{assisted-verification.controller,assisted-verification.service,assisted-registration.guard,assisted-match,desk-code}.ts`,
`identity/dto/assisted-verification.dto.ts`,
`services/identity-api/src/admin/{admin.controller,admin.service,admin-command-error,high-risk-policy}.ts`
and `admin/dto/admin-command.dto.ts`. These are the staff and console rows of
the Health-id alignment list (rows 1, 4, 5 and 7); the patient rows (1 to 3,
6, 8 and 9) are on the patient sign-up branch.

- **Routes (row 1).** The registry names `POST /identity/assisted-verifications`
  (`identity.patient.assisted_registration`) and `GET` and `POST
  /admin/facilities/:facilityId/assisted-registration` (`platform.facility.read`,
  `platform.facility.manage`). The provider portal is granted the check, and
  the patient portal, public site and console are refused it; only the console
  may call the designation.
- **Problem fields (row 7).** `@hid/http` keeps a problem's `fields` member as
  `HidApiError.fields`: field names to short result codes (up to 64 characters
  of `[A-Za-z0-9_.-]`), never a value; any other shape is dropped, and the
  member stays out of log summaries. No code read it before, so nothing
  depended on its absence.
- **Staff in-person check (row 4).** `/provider/in-person-check`, after Patient
  registration in the navigation, for a role holding the permission (doctor,
  clinician, nurse); others see "In-person check unavailable" and nothing is
  sent. The desk code (read as Identity reads it), method, document type,
  names and optional date of birth as written on the document, and the five
  attestations are refused at their field before sending. One
  `Idempotency-Key` per submission, held in memory and reused only while the
  answer is unknown and the details unchanged. Every answer in the contract is
  handled, the `422` per field (`match`, `no_match`, `not_in_record`) with no
  record value; no answer restores, ends or signs out the session; nothing
  typed reaches storage, the address or router state; focus moves to each
  stage's heading and errors are announced.
- **Designation (row 5).** "Registration in person" on the console's facility
  page reads the designation and, with `platform.facility.manage`, designates
  (always active, as `If-Match: 0` requires), changes or suspends it under
  step-up with a reason. `adminApi.command` refused version 0 and dropped
  `If-Match` for it, so the first designation could not be sent; it now takes
  `creates`, sends `If-Match: "0"` for such a command and still refuses 0 for
  every other. `admin/problems.ts` has `FACILITY_NOT_ACTIVE` and
  `ADMIN_FACILITY_NOT_FOUND`; the panel words the command's other refusals and
  reads the designation again after `VERSION_CONFLICT`.
- **Evidence.** The tests were written before the code: 71 new tests in 8
  files (http 5, contracts 2, staff request 8, staff screen 30, staff page 3,
  console request 4, console panel 17, layout 2). The http, contracts, staff
  request, staff page and both console files were run failing first. The staff
  screen's were run once its code existed, and checked by reverting its key
  handling (always a new key: 4 tests fail; never a new key after a definitive
  answer: 2 fail); `If-Match: 0` by reverting it (1 fails) and the 320px rules
  by removing them (2 fail). At each commit
  `audit:boundaries`, `typecheck`, `lint`, `vitest run`, `build:patient-web`
  and `audit:launch-build` pass. Three full runs while other worktrees loaded
  the machine each timed out one test this change does not touch
  (`PatientSessionRequired`, staff `SessionEnd`, `OcrFields`); each passes
  alone and in the next full run.
- **Not verified.** Component tests with the network stubbed. Nothing was run
  in a browser, against a live Identity or on staging (S4v).
- **Deploy order.** The staff entry shows only for a role holding
  `identity.patient.assisted_registration`, which 0094 seeds. The console's
  panel needs an Identity with #85: an earlier one answers the read with a 404,
  which the panel shows as a failed read. `ASSISTED_REGISTRATION_ENABLED` must
  stay off until the patient screens are deployed too (hid-system P31, P33).

## 2026-10-15: facility-assisted staff and console screens after review (hid-system#85)

Six review findings on the screens of the entry above, checked again against
hid-system `main` `f9dbaf0` (`docs/INTERFACE_CONTRACT.md` "Facility-assisted
registration", `identity/assisted-registration.guard.ts`,
`identity/assisted-verification.service.ts`, `identity/assisted-match.ts` and
migration 0094's `auth.staff_session_is_mfa`). Two of the six are the same
defect (a partly typed date of birth), so five changes were made; none was
found wrong.

- **A partly typed date of birth (two findings).** A date control holding an
  unfinished or impossible date (31 February) reports an empty value, and only
  `validity.badInput` says so. The check was sent without the date, counted
  toward the daily budgets (20 per staff member, 100 per facility, every
  outcome) and, when the NIN record has a date, answered `422` with "None was
  typed". It is now refused at the field before sending: "Enter the whole date
  of birth as written on the document, or clear the field if the document
  shows none."
- **`503 ASSISTED_REGISTRATION_DISABLED`.** The contract's next step is "None;
  the route is closed", but any `5xx` kept the key and turned the button into
  "Check again". This answer is now final: the button stays "Check the details"
  and the next check takes a new key.
- **`403 ASSISTED_REGISTRATION_NOT_AUTHORIZED`.** The message named three of
  the four causes. It now says: "the facility must take part, and you need an
  active account, a sign-in confirmed with your authenticator, an attested
  clinical grant and an active membership here", which is what
  `docs/OPEN-QUESTIONS.md` and `docs/BACKEND_OWNER_HANDOFF.md` already said.
- **Designation focus.** A save, or a `409 VERSION_CONFLICT`, reads the
  designation again; its new version replaces the form and the focused button,
  so focus fell to the page. It now moves to the panel's heading, also after a
  step-up dialog closes; a refusal that leaves the form in place keeps focus on
  the button.
- **Designation announcements.** The panel never cleared its error or notice
  when a submission started, so the same answer twice (two saves of one status,
  `ADMIN_STATE_CONFLICT` twice, a cancelled step-up twice) changed nothing and
  was not announced. The form now clears them as it sends, each answer is a new
  numbered element, and the notice appears inside a status region that is
  always present. Two `503`s in a row were already announced: each carries a
  new reference.
- **Evidence.** 8 new tests and 2 changed; 9 were run failing first. The staff
  check: 2 new (the partly typed date; the next check after the closed route
  takes a new key) and 2 changed (the closed route's test now asserts the
  button; the 403 row asserts the new message), all 4 failing first. The
  designation panel: 6 new, 5 failing first (focus after a first designation,
  after a step-up and after a version conflict; the notice and the alert
  cleared and shown anew); the sixth, focus kept on the button after a refusal
  that leaves the form in place, passes before and after. At each commit `audit:boundaries`, `typecheck`, `lint`,
  `vitest run` (158 files, 2038 tests at the second), `build:patient-web` and
  `audit:launch-build` pass. One full run while other worktrees loaded the
  machine (load average 14) timed out `OcrFields` once, a test this change does
  not touch; it passes alone and in the next full run.
- **Not verified.** Component tests with the network stubbed; `validity.badInput`
  is stubbed, since jsdom does not set it. Nothing was run in a browser, with a
  screen reader, against a live Identity or on staging (S4v). A cancelled
  step-up still leaves focus on the page, as everywhere in the console: the
  step-up dialog does not return focus when it closes.

## 2026-10-15: facility-assisted screens, second review (hid-system#85)

Five review findings on the screens of the two entries above, checked against
hid-system `main` `f9dbaf0` (`docs/INTERFACE_CONTRACT.md` section 6 and
"Facility-assisted registration", `identity-api/src/common/problem.ts`,
`admin/admin.controller.ts`, `admin/admin.service.ts` and migration 0094's
`facility_assisted_registration_participating` and
`list_participating_facilities`). None was found wrong; each was fixed.

- **Problem fields.** `@hid/http` kept any `fields` value of up to 64
  characters of `[A-Za-z0-9_.-]`, which a surname (`OKAFOR`) or a date of
  birth (`1990-04-02`) also is, so the entry above overstated it ("never a
  value"). It now keeps only `match`, `no_match` and `not_in_record`, the
  three words the contract and `ProblemDetails.fields` define; a new code must
  be added to the list first. The in-person check already showed only those
  words and "no result given" for anything else; a test now covers that.
- **An Identity without #85.** The facility page reads the designation on
  every facility, flag or not. An Identity without #85 answers the unknown
  route with its default `404 NOT_FOUND` ("Cannot GET /api/v1/admin/..."),
  which the panel showed as a raw alert with a Refresh. Any `404` but
  `ADMIN_FACILITY_NOT_FOUND` is now a quiet note: "Registration in person is
  not available on this Identity service yet." The entry above's deploy order
  ("shows a failed read") is replaced by this; `docs/OPEN-QUESTIONS.md` has a
  "Deploy order for the designation read" row.
- **An old answer beside a new refusal.** A press of Save refused before
  sending (an empty reason after a version conflict, or a second change after
  "Saved.") left the earlier alert or notice on screen. Each press now clears
  it first, as the staff check does.
- **The page's Refresh.** It re-read the facility and the audit excerpts but
  not the designation, so a change made by another administrator stayed hidden
  and the next change was refused `409 VERSION_CONFLICT`. The page's Refresh,
  and a change of the facility's status, now read the designation again; the
  form is kept unless the version changed.
- **Not in effect.** Identity counts an active designation only for a
  verified, active facility of an active organization, and nothing suspends it
  when the facility's status changes. The panel now gets the facility's status
  and says "Not in effect: the facility must be verified and active, in an
  active organization." beside an active status when the facility is not
  verified; its description names the condition. An inactive organization or
  `facility.active` false is not in the console's facility read, so the panel
  cannot say those.
- **Evidence.** 11 new tests: http 1, staff screen 1, designation panel 9
  (one `it.each` of 3). 10 were run failing first (http 1, panel 9). The staff
  screen's passes before and after, since the screen already allow-listed the
  words; making it show an unknown value fails it. The panel's test file now
  resets its mocks before each test, so an answer one test queued and did not
  use cannot reach the next (while the new tests failed, one reached an
  existing test). At each commit `audit:boundaries`, `typecheck`, `lint`,
  `vitest run` (158 files; 2040 tests after the http change, 2049 after the
  panel's), `build:patient-web` and `audit:launch-build` pass.
- **Not verified.** Component tests with the network stubbed. Nothing was run
  in a browser, with a screen reader, against a live Identity (with or without
  #85) or on staging (S4v).

## 2026-10-15: clinician self sign-up, the applicant's pages (hid-system ADR-064)

Owner decision 2 of 2026-10-14: doctors and nurses sign up themselves and two
HID administrators approve. hid-system built the backend on branch
`claude/clinician-self-signup` (head `fa58e2b`, migration `0094` to be
renumbered `0096`, ADR-064 proposed): **not pushed, merged or deployed**. This
branch (`claude/clinician-signup-pages`, from `main` `55a50b0`) builds the
applicant's side against that branch's contract; the administrators' queue is
not built.

- **Contracts.** Sixteen public routes (`enrollment.clinician*`: availability,
  the sign-up email code and its check, facility search, the submit, the five
  authenticator steps, the status page's email code and its check, the
  applications, withdraw, apply again, the end of the page), granted to the
  provider portal (`staff-web`) only. The public site's enrollment grant now
  names the routes it could reach before, so it cannot reach these; a new
  enrollment route for the public site must be added to that list.
  `staff/clinicianApplicationApi.ts` has a client of its own that restores no
  staff session on a 401 and reports nothing to the workspace: a 401 means
  only that the application page or its authenticator step ended. Commands
  are sent once with the page's Idempotency-Key; withdraw sends `If-Match`.
- **Sign-up, `/provider/join`** (`staff/routes/ClinicianSignUp.tsx`), outside
  the provider workspace and its session. Only `200 { open: true }` shows the
  form; otherwise "Clinician sign-up isn't open yet", with Retry after an
  outage. Email, then code (the same words for every address; a new security
  check, `clinician-application`, for every send; the wait for a new code said
  once, with no countdown); details (name, doctor or nurse with MDCN or NMCN
  derived, never typed, licence number and expiry, a facility searched from 3
  letters with the count announced); password and the two declarations; one
  submit with a key kept in memory. Then the authenticator with no session
  (`staff/clinician/ClinicianAuthenticator.tsx`): the emailed proof, the QR
  code and setup key (`src/mfa/OtpauthQr.tsx`), the first code and the
  recovery codes once (`src/mfa/RecoveryCodes.tsx`), or a code when the account
  has one, and "Start again" (P9) when a step expired. "Application
  submitted" never says verified or approved.
- **Status, `/provider/join/status`** (`staff/routes/ClinicianApplicationStatus.tsx`):
  an email code (`clinician-application-status`), then the authenticator code
  or its setup; each application's state in fixed words (decision codes for a
  rejected one, the access state of an approved one, the licence's last four
  characters); withdraw in a dialog that holds focus, with `If-Match` (a 409
  reloads and says it changed); apply to another facility; "Close this page".
- **Ways in.** Provider sign-in and provider enrollment ask for availability
  (`staff/clinician/ClinicianSignUpEntry.tsx`) and offer "Sign up as a
  clinician" only on `{ open: true }`, otherwise "Clinician sign-up isn't open
  yet"; both link the status page. Sign-in after a right password for an
  account with no active facility (`403 NO_ACTIVE_FACILITY_MEMBERSHIP`) keeps
  Identity's words and points an applicant to the status page. Enrollment says
  its administrator account cannot also hold a clinical role. On a staff
  product host or the admin site every clinician link goes to the main site,
  the only host whose Turnstile accepts the two actions.
- **Refusals.** Every code in the contract has words: intake closed, the rate
  limits (no countdown), the address in use (sign in, reset, status page),
  facility busy or unavailable, a signed-in browser, the email proof expired,
  the authenticator set up at platform sign-in, the 0088 codes (a refused code
  cleared at its field, an expired step opened again, an email proof already
  used restarted through P9), a changed application. A 503 or a network
  failure keeps the page and what was typed and signs no one out. Nothing is
  written to browser storage or the address; step headings take focus and
  errors are alerts; the CSS keeps both pages inside 320px.
- **Departures from the design.** The applicant authenticator is its own
  component reusing `src/mfa/`, not a generic `StaffMfaSteps`, so staff
  sign-in is unchanged. The entry says "Sign up as a clinician" as asked, not
  the design's "Apply to join your facility". Sign-in keeps Identity's detail
  for `NO_ACTIVE_FACILITY_MEMBERSHIP` and adds a line. The password fields use
  `@hid/ui` `Input`: the shared `PasswordInput` is on the unmerged branch
  `claude/turnstile-password-pwa-push`, not on `main`.
- **Evidence.** Each commit's tests failed first: the boundary test and the
  API module; the sign-up page's 42 tests and its route test; the status page's
  50 and its route test; 9 entry tests; 1 authenticator test (17 more cover
  0088 answers the page already handled). At each commit `audit:boundaries`,
  `typecheck`, `lint`, `npx vitest run`, `build:patient-web` and
  `audit:launch-build` pass. `npx vitest run`: `main` 150 files, 1957 tests;
  this branch 156 files, 2118 tests. The staff sign-in integration tests that
  list every request now stub the availability read, and the clinician pages'
  title checks wait for the title effect (one failed once under load).
- **Not verified.** Component tests with the network stubbed, against the
  backend branch's code and its RESULT notes; nothing was run in a browser,
  with an authenticator app, or against a running Identity.
- **Deploy order.** hid-system merges ADR-064 and deploys 0094 (renumbered),
  the role bootstrap and Identity; then this portal. Against an Identity
  without ADR-064 the availability read answers 404, so sign-up and the
  provider pages say sign-up isn't open yet, but the status page (always
  linked) says it couldn't load the applications, with Retry.
  Intake must stay off (`clinician_signup_enabled`) until the administrators'
  queue ships: without it no application can be approved.

## 2026-10-15: clinician self sign-up, the administrators' queue (hid-system ADR-064)

The same branch (`claude/clinician-signup-pages`) adds the platform console's
clinician verification queue, against hid-system's unmerged branch
`claude/clinician-self-signup` (`fa58e2b`): its RESULT contract §4.3 (A1-A5),
`ClinicianApplicationAdminService`, `admin-command-error.ts` and
`identity.admin_get_clinician_application` (C18). Until this, no application
could be approved.

- **Contracts.** Five admin routes (`admin.clinicianApplications`,
  `admin.clinicianApplication`, `admin.clinicianApplicationAttest`,
  `...Approve`, `...Reject`), each `platform.workforce.manage`, reached by the
  console through its `admin` grant only. `admin/api.ts` lists by state with
  the cursor and limit only when given, and sends the three commands through
  `adminApi.command` with `If-Match`, the submission's `Idempotency-Key` and
  the platform CSRF token.
- **Queue, `/admin/clinicians`** (`admin/ClinicianApplications.tsx`, "People
  and access", shown for `platform.workforce.manage`): Open (the three
  undecided states, oldest first) and each state, newest first, as
  `aria-pressed` filters kept in the address; Load more with that state's
  cursor. Each card: applicant, profession and regulator, licence and expiry,
  facility and organisation, dates, authenticator, and who recorded step 1
  ("You", with "Needs a different Super Admin").
- **Application, `/admin/clinicians/:applicationId`** (by ID only, never a
  name, email or licence in the address): every field in a `dl`; Identity's
  warnings in words; the account, its other facilities and its
  authenticator ("Set up on", "Not set up: step 1 is unavailable", "Set up
  after a password reset"); the facility with its CAC hint and its
  administrators "(not sufficient alone to confirm employment)"; the step-1
  record, the approval and the decision with both reasons.
- **Step 1 (A3)**, shown while the application is submitted and the caller's
  hint allows it (otherwise the reason in words): the licence, identity and
  employment checklist in fieldsets, the applicant's live code read out on
  the call (`autocomplete="off"`, so the browser never offers the reviewer's
  own one-time code), the evidence reference, the verification date and a
  reason. The date defaults to the earlier of the licence expiry and a year,
  is limited to the licence expiry and three years, and is sent as the end
  of that day in Lagos (`T23:59:59+01:00`), the cap the backend applies. A
  refused or rate-limited code clears and focuses only that field.
- **Step 2 (A4)** is never offered to the administrator who recorded step 1,
  whatever a hint says. It names the grant ("Grants Doctor at {facility} to
  {name}"), the role's permissions in plain words, and explains
  `CLINICIAN_APPLICATION_SECOND_ADMIN_REQUIRED` and an authenticator reset
  after step 1 (reject with "Other").
- **Reject (A5)**: the nine decision codes, each with the words the applicant
  will see (the status page's copy, now exported from
  `staff/clinician/copy.ts` as `decisionCopy`), an internal reason, and for
  `identity_not_confirmed` that the account cannot apply again, with a link
  to Users & roles to lock it.
- **Outcomes.** A focused notice, then the application is read again. A
  replay says it was already done with that submission; `VERSION_CONFLICT` or
  `CLINICIAN_APPLICATION_STATE_INVALID` reloads and says the application
  changed; an answer that was lost (a network failure or a 5xx) reloads and
  says the outcome is unconfirmed, never success or failure. The step-up
  repeats the same submission (same key and body), as everywhere in the
  console. `admin/problems.ts` words every refusal of the three commands and
  the workforce codes step 2 can return.
- **Controls.** `clinician_signup_enabled` gets a note on the Platform controls
  page (what it opens, and to open it only when the queue is staffed); it is
  turned on and off like any other control.
- **Departures from the design.** The code field is labelled "Applicant’s
  authenticator code" (the step-up dialog's own field is "Authenticator
  code"). C18 gives only a flag for a facility administrator with the
  applicant's name, so the warning names no administrator; the facility's
  administrators are listed below it. A retry after a lost answer is a new
  submission with a new key, as the console's other commands are; the
  reload shows whether the first went through. The Overview has no clinician
  tile.
- **An Identity without the queue.** Its bare `404 NOT_FOUND` (whose detail
  names the route) is read by `admin/api.ts`, on the list and on one
  application, as `CLINICIAN_QUEUE_UNAVAILABLE`, which says the queue is not
  deployed; the queue's own `CLINICIAN_APPLICATION_NOT_FOUND` is kept.
- **Evidence.** Failing first: the boundary test, three API tests and the
  problems test (`381561d`); the queue's 30 tests (the page missing), and the
  controls, navigation and route tests (`0b3b798`); the bare-404 API test and
  its problems row (`3c82383`). At each commit `audit:boundaries`,
  `typecheck`, `lint`, `npx vitest run`, `build:patient-web` and
  `audit:launch-build` pass. `npx vitest run`: before the queue 156 files and
  2118 tests; now 157 files and 2157 tests.
- **Not verified.** Component tests with the network stubbed, against the
  backend branch's code; nothing was run in a browser or against a running
  Identity, and no step was taken by two real administrators.
- **Deploy order.** As for the applicant pages: Identity with ADR-064 first.
  Against an Identity without it the queue says it is not deployed there.
  `clinician_signup_enabled` stays off until the release checklist's P25
  conditions hold; this queue was one of them.

## 2026-10-15: clinician self sign-up, review fixes (hid-system ADR-064)

The same branch (`claude/clinician-signup-pages`) after a review of its
applicant pages and a re-check against hid-system's review fixes on
`claude/clinician-self-signup` (`5dd639c` to `fc29731`, after the `fa58e2b`
the pages and the queue were built on; still not merged or deployed).

- **A changed password is a new submission** (`1464b59`). Identity's submit
  digest leaves the password out, so a retry with the same key and another
  password replayed the first submission and kept the first password. The
  key now follows a SHA-256 digest of the password as well as the details
  (only the digest is kept, in memory); a replayed answer says the
  application was received from the earlier attempt, with the password
  entered then.
- **Recovery codes of a lost activation** (`81de3f9`). P7 is the only answer
  with the ten recovery codes. When an activation went through but its
  answer was lost, the retry's `409 CLINICIAN_APPLICATION_AUTHENTICATOR_READY`
  now shows "Your authenticator is set up" and says the codes can't be shown
  again, before the person goes on.
- **Details changed during a facility search** (`c31d076`) are kept: every
  change to the details is made to the current value, so a late search
  answer no longer puts back the profession, licence, date or facility.
- **Focus after a refusal that keeps the form** (`33d962c`): the cleared
  password field (sign-up submit); the facility search, the licence number or
  "Send application" (apply to another facility); the not-open screen's
  heading, with why, when sign-up closes after the page opened.
- **Close the page after sign-up** (`932cfde`). The last sign-up step says the
  page stays open on this device for up to 30 minutes and offers "Close this
  page" (P15), as the status page does.
- **Status page** (`73f81c8`): a 401 after an outage on a first visit shows the
  form with nothing said (the "closed after 30 minutes" notice is only for a
  page that held a capability); Retry meeting the same failure says it again
  and gives focus back to Retry; a failed close says so beside its own button.
- **hid-system's review fixes** (`7387c94`): `403
  CLINICIAN_APPLICATION_STAFF_SIGN_IN_REQUIRED` (a reset authenticator of an
  approved clinician or staff member) gives Identity's fixed words at the
  status code check (P11), activation (P7) and a new step (P9) instead of an
  outage message; `403 CLINICIAN_APPLICATION_ACCOUNT_INELIGIBLE` on a read
  (P12) or a withdrawal (P13) leaves for the email form saying the account
  can't be used, with no Retry. The queue needed no change: no admin answer
  changed shape, and step 1's concurrent replay and refusals before the code
  are answers it already handles.
- **Evidence.** Failing first per commit: 1 (`81de3f9`, two more tests cover
  behaviour already there), 1 (`c31d076`), 13 (`33d962c`), 2 (`932cfde`), 4
  (`73f81c8`, a fifth guards a case already right) and 6 (`7387c94`). At each
  commit `audit:boundaries`, `typecheck`, `lint`, `npx vitest run`,
  `build:patient-web` and `audit:launch-build` pass. Two full runs each had one
  failure in a file this branch does not change (`FieldProblemsPerForm`,
  registration; `StaffMfaRequired`, the facility switch's request order);
  each passed alone three times and in the full rerun before the commit.
  `npx vitest run`: 157 files and 2191 tests (2157 after the queue).
- **Not verified.** As before: no browser, no running Identity, no
  two-administrator run.

## 2026-10-15: clinician self sign-up, second review fixes (hid-system ADR-064)

The same branch (`claude/clinician-signup-pages`) after a second review of
the applicant pages and the queue. Ten findings, all minor; each was checked
against the code (and the backend branch where it mattered) before it was
fixed.

- **Licence dates in Lagos** (`f105895`). Identity refuses a licence date not
  after today, or later than today plus five years, in Africa/Lagos (0094, P4
  and P14), after it has charged the network's submit quota. The details step
  took "today" from the device; it now takes it in Lagos (the queue's
  `lagosToday`, moved to `staff/clinician/copy.ts`), and five years from
  29 February ends on 28 February, as Postgres adds the interval.
- **Focus** (`3a7e2c6`): the withdraw dialog's button is only marked disabled
  (`aria-disabled`) while its request runs, so a browser no longer drops focus
  outside the modal dialog (Tab and Escape were lost after a refused
  withdrawal); "Use a different email" gives focus to the email step on both
  pages; Cancel in "Apply to another facility" gives it back to the button
  that opened the form; sign-up's availability Retry gives it to the step
  shown next.
- **A change said when the list can't be read after it** (`b1fb0fa`): a
  withdrawal (P13) or a new application (P14) that went through is said, and
  shown as Identity answered it, beside the load failure and its Retry.
- **Authenticator setup from the list** (`a901cd1`) when the account must
  enrol but no application waits for it (a reset after submitting, or its
  waiting applications closed): the list says so and offers "Set up
  authenticator".
- **Close waits for the apply form** (`a47f3ce`): "Close this page" and the
  list's Retry are disabled while another application or a facility search
  is being sent, so a late answer no longer reaches a closed page.
- **Close at the authenticator step** (`3429610`): both pages offer "Close
  this page" (P15), with the 30-minute warning, below every authenticator step
  but the recovery codes; an authenticator answer that arrives after closing
  changes nothing.
- **The queue**: a client-side timeout (`HidApiError` 408 `REQUEST_TIMEOUT`)
  on step 1, step 2 or a rejection is reloaded and said unconfirmed, as a lost
  answer is (`a674e82`); approve and reject say what they still need beside
  their disabled button, tied to it by `aria-describedby`, as step 1 did
  (`aecf657`).
- **Evidence.** Failing first per commit: 2 (`f105895`), 5 (`3a7e2c6`), 2
  (`b1fb0fa`), 2 (`a901cd1`, a third guards a case already right), 2
  (`a47f3ce`), 7 (`3429610`), 3 (`a674e82`) and 2 (`aecf657`). At each commit
  `audit:boundaries`, `typecheck`, `lint`, `npx vitest run`,
  `build:patient-web` and `audit:launch-build` pass. Two full runs each had one
  failure that passed alone and in the full rerun before the commit:
  `FieldProblemsPerForm` (registration, not changed here), and the queue's
  replayed step 1 and step 2 test, which typed into step 2's form before the
  reload drew it; it now waits for the form (`a674e82`). `npx vitest run`: 157
  files and 2217 tests (2191 before).
- **Not verified.** No browser (the focus a browser drops from a disabled
  button is reasoned from the HTML focus rules; jsdom keeps it), no running
  Identity, no two-administrator run.

## 2026-10-16: clinician self sign-up after main's #56 and #57, and hid-system's second review round (`9e981e4`)

The same branch (`claude/clinician-signup-pages`, not pushed), with `main`
`a59b23a` merged in and the pages and queue re-checked against the backend
branch `claude/clinician-self-signup` from `fc29731` to `9e981e4` (its second
review round: `e57aa98` to `9e981e4`, read in `services/identity-api` and
`docs/INTERFACE_CONTRACT.md`). The backend branch is still not merged or
deployed.

- **Merge of `main`** (`1b93602`, a merge commit; no rebase). Conflicts, each
  resolved keeping both sides: `admin/problems.ts` (the queue's codes and the
  designation panel's `FACILITY_NOT_ACTIVE` and `ADMIN_FACILITY_NOT_FOUND`),
  `admin/style.css` (both blocks), `__tests__/UnifiedPortalRoutes.test.tsx`
  (the clinician availability mock and main's participating-facilities mock)
  and this log (main's entries first, then the clinician ones). One merge that
  applied cleanly needed a change: this branch lists the public site's
  enrollment routes instead of granting the whole service, so main's four new
  patient routes (`enrollment.holder`, `holderVerify`, `facilityCode`,
  `participatingFacilities`) were added to that list, which the public site
  could reach on `main` (`packages/contracts/src/boundaries.ts` and its test).
- **The intake gate before the capability** (backend `354917c`). P3, P4 and
  P14 now answer a closed intake (`503 CLINICIAN_SIGNUP_CLOSED`) before they
  read the capability, whatever cookie is sent or missing, so the answer no
  longer shows that the page is still open. Sign-up's facility search keeps
  the details and says to try again later, as its submit did; the status
  page's "Apply to another facility" closes (what was typed is kept), the
  applications are read again, and the status line says no application was
  sent. That read shows the email form if the page has closed meanwhile, or
  the list with "New clinician applications aren't open right now." in place
  of the apply button; if it fails, the list stays with that change and the
  failure's Retry (`47b604c`). "Close this page" and the list's Retry wait
  for that read, as they wait for the form's own requests, so its answer
  never reaches a closed page (the commit after `d14bff2`).
- **Five hashed submissions per draft** (`8dac32f`). P4 answers `401
  CLINICIAN_APPLICATION_SESSION_INVALID` once a draft has had five
  submissions hashed, as it does for an expired draft; the page cannot tell
  them apart, so "Confirm your email again" now says the confirmation "lasts
  an hour and covers up to five attempts to submit" (`47b604c`). P4's 400 and
  409 refusals are answered without hashing and the draft stays usable: the
  page already kept the step for them, and a replay (not hashed) still shows
  "already received ... with the password you entered then".
- **The caps where the application is created** (`b13410e`). A `429
  CLINICIAN_APPLICATION_RATE_LIMITED` at P4 or P14 can now be the platform's
  daily cap met inside the creating transaction (nothing is created), so it
  is said as "Too many applications have been sent, from your network or to
  Health ID today", with the details kept (`47b604c`). `409
  CLINICIAN_APPLICATION_FACILITY_BUSY` held under concurrency changes no
  answer: both pages already said it and kept the form.
- **Step 1's pre-check** (`b8c5739`). Before the applicant's code is checked,
  step 1 now also refuses the request's own fields (`400
  CLINICIAN_APPLICATION_COMMAND_INVALID`: `validUntil` range and the licence's
  end, the checklist, a blank evidence reference or reason), a key already
  used for a credential attestation (`409 IDEMPOTENCY_CONFLICT`), and an
  account or staff record the attestation cannot be recorded for (`409
  WORKFORCE_ACCOUNT_INELIGIBLE`, `409 WORKFORCE_STAFF_INELIGIBLE`, `404
  WORKFORCE_STAFF_NOT_FOUND`). The console says for each that nothing was
  recorded and the code was not checked (so it did not count against the
  applicant), keeps the code and the form, and names the next step; a `404`
  no longer shows Identity's bare detail (`8ac7106`).
- **`403 CLINICIAN_APPLICATION_STAFF_SIGN_IN_REQUIRED`** (round 1, unchanged
  by round 2) now has its next step: at the status page's code check (P11) the
  code step gives way to "Your authenticator can't be set up here" with a link
  to provider sign-in and "Check another email address"; the authenticator
  step's blocked screen (P7, P9) links to provider sign-in for this answer
  only (`47b604c`).
- **Unchanged by round 2, checked:** P3's `409
  CLINICIAN_APPLICATION_REQUIRES_SIGN_OUT` for a draft in a signed-in browser
  (now after the gate; the same words); P5-P13's `401` for a missing or
  malformed cookie (already "this page closed", or the email form before a
  capability was held); P4's `400 PASSWORD_INVALID` and pairing refusal moved
  to the body checks (the same answers); the SQLSTATE assertions of
  `1e15213` and the tests of `c1af25a` and `c64909f` (backend only).
- **Past `9e981e4`, not handled here.** The local backend branch has since
  merged hid-system `main`, renumbered its migration to `0096` (`168f64d`) and
  answers P3's spent search budget with `429
  CLINICIAN_APPLICATION_SEARCH_LIMITED` and no `Retry-After` (`7cd8038`, head
  `1d6ff6f`); the search would show that code's fallback, "We couldn't search
  for facilities right now. Try again." (OPEN-QUESTIONS).
- **Evidence.** Failing first: 5 for the console (`8ac7106`), 11 for the
  applicant pages (`47b604c`: 3 sign-up, 6 status page, 2 authenticator) and
  2 for Close during the read after intake closed. At each commit
  `audit:boundaries`, `typecheck`, `lint`, `npx vitest run`,
  `build:patient-web` and `audit:launch-build` pass. `npx vitest run`: 172
  files and 2389 tests after the merge, 2394 after the console, 2399 after
  the pages, 2401 after the Close fix. The first full run after the merge had one failure,
  `OcrFields.test.tsx` "NEW-OCR-CREATE-DISABLED" (not changed here), which
  passed alone and in the full rerun.
- **Not verified.** No browser, no running Identity (with or without the
  clinician routes), no two-administrator run, and no run against the backend
  branch's head past `9e981e4`.

## 2026-10-16: clinician facility search once its searches are used up (hid-system `7cd8038`)

The same branch (`claude/clinician-signup-pages`, not pushed), from a review
finding against the backend branch's local head `1d6ff6f`, which contains
`7cd8038`. That head is not pushed, merged or deployed.

- **The refusal.** P3 allows 30 searches per capability: a sign-up draft or
  the status page's ready capability. The 31st search now gets `429
  CLINICIAN_APPLICATION_SEARCH_LIMITED` with no `Retry-After` ("Too many
  searches in this session. Verify your email address again to continue.").
  Before `7cd8038` it was `429 CLINICIAN_APPLICATION_RATE_LIMITED` with
  `Retry-After: 3600`. The searches never come back for that capability.
  Neither page took this code over, and `refusalCopy` has no entry for it, so
  both said "We couldn't search for facilities right now. Try again." A retry
  could never succeed.
- **The fix** (`b10d11a`). The facility search now handles the code after the
  page's own refusals and before `refusalCopy`. It turns Search off for that
  capability and shows the page's words for spent searches:
  - Sign-up: "You've used all the facility searches for this email
    confirmation. To search again, confirm your email again: your details stay
    on this page." "Confirm email again" (`confirmEmailAgain`) is offered
    beside the search.
  - Status page: "You've used all the facility searches for this page. To
    search again, close this page, then enter your email for a new code; what
    you've typed here isn't kept." "Close this page" is still below the list.

  A facility chosen before then can still be continued with (sign-up) or sent
  (status page). After a new email confirmation the search is offered again,
  and the details are kept. The network quota's `429
  CLINICIAN_APPLICATION_RATE_LIMITED` (`Retry-After: 86400`) keeps "Too many
  searches. Try again later." The `enrollment.clinicianFacilitySearch`
  registry note names the 30-search limit and the code.
- **The rest of the backend past `9e981e4`, for the applicant routes.**
  Between `9e981e4` and `1d6ff6f`, `clinician-application.service.ts` changes
  only this answer and a migration number in a comment;
  `clinician-application.controller.ts` and the clinician DTOs do not change.
  `0096_clinician_self_signup.sql` is `0094` renumbered.
  - The merged launch fixes name a refused nested field by its dotted path.
    That changes nothing the pages read, because they read no field list from
    `VALIDATION_FAILED`.
  - The merged launch fixes also change the `Retry-After` values. That changes
    nothing either, because the pages show no countdown.
  - The console's queue was not re-checked past `9e981e4`.
- **Evidence.**
  - Failing first: 3 tests (sign-up 2, status page 1), each failing on the
    fallback words or the missing "Confirm email again". A fourth test
    (sending a facility already chosen on the status page) passed before the
    fix and guards that path.
  - The status page test waits for "Close this page" to be enabled before
    pressing it. Close waits for the search's answer, which reaches the page
    in an effect after the form draws. Without the wait, the test failed
    once in four runs.
  - At each commit `audit:boundaries`, `typecheck`, `lint`, `npx vitest run`,
    `build:patient-web` (local environment) and `audit:launch-build` pass.
  - `npx vitest run`: 172 files and 2405 tests (2401 before).
- **Not verified.** No browser, no running Identity, and no 31st search
  against a real capability.

## 2026-10-13: one Turnstile check per submission, password Show toggle, installable portal, web push readiness

Branch `claude/turnstile-password-pwa-push`, from `main` `077b85c`. Not merged:
the product owner asked that new work stay on branches until the staging
integration is finished. hid-system was only read (`b69a6ab`). Four read-only
audits, each checked by a second agent, came first.

- **Turnstile appeared twice** on the patient enrollment page's NIN step whenever
  Google sign-up was configured. The NIN form (action `patient-enrollment`) and
  the Google section (`patient-login`) each rendered a widget. hid-system pins
  each endpoint to its own action, and tokens are single use, so both checks
  are needed, but not together. This was not a React mounting fault: each
  widget renders once into its own container, under StrictMode too. The NIN step
  now shows one path at a time. "Continue with Google" replaces the NIN form and
  its check with Google's, and "Verify your NIN without Google" brings back the
  form with a fresh check. Other findings:
  - The provider and administration sign-in pages added their own copy of
    Cloudflare's script, two under StrictMode and three after moving between
    portals before it loaded. They now share the portal's loader, which also
    removes a failed script so the next page retries, and reports a script
    that loaded without Turnstile.
  - The shared widget no longer re-renders and drops its token when a page
    passes a new callback.
  - On the public site, the demo dialog rendered its check while closed, so
    `/provider/complete` had a second, hidden widget, and a dialog closed after
    its check was solved could not be sent when reopened. The check now exists
    only while the dialog is open.
  - A blank Google client ID counts as none, on every page that offers Google.
  Regression tests: `TurnstileOnePerPage.test.tsx`, `TurnstileScriptOnce.test.tsx`
  and `DemoDialogTurnstile.test.tsx`.
- **Password visibility.** `@hid/ui` `PasswordInput` puts a Show button beside
  the field, never inside its label (inside it, Chromium names the field
  "Password Show password"). The button's name stays "Show password", and
  `aria-pressed` says whether the password is shown. Showing the password
  changes only how it is displayed, a pointer press leaves focus in the field,
  and the caret keeps its place. The field is masked again when its form is
  sent, the page is left, or the person switches to another tab or app; Edge's
  own reveal button is hidden. Where a form has two password fields, each toggle
  is named for its own field. It is used on all nine password fields, on eight
  screens; PIN and NIN fields are unchanged. In headless Chromium 141 with the
  real component:
  - a mouse click and a touch tap both kept the caret (typing after Show gave
    `abcXYdef`);
  - Tab reached the toggle and Space showed the password;
  - Enter in the field submitted and masked it again;
  - the field was named "Password" and the toggle "Show password", with its
    pressed state exposed;
  - a page hide masked the field at once.
- **PWA.** Nothing existed before.
  - The portal now has a web app manifest (`health-id.webmanifest`, standalone,
    `start_url` `/`), icons cropped from the supplied mark, a theme colour and
    an apple touch icon.
  - The public site has a tab icon and an apple touch icon, but no manifest.
  - Health ID registers no service worker, and nothing is kept offline.
  - Both apps serve `/service-worker.js`, which only retires an earlier HID
    worker: it deletes the `hid-` caches and unregisters itself. It takes over
    at once, so an open hid-system EHR tab, which reloads when its worker
    changes, reloads once. A HID worker was observed on the apex on 2026-10-13
    with a read-only request (cache `hid-static-v2026-04-29-1`); the apex must
    answer that path itself, not redirect it (hand-off D1).
  - ESLint now forbids service worker registration, the Cache API, push
    subscription, system notifications and notification prompts, where they are
    used plainly, through a property or by destructuring; computed or aliased
    access is left to review. The hand-off had claimed lint already forbade
    them; it covered only browser storage and IndexedDB.
  - Chromium 141 reported no installability errors for the built portal, with
    no service worker registered.
- **Web push.** hid-system has no route that accepts a registration (hand-off
  B15), so the portal offers no push and asks for no permission. B15 gives the
  contract for the backend owner. It assumes FCM, as accepted ADR-033 requires,
  and covers configuration, registration, status, removal, sign-out
  revocation and generic, PHI-free delivery.
- **Review.** A second review, by area, each finding checked by another
  agent, found nothing blocking. The minor findings it confirmed are fixed:
  - patient sign-in still read a blank Google client ID as set;
  - after "Check again" on the Google path, focus fell to the page;
  - the password was masked on leaving the page but not on switching tabs;
  - a password field was lighter than the field above it, and taller beside it
    on the provider and administrator pages;
  - Edge showed its own reveal button as well;
  - the lint rules missed `window.Notification`, destructuring and
    `new Notification`;
  - the retirement script's comment said it reloads nothing, though EHR reloads
    on a worker change;
  - several doc statements and citations were corrected, including D6 on CSP
    and the apex redirect, which must answer `/service-worker.js` rather than
    redirect it;
  - B15 gained the migration it needs, a named transport, the idempotency
    refusals and a decision item, E21.
  Real-browser check (Chromium 141, built portal): the password field matches
  the field beside it in weight and height on the patient (600, 46 px),
  administrator (700, 38 px) and provider (400, 40 px) sign-in pages, with no
  sideways scroll at 320 px.
- **Evidence.** Each behaviour change has a test that failed first. At the
  branch head every gate passes:
  - `audit:boundaries`, `typecheck` and `lint`;
  - `npm test`: 147 files, 1878 tests. One of three full runs failed two OCR
    focus tests (`OcrFields`, `OcrFocus`), which pass alone and in the other two
    runs. This branch does not touch them or `staff/focus.ts`. The same test
    failed once in CI on Health-id #51. A suspected cause, not reproduced:
    `useFocusById` clears its request with `setRequest(null)`, which can drop a
    newer request; it is left for its own change;
  - both builds: each contains `service-worker.js` and its icons, and the
    portal's also contains `health-id.webmanifest`;
  - `npm audit`: 0 vulnerabilities.
- **Not verified.** Firefox, Safari and iOS, screen readers, installation on a
  real device, and anything deployed or against a live hid-system.

## 2026-10-15: Google's script loader left out of a build without a client ID

A review against hid-system `main` `94889fd` found that this branch's portal
build kept Google Identity Services (`accounts.google.com/gsi/client`,
`google.accounts.id`) with no `VITE_HID_GOOGLE_CLIENT_ID`. The branch had
moved the Google check into `googleClient()`, a function the bundler cannot
fold, so `GoogleButton` and its loader stayed in the bundle. hid-system's
staging step (`infra/cloudflare/scripts/health-id-artifact.mjs`) refuses any
build that carries them, and Google sign-in is off at launch.

- Each condition that renders `GoogleButton` (sign-in, enrollment, the Settings
  link card) tests `import.meta.env.VITE_HID_GOOGLE_CLIENT_ID` inline as well,
  as `main` did. A blank ID still counts as none at run time.
- **Evidence.** Failing first: the build without a client ID carried the loader
  in `assets/index-CzvMHzDs.js` (the rules of Health-id #55's
  `audit:launch-build`, Google only). After the change it carries none, and a
  build with a client ID still carries it. Gates: `typecheck`, `lint`,
  `audit:boundaries`, `npm test` (147 files, 1878 tests) and
  `build:patient-web` pass.
- **Still refused by staging.** This branch's build also contains
  `service-worker.js`, `health-id.webmanifest` and `icons/`, which the staging
  step refuses (ADR-052: the portal registers no service worker and is not
  installable). The PWA part waits on the owner's decision and that hid-system
  change (D6), as recorded above.

## 2026-10-16: Clinician sign-up references follow hid-system's renumber (ADR-066)

hid-system `main` `60b4d12` merged #90 (migration 0095, ADR-064: Novu receives
the patient's verified email) and #91 (0096, ADR-065: patient record release).
The clinician sign-up backend, D-Eminence/hid-system#87, was renumbered on top:
migration `0098_clinician_self_signup.sql`, decision record ADR-066, release
row P37 and staging row S4z. Its routes and answers did not change.

- Every Health-id reference to the clinician decision record now says ADR-066
  (code comments, tests, the console's "no clinician queue" message, and the
  docs other than this log's history). ADR-064 now names hid-system's Novu
  change, so the old references would have pointed at the wrong record.
- The clinician control note names 0098, and the test reasons name P37.
- OPEN-QUESTIONS and BACKEND_OWNER_HANDOFF §12 record that #87 is pushed and
  open, not merged or deployed.
- No behaviour changed: only text and comments.

## 2026-10-16: Fixes to the newly merged features, with Health-id #68 merged in

Branch `claude/recent-features-fixes`, from `main` `4113531`. It reviews what
merged today: #59 (the new sign-in and sign-up pages, the "Set up your
facility" redesign, Plan & billing, the navigation fix, the Blog and Earn with
Health ID), #60 (one Turnstile check per page, the password Show toggle and the
installable portal) and #61 (the staging pipeline, support and patient chat,
imported records and hospital chat). The review was made against hid-system
`main` `51047e2` and re-checked at `585ef8d`.

Health-id #68 ("Clean up Earn with Health ID", `origin/claude/earn-cleanup`
`214a23d`) is another contributor's open PR. It is not edited: it is merged
into this branch (`ac3d7b1`), and the referral fixes sit on top of it.

- **Staging refused every portal build (blocker).** #60 left
  `<meta name="theme-color">` in `apps/patient-web/index.html`.
  - **Why it was refused.** hid-system's staging step allow-lists the shell
    (`health-id-artifact.mjs`, `inspectIndexHtml`): a meta may only be a
    charset, or a viewport or robots name. So the step refused the build for
    www and admin in every environment, and none of the new sign-in and
    sign-up pages could reach production.
  - **Fix.** The tag is removed. `audit:launch-build` now also runs that shell
    allow-list, copied from `51047e2`. It depends only on the HTML and the
    file list, not on the host, as the script's header used to claim.
  - **Check.** Main's build was refused for this one reason. A production-shaped
    build of this branch is ACCEPTED (21 files) for www and admin by
    hid-system `main`'s own `inspectHealthIdBuild`. That build used
    `VITE_HID_ENVIRONMENT=production`, the host's own origin, a `0x` Turnstile
    key and no Google client ID.
- **Charts called routes hid-system main does not serve (major and minor).**
  - **What happened.** #61 mounted imported medical history and "Ask about this
    patient" on every chart for `ehr.note.read`. On `main`, ehr-api answers
    `GET /ehr/patients/:id/imported-records` and `/ehr/patients/:id/chat*` with
    404. So each production chart showed "Cannot GET /api/v1/ehr/patients/…"
    in an alert, and an assistant that could not load.
  - **Fix.** Each feature is now mounted only when its build flag is exactly
    `true`: `VITE_HID_IMPORTED_RECORDS_ENABLED` or
    `VITE_HID_STAFF_PATIENT_CHAT_ENABLED` (`staff/stagingOnlyFeatures.ts`).
    No launch build sets either, and the build compiles each check to `false`.
  - **Registry.** The registry now records record chat, support chat and
    imported records as `proposed`, not served by `main`.
- **Referrals were invisible in the console (major).** The admin list returns
  each request's phone, role, organization type, message and source, but the
  console showed none of them. A referral therefore read like the referrer
  booking a demo. Demo requests now mark a referral, and show the phone and
  role, the facility type, and the message with its lines. An ordinary
  request's notes now show too.
- **Referral form (PR #68 and older, minor).**
  - **Stale security token.** Back or Change removed step 2's Turnstile widget
    but kept its token, so Send went out with a token that could have expired.
    The shared widget now clears its token when it is removed.
  - **Widget too wide on phones.** The widget measured 300px in a 238px slot at
    a 320px screen. It now uses the compact widget below 300px, as the portal
    does.
  - **Email check looser than the backend's.** It now follows validator's
    `isEmail`, as hid-system's `@IsEmail()` does. 300,000 generated addresses
    gave the same answer as hid-system's own validator. The demo form and
    facility completion's start use the same check.
  - **Refused fields.** A `400 VALIDATION_FAILED` now marks and focuses the
    referral field it names.
  - **Facility type.** The referral now sends it as `organizationType`.
- **Evidence.** Every change has a tests-only commit that failed against the
  code before it, then the fix. Gates at the head:
  - `audit:boundaries`, `typecheck` and `lint` pass;
  - `npx vitest run`: 204 files, 2687 tests;
  - `build:patient-web` passes;
  - `audit:launch-build` passes (22 files);
  - `build:public-web` passes. It was run in an export of the branch with real
    `node_modules`, because Turbopack refuses this checkout's `node_modules`,
    which link outside the workspace.
- **Not verified.** There was no browser run: the compact widget and the
  console's layout were checked in jsdom and against the CSS. The staging
  pipeline's builds were not run, and nothing was deployed.
- **Observed, not changed.** The portal's `publicEnvironment.ts` does not read
  `VITE_HID_PATIENT_CHAT_ENABLED`, `VITE_HID_SUPPORT_CHAT_ENABLED` or
  `VITE_HID_SUPPORT_CONTACT`. So patient chat and support chat are off in every
  portal build, staging included, whatever `config/staging.json` says. This
  fails closed; see OPEN-QUESTIONS.

## 2026-10-17: main's CI flake, and hid-system's merges checked against Health-id

- **CI on `main`.** The run for #69's merge (`cf99479`, run 38983273017) failed once, in `FieldProblemsPerForm.test.tsx` ("a refusal in one case's review form does not follow to the next case loaded"): a `waitFor` of the default one second, on a slow runner. The same test passed on #69's own run, and 6 of 6 times locally with the CPU loaded, so it is a timing limit, not a regression. Its two waits now allow five seconds.
- **hid-system merged** #80, #83, #87, #88, #94 and #95 into `main` (`41542fc`). The clinician sign-up routes in Health-id's registry (17 applicant routes and 5 console routes) match the backend's controllers by method and path. Record chat and imported history are served under a different contract from the one #61 was built for; OPEN-QUESTIONS has the differences.
- Not run: a browser, a live Identity, and the staging pipeline's builds on this change.

## 2026-10-17: patient record chat and imported history follow hid-system main

- **Why.** hid-system `main` serves both under different routes and shapes from the staging branches #61 was built for (#94, ADR-067, 0099; #95, ADR-068, 0100). The earlier entry records the differences.
- **Chat.** New contract and client for availability, the notice, the idempotency key, the four answer statuses with blocks, sources and coverage, and history (read, clear). New screen pieces `ChatAnswer`, `chatErrors` and `chatNotice`. The old chat contract moved to `stagingChat.ts` and its screen to `StagingChat.tsx`, unchanged, for the hospital chat. Nothing was deleted.
- **Imported history.** Paged patient and staff reads, the patient's sharing choice, and a staff view mounted for `ehr.imported-history.read` under direct care. The old `/imported-records` parser and attachment code stay for the staging routes.
- **Registry and boundaries.** Six served routes are `surface-verified`; the staging-only routes stay `proposed`, with a note that they are served by hid-system staging branches and not `main` (`41542fc`).
- **Flags.** `VITE_HID_PATIENT_CHAT_ENABLED` is now read.
- **Tests.** About 70 new cases (`Chat`, `ImportedHistoryServed`, `publicEnvironment`, `patient-record-chat`) and updated ones; the old chat test is kept as `StagingChat.test.tsx`.
- **Not verified.** No browser run and no live backend; the chat notice text is a draft for the owner or DPO.

## 2026-10-17: staff "Ask about this patient" follows hid-system main (ADR-069)

- **Why.** hid-system main now serves it (0101), on the record chat module of #95; the staging branch's embedding design was not ported. Health-id's chart used the staging contract (`ready | preparing`, no notice, no key).
- **Change.** `StaffRecordChat` and its API calls (`recordChatAvailability`, `recordChat`, `recordChatHistory`, `clearRecordChatHistory`), a clinician notice draft, `staffAskFailure` and `staffClearFailure`, and the chart gate (`ehr.record-chat.use`, direct care). The registry marks three routes served; availability may carry `withheld`. The old screen is kept as `StagingStaffPatientChat` with its test, unmounted. Nothing was deleted.
- **Tests.** About 40 new cases (component, API, contract and registry, chart gating).
- **Not verified.** No browser run and no live backend; the notice text is a draft.


## 2026-10-24: facility self sign-up on Novu (P4)

- **Why.** The owner said yes to facility self sign-up (D14): a hospital, laboratory or pharmacy signs itself up through "Set up your facility", with no administrator approving it first, and finishes by setting a password, not an authenticator. Novu (the production backend) gains main's provider-enrollment routes, closed by the platform control `provider_self_service_enabled`; support reviews each new facility within a working day ("alert + daily review").
- **The link.** "Set up your facility" on a staff product host (ehr, lab, pharmacy, migrate, outreach, admin) opens the main site's `/provider/enroll`, because Identity accepts the `provider-enrollment` check on app.* and staging.* only; the page itself, opened on a product host, links there too (`providerEnrollmentHref`).
- **The page on a Novu build.** Three steps (Organization, Email confirmation, Password); availability is asked on opening and a closed sign-up says so with support's address; refusals are said by code; any status of 500 or more, or the gateway's `UPSTREAM_UNAVAILABLE`, is "temporarily unavailable" after availability is asked again (the gateway replaces every 502, 503 and 504 body, so the closed gate is a 423); recovery at activation; a 35 s start; "Send a new code" after `resendAfterSeconds`; where staff sign in next time; and what each product's administrator really gets (the Provider Portal; no clinical, Laboratory, Pharmacy or migration workspace and no staff accounts yet). A main-v1 build keeps its authenticator step.
- **Console.** "New facility sign-ups" (`/admin/self-service-facilities`, Novu only) lists them for support, with "Mark reviewed" (a note, If-Match) and links to suspend the facility and disable its administrator through the existing pages.
- **Registry.** The availability read and the two console routes are `proposed` (Novu only); the three enrollment routes' notes say what Novu answers.
- **Not verified.** No browser run and no live Identity: the backend is not deployed. Component, API and contract tests only.

## 2026-10-24: facility self sign-up, fixes from the review (P4)

- **The organization is shown before the account is made.** Activation creates the organization under the legal name QoreID gives for the CAC number and binds that number, so one mistyped digit could register another, real company. After the email is confirmed, the page reads the organization's legal name (`GET …/provider-enrollments/profile`, `enrollment.providerProfile`, proposed: Identity does not serve it yet; a name in verify's answer, or the governed completion's `fields.companyName.value`, is read too). The password step says "You're registering <legal name>, CAC number …" (the CAC number alone while Identity says no name) and offers "This isn't my organization", which goes back to the details to correct the number. The console's review copy says a mistyped CAC number can sign up another company.
- **"Start again" with other details.** An open sign-up keeps its email, administrator name and facility type for its CAC number and product until it lapses, 24 hours after it started (0086, A8); support has no command to end it sooner. The details step now says so when they are changed, offers the first ones back, does not send a changed name or type Identity would drop, and answers another email's 409 `PROVIDER_ENROLLMENT_REQUIRES_REVIEW` with when it can be used. The general `REQUIRES_REVIEW` and `PROVIDER_EMAIL_ALREADY_REGISTERED` copy names the 24 hours; the fine print no longer promises a review before activation. Main-v1 keeps its words (main has no lapse).
- **Codes.** Identity sends at most 5 codes an hour and 15 a day for one sign-up, and past that still answers a start with a challenge that has no code. The page stops offering "Send a new code" there, says why and when, and a "Start again" with the same details goes back to the last code.
- **429 `QOREID_RATE_LIMITED`** at the start waits a minute with the page's own words, as for an outage.
- **Sign-in on a product host** lands on the host's page only when the working facility can use it: a self-signed-up administrator on the EHR site lands on the Overview, not on the Clinical record. A page to return to is kept as before. The provider sidebar's list moved to `staff/navigation.ts` for this.
- **Follow-ups outside this repository:** Identity's `…/profile` route (or the name in verify's answer); an admin command that unbinds a mistakenly registered CAC number and frees its email (SPEC §8 item 3); a distinct answer from Identity when a start sends no code.

## 2026-10-24: facility self sign-up matches the backend's second contract (P4 round 2)

- **Why.** The backend's round 2 ("Website contract v2") answers what round 1 had to guess: availability says why sign-up is not open, `GET …/provider-enrollments/profile` is served, a start says whether it sent a code, and support can release a wrong sign-up and see and reject open applications.
- **Availability's reason.** `{ open: false, reason: 'closed' }` (or no reason, as before round 2) shows the closed notice; `reason: 'unavailable'`, or any other reason, shows "Facility sign-up is temporarily unavailable" with "Try again", never "isn't open". After an outage, only a clear `closed` turns a step's "temporarily unavailable" into the closed notice. After an activation whose answer was lost, a closed sign-up says "Your account may already be ready" instead of the closed notice.
- **The password step.** It reads `…/profile` and shows the verified legal name, the CAC number as Identity holds it (as entered) and the administrator the account will keep, and uses the profile's email for the sign-in hint. A 404 still shows the CAC number alone; a fault says the name could not be loaded and offers "Try again" without stopping the account; a 401 goes back to the details and a 423 shows the closed notice, as activation would. Verify's answer and the governed completion's shape are no longer read for a name. "This isn't my organization" is unchanged.
- **No code sent.** A start that answers `codeSent: false` is never described as a sent code. With a code in force, the code step names it and says why no new one was sent ("less than a minute ago", or "as many as we can for now"); with none, the details step says so and waits for `resendAfterSeconds`, which is no longer clamped to 10 minutes (it can be about a day). On these answers the page counts no codes itself and needs no wait after "Start again" or an expired session; main's answers (no `codeSent`) keep the round-1 behaviour.
- **Honest waits.** Round 2's backend refuses another email for an open sign-up and, after it closes, the same email or network for 7 days, and lets a changed administrator name or facility type through with the next code. The copy no longer promises a 24-hour wait (the "another email" note and 409, `PROVIDER_ENROLLMENT_REQUIRES_REVIEW`, `PROVIDER_EMAIL_ALREADY_REGISTERED` on Novu), and a changed name or type is sent. Main-v1's words are unchanged.
- **Console.** On "New facility sign-ups": "Release this sign-up", offered only with `platform.facility.manage` once the facility is suspended and the administrator's account disabled (a note says which step is missing), with what it does, a reason of 8 to 500 characters, a confirmation, and If-Match; a refusal that means the list is stale (version, already released, not found, still active) reads the list again and says why. Released sign-ups show as released with their reason and are not counted as waiting. A fourth view, "Open applications", lists unactivated self-service applications (legal name, CAC hint, product, administrator, CAC check, email confirmed, submitted, and until when it holds the CAC number), with "Reject" (reason, If-Match) for `platform.facility.manage`.
- **Registry.** `admin.selfServiceFacilityRelease`, `admin.selfServiceApplications` and `admin.selfServiceApplicationReject` are added (`proposed`, Novu only); the availability, start, profile and list notes say what round 2 answers.
- **Not verified live.** Component, API and contract tests; no run against a deployed Identity.

## 2026-10-25: facility self sign-up, fixes from the round 2 review (P4)

- **A changed facility type or administrator name with no code sent.** Novu stores a start's type and name only with a code it sends (0086, R6); a start that sends none (`codeSent: false`, within a minute or past a limit) leaves the code in force with the type and name it was sent with, and the account would take those. The page records what each code it sent carries. When a start sends no code for a changed type or name, it stays at the details and says the changes haven't been applied, shows what the code already sent is for, holds Continue with the changes until Identity would send a code ("You can continue with your changes in …"), and offers "Use the details I gave before", which enters the code in force with its own details while it can still be entered. Details the code carries, or another sign-up, are not held by it.
- **The password step names the facility type** the account will keep ("…, as a hospital, with … as its administrator"), from `…/profile`'s `organizationType`, so a code from another tab can be checked too.
- **"This isn't my organization"** now says to check all the details, that nobody else can sign up with the CAC number entered for up to 24 hours, and, if it belongs to another company, to tell Health ID support the number so they can free it. Identity has no way for an applicant to close their own sign-up; the console's Open applications view says that such a hold may be what blocks a company, and to reject it.
- **The public guide "Setting up your facility: what you need"** now describes the production flow: three steps (Organization, Email confirmation, Password), no authenticator, the registered name shown before the password, refusals that point to support instead of a review queue, and support's check of every new facility within one working day. A public-web test keeps it to the portal's Novu steps and free of "authenticator".
- **Not here:** an accountless withdrawal of the sign-up's own application, and a database test that a start within the minute keeps the first code's details, belong to hid-system.

## 2026-10-25: facility self sign-up, the backend's second-review contract (P4)

The fixes of hid-system's second P4 review (R15 to R17, local work at `a2c21c7` on `staging-novu-ci-20261005`, not yet pushed) changed what the website sees; this follows them.

- **The administrator email already has an account** (409 `PROVIDER_EMAIL_ALREADY_REGISTERED` at activation): Identity now closes the sign-up, and another email can start a new one at once. On Novu the panel says so and offers "Start again with another email", which keeps the details, empties the email and forgets that the closed sign-up held the CAC number for its email. Main's words are unchanged.
- **Refusals after a closure come only from support** (R15: a lapse refuses no one). The generic `PROVIDER_ENROLLMENT_REQUIRES_REVIEW` words say support may have recently closed a sign-up for the CAC number; the note and the 409 for another email say the first email alone can finish an open sign-up until 24 hours after it started, after which the new email can sign up.
- **Open applications** (`GET /admin/self-service-applications`) now answer `{ total, items }`, those holding a CAC number now first, each with `holdsCac`: the console shows "Showing 200 of N" past the 200 listed, and says of a sign-up that holds nothing that its administrator can still finish it but any other sign-up replaces it. "Find a CAC number's open sign-ups" uses the new `POST …/search` (the number in the body, never in the address; RC, BN or IT and 4 to 20 digits checked before sending).
- **Reject and release** offer "Let the applicant start again at once" (`allowRetry: true`, sent only when ticked, so the body stays `{ reason }` otherwise); the forms say the 7-day refusal applies unless it is ticked.
- **"Lift a 7-day refusal"** (`POST …/waive-refusal`, `platform.facility.manage`): CAC number, product and reason; it says how many refusals were lifted, and keeps 404 `SELF_SERVICE_REFUSAL_NOT_FOUND` on the form.
- **Registry.** `admin.selfServiceApplicationSearch` and `admin.selfServiceApplicationWaiveRefusal` are added (`proposed`, Novu only, admin-web only); the list, reject and release notes say what R15 and R16 answer.
- **Not verified live.** Component, API and contract tests; no run against a deployed Identity.

## 2026-10-25: full access after review, and facility staff invitations (P4b)

Novu only; every page, route, label and note below is behind `usesNovuBackend()`, and a main-v1 build is unchanged. It follows Identity's P4b work (local, not pushed) and the P4b specification §8.

- **Before review.** The session's `facility.selfService` drives a banner on every page ("Health ID support is checking …"): what stays locked for the facility's type, that the check signs everyone out once, the staff site to sign in again on, "Check again", and, for the administrator while no licence is saved, "add your licence on the Staff page". The Overview shows a "Facility check" card (Pending, then Done once). Role codes read as words ("Facility administrator", "Laboratory scientist" …).
- **Staff page** (`/provider/staff`): the administrator's own licence; members with role, licence hint and who vouched; invitations with delivery, expiry and reference; invite (name, email, role, the regulator's licence for a clinical role, attestation, password; one `Idempotency-Key` per form), send again, revoke, remove (with what removal ends) and change role. Each Identity refusal has its own words, and an Identity without the routes shows "not available yet".
- **Joining.** `/provider/invitation` on the main site opens the email's link or a typed code with Turnstile `staff-invitation`, then sets a password, or sends existing staff to their own staff site; `/provider/staff/join` previews and accepts signed in (no `X-Facility-ID`), switches to the facility and says how to come back to it. The link leaves the address at once and is held in memory only (30 minutes), never in browser storage or a return address.
- **"This isn't my organization"** now withdraws the sign-up (`POST /identity/provider-enrollments/withdraw`) before returning to the details (P4 leftover 1).
- **Console.** The review form preselects the role Identity proposes, asks how support checked the administrator and their licence, and confirms that the facility may now see patient records (`platform.facility.manage` and `platform.facility.unlock`); the full-access card changes the administrator's access and ends the first-30-days limits; facility pages show staff and licences on demand; an invitation is found by its 8-character reference.
- **Stand-alone laboratories and pharmacies** are told, at sign-up and on their work list, that orders and prescriptions do not yet travel between facilities: one message per case in `staff/betweenFacilities.ts`, for P4c to change.
- **Public privacy notice** (P4 leftover 4): an application no longer "does not create a staff account"; facility sign-up creates the facility and its administrator's account, and support reviews every new facility.
- **Registry and boundaries.** Sixteen routes added as `proposed`, Novu only (nine staff, three public, four console); `admin.selfServiceFacilityReview` needs both permissions.
- **Not verified live.** Component, API and contract tests and both builds; no run against a deployed Identity.

## 2026-11-02: Support chat stays clear of fields and the bottom menu on phones

A pass over the patient pages at 320, 360 and 390px (production's signed-out pages, and the website's preview, `npm run dev:mock`, for the signed-in ones) found the Support chat launcher, 156 by 48px in the bottom-right corner, on top of the patient bottom menu (➕, Access and Menu) and of form fields on sign-in, sign-up and password reset.

- **On a phone (below 640px)** the launcher is a 48px round icon; "Support chat" stays its name for assistive technology (`.hid-chat-launcher-label`, hidden visually only).
- **Above the bottom menu.** The shell's quick navigation carries `data-hid-bottom-nav`; below 1024px, wherever it is shown, the launcher sits 76px above the bottom (the menu is 64px). The shell's main area leaves 144px under the content (`max-lg:pb-36`, was 112px) so the last line scrolls clear of both.
- **Out of the way while typing.** On a phone (640px and narrower) it fades while a form field outside the chat has focus (text, email, phone, password, search, a text area), and comes back when the field is left. It fades, it does not leave the page or the tab order.
- **Sign-in, sign-up and recovery** leave 88px under the form on a phone, so the last line scrolls clear of the launcher.
- `packages/ui` is shared, so the public website's launcher is a round icon on a phone too and steps aside while its forms are typed in.
- **Checked** in Chromium on the preview at 320, 360, 390 and 1366px: the menu is no longer covered, the launcher fades on focus in a field and returns after it, and nothing it covers is out of reach at the end of a page. Not checked on a real phone or on production.

An independent review of the change (two reviewers, each finding checked by a third) found four more problems, each fixed test first:

- **Sticky buttons under the raised launcher.** On a phone a form's buttons are held above the bottom menu, where the launcher now was: it covered the right end of Share's Continue and "Share my records", and a tap there opened the chat; from 481px the 156px pill did the same. The launcher is now round below 640px (not only to 480px), and where it is on the page the sticky bars end their buttons before it (`FormActions`, 76px on the right; Share's footer inside its card, 60px). Measured at 320, 360, 390, 481 and 560px: nothing under the launcher, and a tap on a button's right end is the button's.
- **A tap lost under the faded launcher.** A tap's mousedown moves focus off the field to the button, and the launcher took pointer events back before the tap's mouseup, which then went to the launcher: the click was lost (Chrome on Android). It now comes back only once the pointer is released and the task in which focus moved is over. With the old overlap put back, a touch tap on "Send invitation" sent nothing before and sends the invitation now.
- **Hidden after signing in on an iPhone.** Safari and Firefox fire no focusout for a focused field that is removed, so after signing in (the password field gone, Home shown) the launcher stayed hidden. While it is aside, a change to the page checks where focus is.
- **Back to top on the public site** (38px, same corner, later in the page) covered the round launcher, and a tap on the chat icon scrolled to the top. Where the launcher is on the page, Back to top sits above it (80px up).

## 2026-11-02: patient pages at phone width, from the preview walkthrough

A walkthrough of the signed-in patient pages in headless Chromium against the mock gateway (`npm run dev:mock` with the patient app), at 320, 360, 390 and 1366px, found no sideways scroll, no UUID, reference, code or permission name on screen, and four layout problems, fixed here. The Support chat launcher over form fields is a separate change.

- **Share, the steps.** "Access" was cut to "Acc…" at 320px (37 of its 42px): the three steps had equal shares. Each step now takes its name's width, the lines between them what is left (14px each at 320px), and the last, with no line after it, no more. "Who" does not shrink, so where even that is short only "Access" gives way, and the gaps are 6px on a phone (8px from 640px). Measured with the names and numbers enlarged, as Android's larger text does in a WebView: all three whole up to 1.2x at 320px and 1.5x at 360 and 390px; past that only "Access" is cut, where main cut "Access" from 1x at 320px and "Who" and "Check" too from 1.5x.
- **Profile, a section's state.** "Saved 20 Oct 2026, 07:00" kept its width beside "Health information" and left the title 49px at 320px (89 at 360, 119 at 390), on two lines. The state now sits at the end of the title's row where both fit, as on a desktop, and under the title where they do not.
- **About you, email and phone.** The masked email (122px) had 83px beside Change at 320px and ran under the button. The value now keeps at least 8rem beside its name, and Change goes to a line of its own where both do not fit (320 and 360px); a longer address wraps within its line. Measured with "a•••@example.test" and a 52-character unverified address, with Verify and Change: nothing under a button at 320 to 1366px.
- **About you, Country** showed "NG". A two-letter code is now shown by its name ("Nigeria", from the browser's region names); anything else as held, since hid-system's `patients.country` is free text (a promoted hid-1.0 account keeps what it had), and so is a code no country has: those ISO 3166-1 leaves for users to assign (AA, QM to QZ, XA to XZ, ZZ; the browser names some, "Pseudo-Accents" for XA), and any it has no name for.
- **Tests.** `PatientPhoneLayout.test.tsx` guards the classes (jsdom lays nothing out) and the country's name; the measurements above are from Chromium.
- **Review.** An independent review found the two steps shrinking together under larger text, and the comment on codes left for users to assign wrong; both fixed, each test first.
- **Not checked here:** production, and a real phone. Turnstile blocks automated sign-in there, by design; the manual pass on a phone signed in as patient1@ is the owner's.

## 2026-11-03: error reports to Sentry from the portal and the public site

The owner approved error reporting in the website before launch. It is built and off: it starts only in a build that carries a DSN, and both configuration files hold none. The backend's error reporting is separate work in hid-system.

- **When it runs.** Only when the build carries a public Sentry DSN: `VITE_HID_SENTRY_DSN` for the portal (app., ehr., lab., pharmacy., migrate., outreach., admin.) and `NEXT_PUBLIC_HID_SENTRY_DSN` for the public site, which `scripts/build-staging.py` (and so `build-production.py`) sets from `sentry_dsn` in `config/<environment>.json`. Both files say `null`. Without a DSN there is no listener and no request. A value that is not exactly a public DSN (`https://<32 hex key>@<host>[/<prefix>]/<project id>`) is refused by the release check, and a site that somehow got one would ignore it.
- **What a report holds.** The error's type (`TypeError`, `ChunkLoadError`; `NonErrorThrow` or `NonErrorRejection` when what was thrown is not an Error); its stack frames, each a script's address without query or hash, a function name and a line and column (a page address, `blob:`, `data:`, eval or a browser extension shows as `<anonymous>`); the route name, in which every part of the path that is not a plain lowercase word becomes `:id` (`/provider/patients/HID-…` is sent as `/provider/patients/:id`); the environment's name; and the build, the first 12 characters of the commit, as the release and as a tag.
- **What is never sent.** The error's message, anything typed into a page, the page's address or query, a Health ID, an email, a phone number, a UUID or any other id, a user or account, cookies, the referrer or breadcrumbs. There is no session replay. The request sends no cookie and no referrer, and tells Sentry not to work out the sender's IP address. Like any request a browser makes to another site, it carries the browser's user agent and the site's origin (never the page's address); the report itself holds nothing about the browser.
- **How much.** Each kind of error (its type and the place it was thrown) is sent once per page load, ten reports at most. A report that cannot be sent is dropped, never retried, logged or reported.
- **Where.** `packages/observability/src/errorReporting.ts`, a small reporter that builds each report from an allow-list (no Sentry SDK, no new dependency). The portal starts it first thing in `main.tsx`; its React root then reports each error React meets, one an error boundary caught or one none did, and still does what React does by default. The public site starts it from `app/ErrorReporting.tsx`, rendered once by the root layout, and `app/error.tsx` reports the error it shows. `scripts/check-boundaries.mjs` lets this one file call fetch, as it does the gateway transport: it posts only to the Sentry ingest host and must not carry the gateway client's cookie and headers.
- **To switch it on.** In the Sentry project, first turn on "Prevent Storing of IP Addresses" and data scrubbing (the Data Scrubber with the default scrubbers), under Security & Privacy. Then set `sentry_dsn` in `config/staging.json` or `config/production.json` to the project's DSN and build a release. When a Content-Security-Policy is added (hand-off D6, noted in `infra/cloudflare/src/frontend-worker.mjs`), its `connect-src` must allow the ingest host the DSN names, or reports are blocked. `docs/STAGING_DEPLOYMENT.md` has the same steps under Error reporting.
- **Not verified live.** Unit, component and release tests and both builds; no report has been sent to a real Sentry project.

## 2026-11-04: error reports on in production, to the owner's EU Sentry project

The owner created the website's Sentry project in the EU region. `config/production.json` now holds its public DSN (`https://64b3…90e9@o4512373598519296.ingest.de.sentry.io/4512373615886416`; the key is public by design), so every production app (app., ehr., lab., pharmacy., migrate., outreach., admin. and the public site) is built with it and reports errors as the 2026-11-03 entry describes. `config/staging.json` stays `null`: staging sends nothing.

- **Tests first.** The release tests now require production's DSN, require staging's `null`, and check that `build-staging.py` gives every production app `*_SENTRY_DSN` and no staging app one; the reporter's tests check that `parseDsn` reads the EU host (`o<digits>.ingest.de.sentry.io`) and its 32-hex key and builds `https://o4512373598519296.ingest.de.sentry.io/api/4512373615886416/envelope/`. The reader and the release check already accepted that shape; nothing in them changed.
- **Before the first production release with it.** In the Sentry project, turn on "Prevent Storing of IP Addresses" and the Data Scrubber with the default scrubbers (Security & Privacy). When a Content-Security-Policy is added (hand-off D6), production's `connect-src` must allow `https://o4512373598519296.ingest.de.sentry.io`.
- **Checked in Chromium.** The portal preview (Vite against the mock gateway) built with the production DSN, at 320, 360, 390 and 1366px: on `/card/HID-…?email=…#x`, thrown errors and a rejection whose messages held an email, a Health ID and a phone number were each posted once to `https://o4512373598519296.ingest.de.sentry.io/api/4512373615886416/envelope/` (the browser stopped them there; nothing reached Sentry) with the type, the frames, `/card/:id` and the build, and with no message, query, hash, cookie or referrer. The page looked as before. The public site's build with the DSN carries it in its bundle.
- **Gates.** Typecheck, lint, boundaries, the full Vitest run (489 files, 9838 tests), the script tests (115), the portal build, the launch build audit, and the public site's build (given a local `NEXT_PUBLIC_HID_*` environment, which it needs).
- **Not verified live.** No report has been sent to the real project from here.

## 2026-11-05: a message line in a stack is never read as a frame

An independent review found that a line in a Chrome stack that starts with "at" but is not a frame (a message line left in the stack after the message changed, or a line behind "Caused by:") was read as one, and a name such as "at Adaeze Okafor (Lagos)" could reach Sentry as a function name. The email-shaped text was already dropped; a name with a space was not.

- **Fix.** `packages/observability/src/errorReporting.ts`: a Chrome line is a frame only when it ends in a real location (`url:line:col`, an eval location, `native`, `<anonymous>` or Promise.all's `index N`), as Firefox and Safari lines already were. A function name may hold a space only where an engine puts one (`new `, `async `, ` [as alias]`, Safari's `global code`); anything else is sent as `?`.
- **Tests first.** `errorReporting.test.ts` checks that such lines give no frame, that names with stray spaces become `?`, and that neither stack sends the name or place in a report.

## 2026-11-04: patient shell and shared parts, launch fixes

The launch audit's findings about the shell every signed-in product shares (patient portal, provider EHR, platform admin) and the Kasuwa parts every page uses. Tests came first and were committed failing; each fix was then checked in Chromium at 320, 360, 390 and 1366px against the mock gateway, and the admin and EHR shells were checked the same way.

- **Code boxes (SO-01, PPS-01).** The six boxes had no edge outside the older sign-in forms, so the sign-up, password reset, NIN, profile and emergency-contact code steps showed blank space, and the row (6 x 52px) pushed the card or page wider than a 320px phone. The boxes are now drawn wherever they appear, in the portal's and the sign-in pages' looks, and the row shrinks: the card stays 288px wide at 320px, with no sideways scroll.
- **A refused code (HE-10, the shared part).** The code boxes take `errorId`: while the code is invalid, every box and the group are described by the error, so a screen reader user who comes back to any box hears what is wrong. `invalid` now takes a plain true or false.
- **Dialogs and drawers keep focus (PPS-03, SA-01, RN-06, HCS-13).** The shared drawer, dialog and the ➕ sheet keep Tab and Shift+Tab inside until they close (from the title too), close on Escape and give focus back to what opened them. A drawer under the provider workspace's session check, which is hidden and inert, stands down.
- **Menus (HCS-12).** The account (⋯) menu and the switcher open onto their first item, name what they control, and close on Escape (focus back on their button) or on a press elsewhere.
- **The ➕ sheet (HCS-14).** Choosing an item leaves focus to the page it opens; Escape, Cancel and the backdrop still give it back to ➕. An item whose link changes while the sheet is open ("Share my records" once sharing is found to be served) is updated in place, so focus on it is not lost to the page (found in Chromium during this work).
- **The Menu page (HCS-21, HCS-26).** It names the tab ("Menu · Health ID", or the product's own name), takes focus to its heading, and on an address opened at #menu, Close shows the page under it instead of leaving the app. When Close takes the Menu away, focus goes to the page's heading.
- **Sign-out progress (HCS-22).** While a sign-out runs, the ⋯ button is busy, the row beside it reads "Signing out…" and it is announced once; a failed sign-out leaves focus on ⋯. The Menu page's Sign out keeps focus while busy.
- **Skip link (HCS-11).** The shell gives every product with its own main region a "Skip to main content" link as the first Tab stop unless it names its own (the admin keeps "Skip to content").
- **The session check (HCS-16, SO-20, HCS-26, HCS-06).** "We could not check your session" now says that nothing in the account has changed, has a full-size Try again (44px), and both it and "Checking your session…" name the tab. A redirect to sign-in keeps the page the patient asked for (router state, never the address), and the session records when a sign-in ended while it was in use (`sessionEnded`), for sign-in to explain it.
- **Notifications (HCS-17).** The bell stays in the header when nothing is unread, named "Notifications", with the count only while something is unread.
- **Page not found (HCS-25).** The designed empty state, "We couldn’t find that page. The link may be old or mistyped.", with Go to Home.
- **Titles (HCS-26).** The card preview is "Card preview · Health ID".
- **The one-of choice (SO-18).** The shared radio group is one Tab stop, and the arrow keys, Home and End move the choice and focus with it.
- **Focus under the bottom menu (HE-13).** Below 1024px the page keeps 132px (and the phone's inset) clear at the bottom when it scrolls a focused control into view: above the bottom menu (64px) and, since main raised it there (#129), the Support chat launcher (76px up, 48px tall), which steps aside only for a field being typed in. 88px was enough before the launcher moved.
- **Empty states (HCS-24, HE-11, SA-16, RN-07, the shared part).** The shared empty state can be one plain sentence with its drawing and next step, and an empty timeline (Home's Activity) is now that, not a grey line.
- **Small controls (SO-13, SA-20, RN-21, the shared part).** Text buttons (the link look) are at least 24px tall, and so is every disclosure toggle; a whole-page state's action is 44px.
- **Left for the page PRs** (#107 is now on main; these are page files, not the shell's): the sign-in page reading `sessionEnded` and returning to the page kept, and a Try again (or no message) for its session error (HCS-06, SO-20, `SignIn.tsx`); the emergency-contact code passing `invalid` and `errorId` (HE-10, `AccountSafety.tsx`); the empty emergency contacts, access activity, invitations and sent orders using the shared empty state (HE-11, SA-16: `AccountSafety.tsx`, `AccessLog.tsx`, `SentOrders.tsx`; `ShareInvitations.tsx` belongs to the sharing PR); leaving out "Older health records" for a patient with none (RN-07, `Portal.tsx`, `ImportedHistory.tsx`); the Access page's title "Access & sharing · Health ID" (HCS-26, `Portal.tsx`); the share page's Change and invite buttons (SA-20, `ShareRecords.tsx`) and "Forgot password?" (SO-13, `SignIn.tsx`), which do not use the shared text button. Home's "Latest from your providers" (HCS-24, `Overview.tsx`) belongs to the home PR, and the chat suggestions' dark hover colour (RN-21, `chat.css`) to the records PR.
- **Merged with main 4ba569ea (batches 3 and 4).** Both sides kept: the single sign-on hand-off and the page kept for sign-in on a redirect (`RequireAccess.tsx`), the sign-out's end-session address and the note that the patient signed out here (`session.tsx`), and the shell's 144px bottom space from #129 with its page ref. The launcher covering the bottom menu's Menu button, seen earlier, is fixed on main (#129): checked again, a tap on Menu lands on Menu at 320, 360 and 390px.
- **Checked again after the merge** in Chromium against the mock gateway at 320, 360, 390 and 1366px: Home, records, profile, access, notifications and an unknown address fit with no sideways scroll, each names the tab, the skip link is the first Tab stop and the bell stays; the ➕ sheet keeps Tab inside and Escape returns to ➕; the account menu opens onto Your profile and Escape returns to its button; the Menu page names the tab and takes focus to its heading; the sign-up code boxes are drawn and fit the card at every width (33px boxes at 320px).

## 2026-11-03: Home and the Health ID card made ready for launch

The launch audit's findings for Home, the Health ID and the shared-card pages (`Overview.tsx`, `HealthIdCode.tsx`,
`SharedCard.tsx`). Tests first (`HomeLaunchReady.test.tsx`, `SharedCard.test.tsx`, `HealthIdCode.test.tsx`), then the
fixes. Home still promises no lab results, medicines, diagnoses or vitals, and Add a record is not touched here.

- **HCS-04.** When blood group, genotype and allergies can't be read, Home says so under the card with Try again, so
  the card never reads as if no allergy is recorded. Once they load, focus goes to the card.
- **HCS-07.** A failed check for access requests is said, with Try again, instead of showing none waiting. A failed
  read of who viewed or changed the record is said inside Activity, with Try again; Activity shows what did load and
  never says "nothing here" then.
- **HCS-08.** The tiles say "Loading" to a screen reader while they load (no bare "…"), and after a failed read show a
  dash with "Couldn't load" under it.
- **HCS-09.** Activity and the providers card say they are loading and are marked busy while they read. The column
  with the tiles is drawn once the requests waiting and what the profile lacks are known, so the tiles no longer move
  down as late reads arrive (checked in Chromium: drawn once, at one place).
- **HCS-10.** The patient's own actions read as theirs on Home: "You gave Lagos General Hospital access", "You ended
  Ikeja Clinic's access".
- **HCS-18.** The patient's card preview says when the card or the records can't be loaded, with Try again and Back to
  Access & sharing, instead of "Loading…" for ever (behind the switch below).
- **HCS-19.** The page a shared link opens says "This link can't be opened", with no "yet", and its one link is the
  public site, healthidentitydirectory.com (www.staging. on staging), in the same tab. healthid.ng is gone.
- **HCS-03.** The preview of a provider page that no provider can open is off (`CARD_LINK_OPENS`, false until Health ID
  sends the one-time code): /card/preview opens Access & sharing. When it is turned on, the preview shows the share
  just made, passed in the navigation state, and makes up no level or end date.
- **HCS-20.** Each Try again on Home reads once however fast it is pressed again, and leaves focus on the heading of
  what loaded, on the card, or on the new Try again when it failed again (`useRetryOnce`, `foundTarget` in
  `actionFocus.ts`).
- **HCS-23.** The card's Health ID tells a screen reader that pressing it copies; "Health ID copied." clears after three
  seconds (the advice to copy by hand stays until the next try).
- **HCS-24.** Home's empty sections use the shared empty state, with what will appear and the next step ("Show your
  Health ID card at your next visit").
- **HCS-28.** An empty profile answer says "We couldn't read your Health ID" with Try again and Email support. Before,
  an answer with no body stopped the page (`profileSources.ts` now reads it as no profile).
- **SO-14.** At the end of sign-up the new Health ID stays on one line at 320px, a little smaller, with Copy under it
  when both do not fit (checked in Chromium at 320, 360, 390 and 1366).
- **Left for later, in files #107 changes.** HCS-01 (no Documents or Medicines tile where the backend does not serve
  them) and HCS-27 (the waiting-request notices as notes, not alerts, with "Review the request from …") are ready but
  change what `OverviewDashboard.test.tsx` asserts; they follow once #107 is on main. In `ShareRecords.tsx`, the done
  step's "Preview what they see…" link still shows (it now opens Access & sharing) and should go, or pass the share's
  level and end date, with the card link. In `HealthIdCard.tsx`, the card could also print "Health details
  unavailable" (HCS-04's optional part), and HCS-05 and HCS-15 wait. In `AccessLog.tsx`, the Access page's own log
  still reads "You: Got access to your record" (SA-13).
- **Not verified live.** Component tests and a local Chromium run against the mock gateway; no deployed backend.

## 2026-11-04: Home and the Health ID card: the rest of the launch fixes

Merged main (website batches 3 and 4) into the branch above, then finished what it had left. Tests first
(`HomeLaunchReady.test.tsx`, `OverviewDashboard.test.tsx`, `ProfilePhoto.test.tsx`, `ShareRecords.test.tsx`).

- **Merge.** Main's tiles for only the sections the backend sends (HCS-01) and the launch fixes' "Couldn't load" tile
  values now go together. The page a shared link opens keeps "This link can't be opened" (no "yet"); its one link is
  main's page for patients, on this deployment's own public site (`https://healthidentitydirectory.com/patients` in
  production).
- **HCS-01.** Where only Records and Facilities with access are shown (production), they fill the row as two columns;
  the loading column draws as many tiles as will come.
- **HCS-04.** When blood group, genotype and allergies can't be read, the card itself prints "Health details
  unavailable" in their place, as well as the notice with Try again under it.
- **HCS-05.** A long name prints whole on the card, over two lines and a step smaller, with the NIN mark beside it
  (checked in Chromium at 320, 360, 390 and 1366 with a 41-letter name: two lines, nothing cut off, no sideways scroll).
- **HCS-15.** After saving a card photo, a screen reader hears "Your photo was saved." and focus is on the photo
  control; when saving fails, focus is back on Save photo (checked in Chromium).
- **HCS-27.** The requests waiting on Home are notes, not alerts read out on every visit, and each Review is named for
  its facility ("Review the request from Ikeja Medical Centre"); the visible word stays Review.
- **HCS-03.** The share's done step no longer offers "Preview what they see…" while the card link is off; when it is
  turned on, the link passes the share's level and end date.
- **Still open.** `AccessLog.tsx`: the Access page's own log still reads "You: Got access to your record" (SA-13, the
  sharing area). The share's done step still says "Your card is on its way… They can open your records", which is the
  sharing area's to check against what a provider can open today.
- **Not verified live.** Component tests and a local Chromium run against the mock gateway; no deployed backend.

## 2026-11-05: Home and the Health ID card: review fixes

An independent review of the branch found two problems with copying the Health ID on the card. Both reproduced in
Chromium at 320 and 390 with a 41-letter name; tests first (`HomeLaunchReady.test.tsx`, `HealthIdCode.test.tsx`).

- **HCS-05 (copy note).** "Health ID copied." was a line inside the holder block at the foot of the card, so showing it
  lifted the two-line name under the Add photo pill: letters and the NIN mark were hidden. The note now sits under the
  code, out of the holder's flow, in the card's bottom margin. Measured in Chromium: the name's top is the same with and
  without the note (297.9px at 320, 328.1px at 390), and the NIN mark stays visible.
- **HCS-23 (copy failed).** The advice to copy by hand was printed on the card face, cut off at its edge, and also pushed
  the name. It is now printed under the card, whole and wrapped, still as an alert, and still stays until the next try
  (it is advice the patient needs while they copy by hand, so it is not timed out). `HealthIdCode` takes `adviceIn`, the
  place outside the card to print it.
- **Not verified live.** Component tests and a local Chromium run against the mock gateway; no deployed backend.

## 2026-11-04 sign-in, sign-up and recovery made launch-ready (launch audit, signed-out area)

Fixes from the launch audit for `/sign-in`, `/enroll`, `/enroll/facilities` and `/recover`, started on main after website batch 3 (`c43ad5cd`) and merged with main after batch 4 and the backend pin (`304c86a3`), which changed none of these pages. Each was first seen again on that main, in Chromium where it shows, before its failing test was written. Batch 3 had fixed none of them: its sign-in and sign-up change only stopped pointing to a provider portal.

- **The line under every form (SO-02, owner's words).** It said records are shared "only with the facilities you approve", which emergency access makes untrue. It now says: "You choose who can see your records. In an emergency, a hospital can open them, and we tell you."
- **What the wide-screen card promises (SO-11, owner's list).** It listed lab results, prescriptions, emergency contacts and records "from every hospital". It now lists only what the portal shows today: visits and doctors' notes from Health ID hospitals, the health information you add, and who has opened your record. The heading line reads "One record · Health ID hospitals · Your choice". The card's foot reads "Works at · Health ID hospitals", not "Every Health ID facility". The sign-up's introduction reads "Your records from Health ID hospitals, in one place." instead of "from every hospital, in your control".
- **A refused sign-in (SO-03).** A wrong email, phone, Health ID or password marks both fields as wrong, and both point to the refusal. Focus moves to the password, so a screen reader reads the refusal there once. It is an alert only when Enter was pressed in a field, where focus stays. Any other refusal is an alert, and focus lost with the busy button goes back to the first field.
- **Back to the page the patient asked for (SO-04, HCS-06).** Sign-in, with a password or with Google, opens the page the route guard sent the patient from (`location.state.from`, a path or a router location), not always Home. Only a page of this site is taken, and only a patient page: never `//…`, `/\…`, another host, a way in (sign-in, sign-up, recovery, hid-1.0's old addresses for them), `/provider`, `/admin`, `/verify`, or the public card page and its token (`signInReturn.ts`). An address that is no patient page opens the portal's "Page not found" once signed in. A patient already signed in goes there too.
- **A session that ended (HCS-06, sign-in part).** The session now notes when a patient's session ends while they use the portal (a read finds it gone and its refresh is refused), not when they sign out themselves. Sign-in then says "You were signed out because your session ended. Sign in again to continue." as an alert, and focus goes to its heading. Another tab's sign-out is still said in its own words instead. The next sign-in clears the note.
- **The security check could not load (SO-06).** The check's "Security check unavailable" or "Security check failed" message now has Try again. It loads the check again in place, so nothing typed is lost (the sign-up's details are kept in memory only). Focus stays with the check while it loads, and goes to the new Try again if it fails again. A widget that recovers by itself drops the old message.
- **The main button while the check runs (SO-16).** Sign in, Send code (recovery) and the NIN step's Continue say "Complete the security check to continue." while they wait for it, linked to the button, as the sign-up's password step already did.
- **A failed session check on sign-in (SO-20, sign-in part).** "We could not check your session. Try again." had no Try again. It now reads "We couldn’t check whether you’re signed in. Try again, or sign in below." with Try again. Focus goes to the new Try again if the check fails again, or to the first field once it finds no session.
- **The sign-up while it loads, and at its end (SO-07, SO-15).** While the page finds out which sign-up Identity serves, and when it could not find out (only the message and Try again then), it shows "Get your Health ID." with no steps and no description of the NIN sign-up, so nobody is told they need a NIN before the sign-up without one appears. The NIN sign-up's end screen shows the Health ID without a step list that marks nothing done.
- **Closed registration (SO-10).** "Sign-ups aren’t open yet" and "not open yet" read as a service still to come. They now say "New sign-ups are paused" and "New sign-ups are paused right now. Please try again later. If you already have a Health ID, sign in.", in the website's own words, for both the closed page and a refused sign-up.
- **Step headings (SO-12).** "Prove this NIN is yours", "Enter the code we texted you", "Register at a healthcare facility" and the three ending screens were 14px body text, smaller than their own sub-headings. `text-title-2` is a plain class, so the parent's `[&_h2]:` variant made no CSS. Each heading now carries the classes itself (18px/600, as the contact step's).
- **A wrong contact code (SO-19).** 422 `OTP_INVALID` at the contact code said "Check what you entered and try again." It now says "That code is wrong or has expired. Check the latest message, or ask for a new code.", as the sign-up without a NIN does.
- **Tap targets and the placeholder (SO-13 own parts, SO-17).** "Forgot password?" on sign-in and on the closed page, and "Back to sign in" on recovery, are 44px tall with their text where it was. The identifier placeholder on sign-in and recovery is "HID-…, 0803… or email". It keeps a phone example and fits a 320px phone (141px of the 212px there), where the old one was cut off (227px). The label still names all three.
- **Tests.** `SignInLaunch`, `SessionEndedNotice`, `EnrollmentLaunch`, `TurnstileRetry` and `AuthPromises` were committed failing first. The closed-registration tests take the new words. The sign-in tests that read a wrong password, or a blank identifier, as an alert now read it as the fields' description, with focus on the field (FinishSignup, AccountSuspended, HealthIdPrefill, PasswordReveal). The placeholder test takes the shorter placeholder. The test where the patient's own session ended now expects the session-ended notice.
- **Checked again in Chromium after merging main (4 Nov)** at 320, 360, 390 and 1366 px: the line under each form, no sideways scroll, Forgot password 44px, the shorter placeholder, the closed page's heading at 18px, and the failed availability read, which still listed the NIN steps; fixed, test first.
- **Checked in Chromium** at 320, 360, 390 and 1366 px, against the mock gateway, with no sideways scroll. Checked: the refused sign-in by click and by Enter (focus, marks, alert or note); a 503 refusal; return to `/notifications`, and Home for `//evil.example/x` and `/provider/patients`; the session ending on Records, the notice, the heading focused, and sign-in returning to Records (with the route guard change below applied locally, not committed); a failed session check with Try again; the slow availability read; the end screen; the closed page; heading sizes; the wrong contact code; and the security check's Try again with Cloudflare's script blocked in the test browser only (Turnstile itself untouched).

- **Review (5 Nov).** An independent review found two things, both fixed, each test first in `AuthPromises.test.tsx`: the card's foot still said "Every Health ID facility" (now "Health ID hospitals"), and at 320px the longer line under each form wraps to three lines with its lock beside the middle one. The lock now sits beside the first line (`align-items: flex-start`, 2px down); measured in Chromium at 320 and 1366px, with no sideways scroll.

Left for the other PRs, and why:

- **The route guard's `from` (shell PR, `RequireAccess.tsx`).** Sign-in returns to the page asked for only once the guard sends it. The shell branch (`claude/patient-shell-launch-ready`) sends `state={{ from: { pathname, search, hash } }}`, which `signInReturn.ts` takes. Until that PR is merged a sign-in still opens Home. Sign-in takes a router location or a path string. The guard's checking and failed screens' tab titles (SO-20, HCS-06 session-screen parts) are the shell PR's too.
- **The link-style buttons' height (SO-13 shared part).** "Send a new code", "I can't get the code", "Use a different NIN", "Get a new desk code", "Get a code by text message instead", the sign-up's "Back", "Send code again" and "Change your details", and recovery's "Start again" links use the `link` variant of `buttonClass` in `kasuwa/ui.tsx`. Its height is the shell PR's (shared text-button heights).
- **Code boxes (SO-01)** are the shell PR's.

Needs owner approval:

- SO-02: the line under every form, in the owner's words as given.
- SO-11: the card's three lines as given. Two are dropped: "Emergency contacts" and "You approve who sees them". Three sets of words are the builder's own: the heading line "One record · Health ID hospitals · Your choice", the card's foot "Works at · Health ID hospitals", and the sign-up's introduction "Your records from Health ID hospitals, in one place."

## 2026-11-04: the patient profile, ready for launch

The profile's findings from the launch-readiness audit of 2 November (ids PPS-02 to PPS-16, HCS-05, HCS-15), checked again on main after website batch 3 (`c43ad5cd`). Batch 3 had fixed none of them: its patient changes (plain errors through `plainErrorText`, Home and Records, "Add a record", sign-in and sign-up, Access statuses) did not touch the profile, the Access PIN, the card photo or Delete account. Each fix has a failing test first; each visual or focus change was checked in Chromium at 320, 360, 390 and 1366 pixels against the mock gateway.

- **A second tap on a busy button** (PPS-04). Chromium focuses the nearest focusable wrapper (the portal's outlet, or `#contact-details` after a link to it) when a tap lands on a button its first tap disabled, and focus stayed there after the outcome. Focus after an action (`useActionFocus`) and on a step's field (`useStepFocus`) now also moves when focus fell to a wrapper with tabindex -1 around its target (`wrapperFocus.ts`); a heading, or a control the patient moved to, keeps focus. `pageFocus.ts`'s `focusLost` is the shell's and is unchanged.
- **The card photo** (PPS-05, HCS-15). A failed save or removal keeps the drawer open with focus back on Save photo or Remove, whose description says why ("Your photo wasn't saved. …"); the toast still says it as it happens and goes when the patient tries again. A save or removal that goes through is said in a polite line under the card ("Your photo was saved." / "Your photo was removed."), with focus on the card's photo control, on Profile and on Home.
- **Loading** (PPS-06). While the reads the completion counts are out, a card of about its height with a polite "Loading your profile completion" holds its place (no jump of About you at 320 or 1366, where it was 161 px); Insurance & hospital is shown closed with "Loading…" while it is first read, where the profile says it is served, and removed if the read then answers 404; Try again shows a loading line instead of a blank card. A link to `#coverage` now lands on the section at once.
- **Remove PIN** (PPS-07) asks first in a sheet ("Remove your Access PIN?", "Hospitals you gave this PIN to won't be able to use it to open your records.", Cancel and Remove PIN); only the button of what runs shows busy ("Saving…", "Removing…"). **The PIN field** (PPS-08) has a Show PIN toggle (the shared `PasswordInput`), and on a phone Save PIN sits under the field.
- **Sign in again** (PPS-09). The Access PIN, a contact change and Delete account offer "Sign in again" beside a refusal that needs a sign-in within 10 minutes: it signs out and opens sign-in with `state.returnTo` naming the part of the page (`/profile#access-pin`, `#contact-details`, `#account-deletion`). Delete account's standing line now states the rule ("You must have signed in within the last 10 minutes to delete your account."), so the "sign out, sign in again" sentence appears only with a refusal.
- **The phone** (PPS-11, the owner's call, below). No "Not verified" badge, and no "Health ID can't text it yet" or "It shows as not verified" while no phone is checked by text; a phone Identity says was checked still shows Verified.
- **Delete account** (PPS-12). A refused confirmation says "Your account wasn't deleted." and why; a lost answer or a failure on Identity's side says "We couldn't confirm the deletion." and why, without claiming either way (the status read again shows a scheduled deletion if there is one). Continue and Delete my account show they are working ("Starting…", "Deleting…").
- **Words** (PPS-13, PPS-14, PPS-16). About you names the gender ("Female"; "unknown" and none read "Not given"), the country ("Nigeria", not "NG", found while there) and an empty date of birth as "Not given"; the page's line is "Your details, how you sign in, and your Access PIN."; More is named "More: delete your account" for assistive technology.
- **Notifications on this device** (PPS-15). A read that fails in a way that may pass (5xx, 408, 429, no connection) shows the card with "Couldn't load this setting" and Try again; a 404, a refusal or an answer that is not the contract's still hides it.
- **A long name on the card** (HCS-05) wraps to two balanced lines, a step smaller past 26 characters, with the NIN mark beside it and the ID's line in place; checked with a 41-character name on Profile and Home.

Left, and why:

- **PPS-02 (editing bio-data) needs the backend.** Neither hid-system main nor the Novu branches serve a patient self-update for gender, state, country, name or date of birth (only `PUT me/profile-details` and `PUT/DELETE me/photo`); the gap map's "No general self-profile update" stands. Unchanged here.
- **Returning after sign-in is another PR's.** "Sign in again" passes `returnTo` in the router state, but the portal's own redirect to sign-in (`RequireAccess.tsx`, the shell's) replaces it as the session ends, so the sign-in page sees none; that redirect should carry the location it leaves, and sign-in should honour it.
- **The confirmation sheet** (the shell's `Modal`) first focuses its Close button; Cancel is the sheet's first footer button.

Needs owner approval:

- **PPS-11.** The "Not verified" badge on a phone and the "can't text it yet" line are hidden until phone verification exists (the recommendation given), and the phone notice no longer says "It shows as not verified".

Brought up to main on 4 November (`12d488f6`: website batch 4, the backend pin and the privacy notice's NDPC registration). Two places met main's own changes and keep both: About you's country now comes from main's `countryName` (which also refuses user-assigned codes such as "XK"), through `countryLabel` for "Not given"; the phone keeps main's wrapping and shows no "Not verified" badge. The profile's tests (223) pass after the merge, and the page was checked again in Chromium at 320, 360, 390 and 1366 pixels: no sideways scroll, "Female" and "Nigeria" in About you, no "Not verified" on an unchecked phone and no "text it yet", Show PIN beside the PIN, the new opening line, and More named for Delete account. PPS-02 still waits on the backend: neither hid-system main nor `staging-novu-ci-20261005` serves a patient update for gender, state, country, name or date of birth (only `PUT identity/me/profile-details`, hospital and HMO).

## 2026-11-05: the patient profile, after an independent review

An independent review of the branch against main found four things; each was reproduced, and each fix below has a failing test first.

- **The card belongs to the home-card branch** (R1). This branch had also changed the card's name line (HCS-05) and the photo's save and remove (HCS-15, with PPS-05) in `HealthIdCard.tsx`, which the home-card branch (`claude/patient-home-card-launch-ready`) changes differently; the two conflicted. `HealthIdCard.tsx` and the photo tests are back to main's here, and the home-card branch owns the card. Left for it, on top of its own photo changes, once it is merged: a failed save or removal keeps the drawer open with focus on Save photo or Remove and the reason tied to that button, and a removal is said in words as a save is (PPS-05). Focus that fell to a wrapper (`wrapperFocus.ts`, PPS-04) stays here: it merges with the home-card branch's `actionFocus.ts` without conflict.
- **A deletion confirmation with no clear answer** (PPS-12, R2). After a 503 or a dropped connection the status is read again, and the message follows it: "Your account wasn't deleted." and the reason when nothing is scheduled; no alarm when a deletion is scheduled, whose date is shown; "We couldn't confirm the deletion." only when the status cannot be read either.
- **Notifications on this device after Try again** (PPS-15, R3). A Try again answered 404 no longer removes the card with focus left on the page: the card says "Health ID can't send notifications to this device right now.", with focus on its heading. When this browser's side cannot be read (the module did not load, or the browser threw), the card says so, with Try again, rather than loading for good.
- **Sign in again comes back to the step** (PPS-09, R4). "Sign in again" now passes the place to come back to as router state `{ from: "/profile#access-pin" }`, the key the sign-in branch's `signInReturn.ts` reads (it accepts only this site's patient pages), and still does when the route guard has already sent the signed-out patient to sign-in without it. Returning works once the sign-in branch is merged; until then sign-in opens Home, as before. The route guard's own redirect still passes no `from` on either branch: the sign-in branch's to add.

## 2026-11-04: Health information and emergency contacts ready for launch

From the patient launch audit (HE-01 to HE-12, HE-14), on `claude/patient-health-info-launch-ready` after merging main (`12d488f6`). Tests first in `HealthEmergencyLaunch.test.tsx`.

- **Contact codes.** A wrong code (403 `EMERGENCY_CONTACT_CODE_INVALID`) said "You don't have access to do this." It now says "That code isn't right. Check it with <name> and try again." An expired one (`EMERGENCY_CONTACT_CODE_EXPIRED`) says "This code has expired. Send a new code.", and the code form offers Send a new code, which takes focus. While a refusal is shown, the code boxes are marked invalid and described by it.
- **Add refusals.** A duplicate (409 `EMERGENCY_CONTACT_DUPLICATE`) and the limit of 5 (409 `EMERGENCY_CONTACT_LIMIT_REACHED`) said "Try again." Now: "This person is already one of your emergency contacts." under the field; "You already have 5 emergency contacts. Remove one to add another." with the form closed and the list read again.
- **Where errors are said.** A refused phone number or email is said under the field (it was at the top of the block, out of view). Other refusals in the add, code, edit or remove step are said inside that step, above its buttons. Anything else is said under the heading, as before.
- **Remove** moves focus to its question ("Remove <name>? …"), which names the confirmation group.
- **Busy buttons** say Saving…, Sending…, Checking… or Removing…, with `aria-busy`.
- **No contacts yet** is the shared empty state, saying what will appear.
- **Phones.** The details take a real width (`flex-[1_1_12rem]`), so the status badge wraps under them. Measured in Chromium at 320, 360, 390 and 1366px: the details were 30 to 60px wide, and are now 216, 256, 286 and 376px, with no sideways scroll.
- **Link to contacts that are not offered** (`/profile#emergency-contacts` while delivery is off and there are none, or where they are not served) now says "Emergency contacts aren't available for your account right now." instead of showing nothing. `NovuProductionChat.test.tsx` expected nothing on that link and now expects that line, still with no list, no alert and nothing to add.
- **Health information.** A failed save keeps focus on Save, just under the error. Blood group is no longer described by it. A save conflict keeps what the patient changed and shows the latest for the rest. While the first read runs, the section shows "Loading…" (busy), with the emergency contacts in it, so the page does not jump; only a 404 removes it. Each text says "Up to 1,000 characters.", and a save too long to send marks and focuses the longest answer.
- **Review (2026-11-05).** An independent review found three things; each was reproduced and fixed, test first.
  - A refused phone number or email was said only as the field's description. After Enter in that box focus stays there, so a screen reader read nothing (it was a live alert on main). The message under the field is now an alert when focus was still on a control as the refusal came, so it is read out; after Save, where focus moves to the field and reads it as the description, it is not an alert, so it is not read twice. It stays under the field and describes it either way.
  - The phone number example ("Like 0803 123 4567 …") disappeared when a number was refused. It now stays under the error, and the field is described by both.
  - The six code boxes did not shrink: the code fieldset's grid track took their 352px minimum, wider than the contact row (216, 256 and 286px at 320, 360 and 390px), so the Health information section scrolled sideways once a later box or Send a new code took focus. `.patient-code-field` now has a `minmax(0, 1fr)` column and `.patient-code-boxes` `min-width: 0` (guarded in `NarrowLayout.test.ts`). Measured again in Chromium with all six digits typed and after an expired code: the boxes fit 216, 256 and 286px and the section's scrollLeft stays 0 at each width. The same rule serves every code form in the portal.
  - Gates after the fixes: typecheck, lint, audit:boundaries, build:patient-web and audit:launch-build pass. The full vitest run: 9,866 passed; the 2 NovuEmergencyContacts expectations of no alert after Save failed against the first version of the fix (an alert always), which now holds back the alert there, and pass on their own with the suites above; the full run was not repeated.
- **Left for the shell.** The + menu still offers "Add an emergency contact" where contacts are not offered (`Portal.tsx`). The link now explains itself. Hiding the item would mean the shell reading contacts on every page.
- **Gates.** typecheck, lint, audit:boundaries, build:patient-web and audit:launch-build pass. The full vitest run: 9,801 passed and the 4 NovuProductionChat expectations above failed. Those were updated and pass on their own; the full run was not repeated.

## 2026-11-04: Access & sharing ready for launch (audit SA-02 to SA-23)

- Headings say only the section's name ("Requests", "Who has access") while a
  list loads or after it failed; a count or "No one has access now" only once
  the list is read. The hint is now "Past access stays listed." (the list has
  no time access ended).
- The tab is in the address (`/access?tab=granted|activity`). "See who has
  access", "Back to Access & sharing", Home's "Facilities with access" and
  activity rows, and the old `/logs` address open the right tab. The page's
  title is "Access & sharing · Health ID". The edge redirect for `/logs`
  (`infra/cloudflare`) still sends it to `/access`.
- A refusal for an old sign-in (403 `PATIENT_RECENT_AUTH_REQUIRED`) on Approve,
  Share my records or Confirm and share is said in place with a "Sign in again"
  button: it signs out and opens `/sign-in?next=…`. Sign-in goes back to `next`
  when it is a path on this site (`returnPath.ts`), else Home. Any signed-out
  page now opens sign-in the same way (`RequireAccess`), so a session that ran
  out also comes back to its page. With single sign-on on, `/sign-in?next=`
  hands off with `return_to` set to `next` when it is one of app.'s exact
  return pages (`/access` and `/access/share` are; `/access?tab=granted` is
  not, so that one comes back Home), and the sign-out there may first leave for
  the provider's end-session address. Single sign-on stays off at launch.
- A request, access or invitation changed elsewhere (404, 409 or 412) reads the
  lists again, closes the drawer and says so. Share refusals have plain words
  and a next step, with "Choose someone else" for a person who can't receive
  records. The Change buttons are disabled while sharing and are 44px targets.
- Empty lists are designed empty states with the next step. The Activity tab
  shows one where the log is not served (404), instead of nothing.
- Emergency access says the reason given and when it ends, and access a
  facility gave says it can't be ended here; both offer "Contact Health ID
  support". The patient's own decisions read "You gave X access to your
  records" and "You ended X's access". The purpose is said in words.
- Invitations wrap on phones, the pressed button shows it is busy, and a
  confirmed invitation says whether the share it made still runs.
- Orders sent elsewhere: Try again on a failed read, plain priority and route,
  "in progress" for a state the page doesn't know, and Stop asks first.
- Needs the backend (SA-14): shares made with "Share my records" and confirmed
  invitations are not in the access log (0093's classifier drops
  `identity.consent-grant.patient-share` and `identity.share-invitation.confirm`).
- Verified in Chromium at 320, 360, 390 and 1366 px against the mock gateway.
- Review (2026-11-05): "Sign in again" lost its return in the browser: the
  page guard's own redirect to a bare `/sign-in` landed after the button's
  `/sign-in?next=…`, so sign-in went Home. The guard now carries the page in
  `next` (`RequireAccess.tsx`); with single sign-on on, the hand-off from
  `/sign-in?next=` returns to `next` (`sso/SignInHandOff.tsx`). Tests first
  (`RequireAccess.test.tsx`, `sso/handOffPages.test.tsx`, a guarded flow in
  `AccessSharingLaunch.test.tsx`); checked again in Chromium: Approve, then
  Sign in again, now stays on `/sign-in?next=%2Faccess`.

## 2026-11-04: Records, notifications and chat, launch fixes

From the launch audit of the patient Records, Notifications and chat pages (RN-01 to RN-22, HCS-02). Each fix has a test written first (`RecordsLaunchFixes`, `NotificationsLaunchFixes`, `ImportedHistory`, `RecordsChatStyles`, `StagingChat`, `NovuProductionChat`).

- **Add a record (RN-01, HCS-02).** Confirmed on main: the ➕ item, the Records buttons and `?add=record` appear only once the backend has said it keeps the records a patient adds (`patientEntriesServed.ts`). An older `?add=record` link still opens the drawer, as main intends: today's backend refuses its Save, so nothing leaves the device. There is still no build switch: the day a backend serves those routes, photo and file uploads go live with them (see Not done).
- **Records.** Older health records shows only to a patient who has some (RN-07), in theme colours in both themes (RN-03), with the shared Download button, icon and label on one line (RN-13), and 44px tall Previous versions (RN-21). A failed download is said beside its file, with focus kept on its button, which stays focusable while it opens (RN-05). A section that comes back full says only the newest are shown ("Showing your 50 most recent visits; older ones are not shown."), even without the backend's truncated flags (RN-08). Each record button names its date, so two visits can be told apart (RN-17, website part). A search that finds nothing suggests only the kinds of record shown and offers Clear search, back to the field (RN-19).
- **Notifications.** The page asks for the newest 100 and says so when the list is full (RN-11, website part). Mark as read works one at a time, says which is busy, then moves focus to the next unread one with a polite "Marked as read." (RN-09, RN-18). Access requests carry Review request, and other access notices Open Access & sharing (RN-10). From your old Health ID account: each problem is said beside the control that failed, focus goes to the first row Show older added (RN-12), and the card shows only to a patient whose old account has notices; a first read that fails says "If you had an old Health ID account, its notifications couldn't be loaded." with Try again, and no card (RN-22).
- **Chat.** The tab is named "Ask about your records · Health ID" (RN-20). New conversation is off while nothing is saved, and asks before deleting a saved conversation; Cancel keeps it with focus back on the button (RN-16). The coverage toggle is 44px tall and suggestions use theme colours on hover (RN-21).
- **Review (2026-11-05).** An independent review found four more; each fixed, test first. The 44px Previous versions and "Which records can I ask about?" had lost their open/close arrow (a flex summary draws none): they stay list items, with padding and a 44px minimum height (RN-21). On one record type, a search that found nothing said so twice: the page's "Nothing matches" with Clear search is now the only message, older records add no second "no match" line, and a search that matches only other types says how many and offers Show all record types (RN-19). New conversation on the hid-system main chat screen (`Chat.tsx`) deleted at once: it now asks first, as the staging screen does (RN-16). When Try again on old-account notifications finds none, focus no longer drops to the page: a quiet "No notifications from an old account." takes it (RN-22).
- **Checked** in Chromium on the preview against the mock gateway at 320, 360, 390 and 1366px, light and dark: no sideways scroll, the older-records card readable in dark mode, a download failure in view beside its file, the empty Records page with one designed empty state, notification links and focus after Mark as read, and the chat tab title. Not checked on a real phone or on production.
- **Not done here.** RN-02 and RN-15 are for the owner and the backend. Still needing the backend: paging (a cursor) for records and notifications and a Mark all as read route (RN-08, RN-11), and a facility name on visits and notes (RN-17). A build switch that keeps patient uploads off until the NDPA sign-off (RN-01, HCS-02) is the owner's call.

## 2026-11-04: IDs on screen (patient app and staff screens)

- Owner rule: screens show a Health ID and lab sample or accession numbers, and
  no other ids, codes or permission names. Fixed in words:
  - Patients (classic staff): sending an access request says "Access request
    sent. The patient must approve it before records are available.", not the
    request id and the server's status word.
  - Access request lists (classic and blue) and lab and pharmacy work show a
    patient the server has not named as "Patient (name not shown)", not the
    last characters of their record id.
  - Outreach (classic and blue): main already shows a case without its id or
    its temporary record's id, and campaign members by role and date added
    instead of a membership id, and classic Outreach already uses the blue
    screens' words for a case's and a campaign's status and a member's role
    (`memberRoleLabel` in `outreachParts.tsx`); the tests here check that.
  - Document OCR (blue Migrate): main already says a job's patient as "Patient
    (name not shown)" or "Patient not given" in the list, Quick view and the
    opened job, with no "Job" reference; the tests here check that no part of
    either id shows.
  - Patient Records: lab tests and medicines say their status in words, and a
    lab test its priority ("As soon as possible", "Immediately"; "Priority not
    known" for any other value) (`labRequestStatusLabel`, `labPriorityLabel`,
    `medicineStatusLabel` in `plainLabels.ts`).
  - Document OCR (blue Migrate and classic): a job no longer shows its
    document id, version or provider; a job whose file name is not known is
    named "Scanned document" and the document's number on this page
    ("Scanned document 2"), so two such documents can be told apart. Classic
    Document OCR's job status says the blue screen's words ("Checked", "Ready
    to check"), not OCR's status code. `shortId` (the masked last six
    characters of an id) is deleted, as nothing uses it now.
- Tests render fictional UUIDs and assert they, and any part of them, are absent.
- Left for the owner (not changed): the order and share-invitation references
  staff and patients read to each other (8 to 16 characters), the staff
  invitation reference, the Registration ID used to continue a registration,
  the Document OCR screens that find a job by document id, the outreach
  "Patient ID" field, a diagnosis code shown when a patient opens a diagnosis,
  the design sample workspaces (their names come from demo data), and the
  platform admin site (correlation ids for support work).
- Left for the owner, kept on purpose: a blue Outreach campaign's page still
  shows "For Health ID support: Reference <id>, version <n>". It is the only
  place support can get the two values the admin site's "A campaign has lost
  its admin" form needs (Close campaign sends the version as If-Match), and
  Identity has no admin route that lists a group's campaigns. Removing it would
  leave support needing the database to close an orphaned campaign. "Make
  admin" already needs the database: no screen has shown a member's reference
  since main hid membership ids, and the form now says so. The fix is a backend
  route that lists a group's campaigns (reference, current version) and their
  members, so the admin site can pick them instead of having them typed; then
  this support line can go.

## 2026-11-05: EHR frame parity on the product sites (parity report 2.2, 3.1 #7, #15, #21)

Branch `claude/ehr-frame-parity`, after merging main. Each item was checked against the frame on main first; what main already had is recorded, not rebuilt.

- **Start menu (2.2).** The hint "Request record access: From another facility" said the request reached another facility. It asks the patient to share their record with this facility. Main already says "Ask a patient for access: Ask a patient to share their record here" (`ehr-blue/frame/BlueFrame.tsx`; `StartMenu.test.tsx`).
- **Patients and Access requests on every product site (3.1 #7).** Main already lists both in the menu and search on lab., pharmacy., outreach. and migrate., each by its own permission (`ehr-blue/frame/product.ts` SHARED). This branch adds them to the phone tabs (Patients and Access first, then Staff and Audit, never one place twice) and to the Start menu (Find a patient, Ask a patient for access; registration and vitals stay the EHR's), test first (`EhrBlueProductMenu.test.tsx`). `registration-ehr-only.test.tsx` had asserted no Start menu at all on a product site; it now opens Start there and checks that it offers asking for access and never Register a patient. The leftover entries for both in `OPENED_UNLISTED`, and its comment calling them unlisted, are removed: they open because they are listed.
- **A refused product page (#15, 2.4).** Main already lands on the Overview at `/provider` when the product's own page is not open to this session (lab., outreach., migrate.: `EhrBlueProductFallback.test.tsx`), and the pharmacy. site settles on Prescriptions' plain refusal instead of looping (`ProductSiteHome.test.tsx`). Nothing more needed.
- **Page not found (#21).** Main then showed "Page not found / We can’t find that page." with one way back (Home, or a product's own first page), without the address (`ehr-blue/frame/NotFoundPage.tsx`; `EhrBlueFrame.test.tsx`). Correction (23 Nov 2026, parity report 21): those were not classic's words. Classic says "This provider page is unavailable." and "Go to provider overview →" (`staff/App.tsx` catch-all route); the blue page now says the same, see the entry for branch `claude/parity100-home-frame-and-access`.
- **Not done here:** "Use the classic EHR" (2.3, owner decision), and the status labels in What's left (#21's other half).
- **Gates:** typecheck, lint, boundaries, the full vitest (9859 tests; the one stale file above failed and passes after its update, rerun alone), the patient-web build and the launch-build check.

## 2026-11-17: Prescribe form: strength, form, how long for, quantity and priority (hid-system 0125)

Ola's prescription details, on the prescribe form of the blue EHR. Tests first
(`prescribe-dispensing-details.test.tsx`).

- **Shown only when the EHR takes them.** The form reads this consultation's prescriptions list once; only an answer
  with `dispensingDetails: true` adds Strength, Form, How long for (with Days, weeks or months), Quantity to dispense
  (with Quantity unit) and Priority, before Instructions. Without the flag, or if the list cannot be read, the form and
  its request body are today's, key for key.
  The form now reads the prescriptions list once when it opens, for every prescriber, to learn whether the details are taken.
- **Checked as the EHR checks them** (hid-system #255, `CreatePrescriptionWithDetailsDto`): a whole number of 1 to 3650
  with its unit, a quantity above 0 with up to 4 decimal places (at most 99999999.9999) with its unit, 80 characters
  for the strength and the quantity unit. Each pair goes together. Only the details given are sent, under the EHR's
  names (`strength`, `doseForm`, `durationValue`, `durationUnit`, `quantityToDispense`, `quantityUnit`, `priority`).
- **Refusals in plain words.** A refused detail is marked at its field; an incomplete pair says which; if the EHR has
  stopped taking the details since the list was read, the form says so, takes them off, and the next save sends
  today's body.
- **A saved prescription's page** shows each detail the EHR answered (for example "7 days", "21 capsules"), and none
  for a prescription without them. Stat reads "Stat", as everywhere else in the app.
- **Priority's hint** says only what is true: the pharmacy sees it on the prescription, it does not alert them, so
  phone if it cannot wait (the pharmacy work list is not sorted by priority).
- **Not verified live.** Component tests only; the backend (0125) is not released yet and its setting is off.

## 2026-11-18: NIN checks wait for QoreID, say plainly why they could not finish

Branch `claude/nin-check-waits`, hid-system #258 hand-over of 18 Nov, item 2. The sign-up's NIN start
(`POST /identity/patient-enrollments`), the profile's Verify your NIN (`POST /identity/me/verification/nin`) and the
desk's NIN check (`POST /identity/nin/resolve`) ask QoreID, which Identity waits for up to its QoreID timeout (12 s from
hid-system #271; 15 s, at most 20 s, on the 0137 "One QoreID check per NIN" branch, where a second request for the same
NIN waits that long plus 3 s). The gateway gives up at 30 s.

- **Waits.** These three requests wait 30 s (`NIN_CHECK_TIMEOUT_MS`, `ninCheck.ts`); every other request keeps the
  client's 15 s. After 4 s without an answer each screen says "Still checking the NIN. This can take up to a minute."
  in a status line.
- **Plain words, no codes.** 409 `NIN_CHECK_IN_PROGRESS`: "We’re still checking this NIN. Wait a moment, then try
  again." 409 `NIN_CHECK_HELD`: "This NIN check is on hold. Try again after 14:32." (from `retryAfterSeconds`, in the
  person's time zone, rounded up to the minute; "tomorrow" past midnight; "Try again in a few minutes." without it), and
  the button stays off until then. 504 `QOREID_TIMEOUT`, any other 504 and this client's own wait ending: "The NIN check
  is taking longer than usual. Try again in a minute." 400 `NIN_DETAILS_INVALID`: "Those details don’t match the NIN
  record. Check the NIN, name and date of birth, then try again.", with the desk's name and date of birth fields marked
  ("Check this against the NIN record.") and the profile's NIN field. Today's Registration page and a walk-in's New
  Health ID say the same words (`staff/registrationFlow.ts`).
- **Idempotency-Key.** A retry of the same details sends the same key, so it picks up the check already made: the
  sign-up keeps one key per NIN (as before), the desk renews its key on any change to the form (as before), and the
  profile now sends one per NIN and date of birth (Identity's route does not read it yet; 0137 already asks QoreID once
  per NIN). Details refused with `NIN_DETAILS_INVALID` get a new key next time. Keys stay in memory only.
- **`@hid/http`.** A problem's `retryAfterSeconds` member is kept as `HidApiError.retryInSeconds` (whole seconds, 0 to 7
  days); the retry loop's `Retry-After` header handling is unchanged.
- **Tests:** `ninCheckWire.test.ts` (fake timers: not given up at 15 s, given up at 30 s, other calls keep 15 s; the
  answers in words), `NinCheckScreens.test.tsx` (sign-up and profile), `RegistrationNinCheck.test.tsx` (desk),
  `problem-fields.test.ts`. Fictional data only (Patient One, NIN 12345678901).
- **Not on staging yet:** `NIN_CHECK_IN_PROGRESS`, `NIN_CHECK_HELD` and the 0137 store are on the 0137 branch; the desk
  QoreID check (`NIN_DETAILS_INVALID`) is on the desk-qoreid branch. The screens say today's words until they land.

## 2026-11-17: Audit rows in plain English, support console too

The blue Audit trail and the classic facility audit page already said each event in words (`audit/auditRow.ts`). The support console's Audit page and a facility's audit excerpts still showed the action code, the actor's ID, the item's ID, the request reference and the facility ID. Each fix has a test written first (`AuditPlainEnglish`, `auditRow`).

- **Rows.** Support's Audit page and a facility's two excerpts now use the same words as the facility pages: what was done, who did it ("Staff member", "Health ID support", "Patient"...), when, and Allowed, Refused or Failed. A request record reads "A request to Health ID", never its route or method. Why it was done reads in words ("Purpose: caring for a patient"); an unknown purpose reads "another purpose". The Where column says Platform or links "A facility" without its ID. The Details drawer (item, item ID, request reference) is gone.
- **Unknown codes.** A code with no dot that is not the previous system's (lower-case words joined by `_`) now reads "Another action" on every audit page, not "Activity from the previous Health ID system".
- **Filters.** What happened is a list of actions in words, grouped by area; the code is only sent. Result says Allowed, Refused or Failed. Who, Facility ID, Item type and Item ID are no longer typed in: when a link sets one (Principals' "See their activity in Audit", a facility's "Open in Audit"), the page says "Showing one person's activity.", "Showing one facility's activity." or "Showing changes to one facility." with Show everyone, Show all facilities or Show every item. Request code is now Error reference. Every listed action keeps its own option, since the backend matches the action exactly: when two read the same, the option says what tells them apart in brackets, so the two role refusals read "(accounts, facilities and staff)" and "(health records, scanned documents, or not signed in)". An action from a link that has no option shows as "The action from your link", so the filter never reads "Any action" while one is on. Every action the live backend (hid-system afec3f75) writes has its own option: 63 that had no words yet (refused sign-ins, single sign-on sign-outs, allergies, the wave 1 reads, outreach and support actions among them) now have them, and `admin/__tests__/AuditActionOptions.test.ts` checks the list in `backendAuditActions.ts` (made by `scripts/list-backend-audit-actions.mjs`, not run in CI).
- **Not done here.** Request-log rows ("A request to Health ID") can no longer be filtered by what happened, since the backend matches the action exactly and there are about 200 request codes. The page has no export. An error banner can still end "Reference: ..." (`admin/problems.ts`, shared by every console page). Support can no longer type a person's or facility's ID into the filters; they reach those through the links.

## 2026-11-19: One sentence for a NIN QoreID has no record of (owner Q117)

hid-system #279 answers a NIN QoreID has no record of with 422 `NIN_NOT_VERIFIED` on sign-up (`POST /identity/patient-enrollments`), the profile's Verify your NIN (`POST /identity/me/verification/nin`) and the desk NIN check (`POST /identity/nin/resolve`).

- **Words.** All three screens now say "This NIN could not be verified. Check the number and try again." (`ninCheck.ts`, `ninCheckProblem`, outcome `not_verified`), only for that exact status and code. It replaces the sign-up's old words for the code. The older desk screens (`staff/registrationFlow.ts`) say the same.
- **Field and key.** The NIN field is marked (the desk adds "Check this number." under it). As for `NIN_DETAILS_INVALID`, the next submit sends a new Idempotency-Key; the button stays on.
- **Unchanged.** The desk's "does not match" (422 `NIN_VERIFICATION_FAILED`), the profile's 200 `not_verified` and `incomplete`, 409 `PATIENT_NIN_DETAILS_MISMATCH`, 502 `QOREID_PROVIDER_REJECTED` and the four 0137 answers keep their words.
- **Tests:** `NinCheckScreens.test.tsx` (sign-up, profile), `RegistrationNinCheck.test.tsx` (desk), `ninCheckWire.test.ts` (mapping, older desk screens); `AuthStepFocus` and `EnrollmentRecordName` now expect the new sentence. Fictional data only (Patient One, NIN 12345678901).

## 2026-11-23: Home, frame and access parity (parity report 15a, 15c, 16a, 21, 3.3-27, 3.3-47 to 3.3-57)

Branch `claude/parity100-home-frame-and-access`. Website only; no backend contract changes. Each row is checked against the classic screen code (`staff/App.tsx`, `staff/routes/Dashboard.tsx`, `staff/routes/ReviewBanner.tsx`, `AppErrorBoundary.tsx`) and has a test (`ParityHomeFrameAccess.test.tsx`, and the frame tests listed).

- **15a.** A pharmacy site role that can use no pharmacy page (no `pharmacy.work-item.read`) lands on Home, not on Prescriptions' refusal: the frame asks `pageUsable`, not `pageAllowed` (`BlueFrame.tsx`; `ProductSiteHome.test.tsx`, `sites/pharmacySite.test.tsx`).
- **15c.** Facility subscription is in every product site's menu, by `billing.subscription.read` (`product.ts` SHARED).
- **16a.** "Access is limited to your active facility and server permissions." is dropped on purpose: no "permission" wording on blue staff screens (code comment in `BlueFrame.tsx`).
- **21.** Page not found says classic's "This provider page is unavailable." and "Go to provider overview" (`NotFoundPage.tsx`). The 2026-11-05 note above is corrected.
- **3.3-27.** The Facility check card ("Pending", then "Done" once) shows above a product site's own pages.
- **3.3-47, 3.3-48.** "Where are you working?" with classic's sentence, a radio choice, Continue and "Choose a facility to continue." (`ChooseWorkspace.tsx`).
- **3.3-49.** Switching facility asks in place first, as classic's "Working at" did: "You are working at X. Switch to Y?" with Switch facility and Cancel, in the facility menu (now headed "Working at") and on the Switch facility page. After a switch Home opens, as classic's Overview did.
- **3.3-50.** A page the role may not open refuses in its place, in its own words where it has a refusal (Facility subscription already showed its own "Billing access unavailable"), else "<page> unavailable" with the plain refusal sentence (`LivePages.tsx` PageUnavailable). Nobody is sent Home with the old general notice, on any site. Registration and In-person check keep their own refusals (rows 3.3-58 and 3.3-18 are another group's).
- **3.3-51.** The frame names the tab on every move, so classic's ProviderTitle no longer leaves "Page not found · Health ID Provider" between two addresses with one label. Product names in the tab follow the owner's per-product sites (Q88; contract section 53).
- **3.3-52.** A page that fails says "Reload it to try again." and "Go to your overview" (`BluePageBoundary.tsx`).
- **3.3-53.** Home greets as classic's Overview did ("Provider workspace", "Good to see you, <first name>.", "Working at <facility>. All clinical activity uses your current membership and is checked by Health ID."). Home is in every site's menu. Only the address the browser opened (a sign-in's or a reload's) lands on a product's own page; Home chosen from the menu, a page the product does not open, and the overview after a switch stay on Home, as classic's Overview did.
- **3.3-54.** Home has classic's Active facility card with the roles as a badge, and roles read classic's way: a role with no name is "Staff" ("Doctor, Staff"), never its code.
- **3.3-55.** The open patient is classic's "Current patient" card with "Open clinical record", only where the site opens the clinical record (not a Needs attention line).
- **3.3-56.** Home has classic's Workspaces card and its notes. The no-clinical-module note says "Your active facility has no clinical modules for your role." in place of classic's "module permissions" (house rule).
- **3.3-57.** Home has classic's Health ID Migrate card for `ocr.job.read`, where the site opens Document OCR.

## 2026-11-24: Migrate works as before (owner decision over parity report 3.3-53 on product sites)

Branch `claude/migrate-as-before`. Website only; no backend contract changes. Since website release C (live 14:27 UTC 24 Nov), a product site opened its own page only from the browser's first address: on migrate. (and lab., pharmacy., outreach.) a facility switch, the brand, a page the product does not open and a sign-in returning to `/provider` landed on the general Home, and Home was listed in the product's menu. The owner asked for Migrate to work as it did before.

- **Product sites.** `/provider` opens the product's own page for a role that can use it, however it is reached, and Home is listed there only for a role that cannot (`BlueFrame.tsx`, `product.ts` productLists), as at 3379a873. Owner decision recorded in code comments and on row 3.3-53 of `BLUE_EHR_PARITY_2026-11-01.md`. 15a (pharmacy lands on Home through `pageUsable`) and release C's other parity changes stay. The full EHR site is unchanged.
- **The front desk on Migrate.** A receptionist with hid-system 0136's codes (`ocr.job.read-own`, no `ocr.job.read`) signs in to Scan paper records, not Home: the blue sign-in's landing asks `scanAccess(...).followsReadings` for `/provider/ocr` (`signInParts.tsx`). Classic's `PROVIDER_NAVIGATION` keeps its rule. Home's Health ID Migrate card and the Document OCR workspace show for the front desk's own readings too (`BlueHome.tsx`, `liveCards.tsx`).
- **Tests.** New `sites/migrateAsBefore.test.tsx` and `ehr-blue/frame/auth/StaffLandingPath.test.ts`; the site and frame tests release C changed are back to the earlier expectation (`migrateSite`, `labSite`, `pharmacySite`, `outreachSite`, `ProductSiteOtherPages`, `EhrBlueProductFallback`, `EhrBlueFrame`, `ParityHomeFrameAccess`). Fictional data only.

## 2026-12-26: Growth page for the marketing and growth lead

Branch `marketing/dashboard`. Admin only. Owner decisions: a Growth area in the existing admin, for a new growth role;
the role proposes price changes and a founder approves; tasks and performance tracking left out for now; the backend
team builds the data side from `docs/GROWTH_DASHBOARD_SPEC.md`.

- **Growth page** (`admin/Growth.tsx`, `/admin/growth`, `platform.growth.read`): the role's queues (new demo requests,
  price changes waiting), platform figures (patients, staff, facilities on each product, new in the period against the
  period before), the sales funnel for facilities or patients with the biggest drop named in words, and where people
  came from with conversion by source. 7, 30 or 90 days. Each part says "Not set up yet" on 404 and shows no number.
- **Price proposals** (`Pages.tsx` PricingPage): with `platform.pricing.propose` and not `manage`, each price offers
  "Propose a change" (Send for approval); a manager sees "Waiting for approval" with Approve (step-up) and Reject (a
  reason); the proposer can Withdraw and never approve their own. Not offered while the backend answers 404.
- **Spec**: `docs/GROWTH_DASHBOARD_SPEC.md`; `BACKEND-NEEDS.md` points to it.
- **Tests**: new `admin/__tests__/Growth.test.tsx`; price proposal cases in `Pricing.test.tsx`. Fixture data only.

## 2026-12-28: Outreach: results kept on a phone are judged and sent test by test

Branch `feature/outreach-kept-results`. Website only, against the backend live today. For the sensitive tests of a health check, on Health ID Outreach and on the hospital website (`sensitiveQueue.ts`, `sensitiveSave.ts`, `SensitiveTests.tsx`, `HealthChecks.tsx`), and for how long everything Outreach keeps on a device stays there (`offlineQueue.ts`, `outreachGroup.tsx`, `tabMemory.ts`, `staff/App.tsx`).

- **One way to save.** The page and the phone's own sending use the same rule to decide whether a result can go: it is there already, it is free to go, or someone else has recorded another one. They never send the same results at the same time. A save is written on the phone before it is sent, so closing the app, or the session ending, during it loses nothing.
- **Someone else's result.** A save made on the page keeps this volunteer's result and says it replaced theirs. A save the phone sends later never goes over someone else's different result: it is stopped, and the page asks for it to be checked.
- **Two people, one result.** When both recorded the same result, both keep what they ticked and typed; two places they were referred to are joined, each compared as a whole name, and a place either of them took off stays off. Only what this phone itself added is taken off again: a tick or a name someone else recorded stays.
- **Each test on its own.** A test that is stopped, refused or switched off stops alone and is named; the others are sent. An entry kept by the website before this one is read the same way.
- **Put right means put right.** A kept result set back before it is sent comes off the phone. If it may have reached Health ID already, it is corrected there, or the page says what Health ID holds.
- **Names and agreement stay with their test.** Who tested, who counselled and who agreed are never taken from one test to another, and saving a result again without them never blanks what is saved. A name corrected goes on the results that showed the old one, and the page says so when it went on none. A name entered alone never replaces another person's.
- **Only adding to a result never changes it.** A name, a tick or a referral saved with no result chosen never puts an old result back over one someone else has recorded since, nor over one kept since from another page of this phone. The page says so and shows the newer result; a name stays in its box and goes with the next new result (never on another one already recorded). Nothing of it stays on the phone that looks like a new result, also when it was typed with no signal and the phone sends it later. The list of the group it was for says so too, until it has been read, also where the phone sent by itself, and never that such a name was sent. A result put right after an answer was lost is one that was chosen, whatever is ticked beside it. Where the volunteer's own earlier result is still kept on the phone, it stays there with what was added, stopped to be checked: only a result chosen in that save takes the place of someone else's.
- **14 days for each result**, from the day it was typed or last changed. As a session starts, what is past its 14 days is sent first; it is cleared only once Health ID has answered about it past those 14 days, and its owner is told how many were, until they have read it. A person's page says a result was removed only when it was, and that it was sent only when Health ID took it. Registrations and health checks follow the same rule. Every copy of a result that is cleared goes with it. One kept by the website before this one, which wrote only when the first and the last were saved, counts from the last.
- **A clock that was wrong.** What was saved while this device's clock was behind what it had read before, or is dated before anything could be kept or ahead of now, has 14 days from when it is first looked at with the clock right. That holds on a phone used once a month too, and where the browser can't write its notes.
- **A paused group, or Outreach switched off for a time** (423): registrations, health checks and results wait, and go once it is back on. For someone in two groups, the paused one never holds up the other's.
- **An answer that names no reason** (403, 404 or 409 with no code, as during a release) is not a refusal: what was sent waits, and is never cleared for it. It never holds up anything else kept on the phone either, and nor does a refusal that a full phone can't write down.
- **Said wrongly by the website before this one.** Results and health checks it marked "couldn't accept", and registrations and health checks it marked as the group's pause, wait again. Results and health checks are judged against what Health ID holds, and stay refused if Health ID refuses them.
- **Opened with no signal**, a registration Health ID holds says that its earlier results can't be shown, never "Not recorded". Once there is signal, a test ticked before its result was chosen shows the result Health ID holds, with that tick.
- **"Send now", the sign-out question and leaving the page** count these results; those that need checking are said apart; leaving with typed, unsaved results asks first, also with one set back to what it was after a save that got no answer. When the phone sends something by itself, the page names any test typed and not saved yet.
- **A registration that wasn't accepted:** its results can be shown, to be written down, and removing it asks first and says that they go too.
- **Typing is kept** when the phone sends an earlier save, or Health ID answers late, at the same moment. A correction typed meanwhile, or just after, goes over what was just sent, as this volunteer's own; a corrected name goes only on the result it was typed for.
- **Done again.** A test this same volunteer had saved as Invalid or Not done, and has now repeated, goes. Any other earlier result of their own is stopped to be checked, and called theirs, not someone else's.
- **The device's own storage fails for a moment.** What was to be sent waits and is tried again; it is never said to be refused or sent, nor cleared for it. A save that can only be held by the open page says so, and asks before the page is left.
  A database the browser closed (a full phone, or a page long in the background) is opened again. A registration is said to be saved here only once the storage has finished writing it.
  Where it fails as a result that was sent is taken off, the page still says that it was sent; it comes off with the next write that works or on signing out, and is never saved twice.
- **Signal back.** A person opened with no signal is read again once there is signal.
- **The version opened with no signal** (`public/sw-outreach.js`, `outreachShell.ts`). A new release's page is now kept from the page opened with signal (it was read too late before, and only a new worker brought one). It waits beside the one kept, and takes its place once Outreach has opened in it with every file it loaded kept. So a release whose files don't all arrive on weak signal never leaves a blank page: the one before still opens with no signal. While a new release waits, a page opened gives the network 8 seconds, not 4, so that a phone on slow signal gets it. On a phone too full for both, the old one stays whole, with every file it is known to use (kept with it), and all the rest is given back to what is waiting to be sent, files the version before this one had kept of the new release included. On Outreach's and the hospital's sites the worker is put in place only with its offline part (`sw.js`): otherwise the one before stays, and the next opening tries again. What is kept changes one step at a time, so one of the two is always whole. On the hospital website that waiting holds only where Outreach was opened in the last 14 days: elsewhere the newest page is the one kept.
- **The session ended.** The page that says so also says when something this account saved on this phone isn't sent yet, never what or for whom. The sign-out question names test results typed and not saved.
- **Nothing left empty stops a save**, as before.
- **Tests.** `SensitiveSaving.test.tsx` plays each case through the page against a stand-in that keeps results by the backend's rules; `SensitiveSignal.test.tsx` covers signal coming and going; `keptOnPhone.test.tsx`, `keptUntilAnswered.test.tsx`, `keptClock.test.tsx` and `keptSaid.test.tsx` cover the 14 days, a wrong clock, a paused group and what the version before this one kept; `sensitiveQueue.test.ts`, `OfflineOutreach.test.tsx`, `HealthChecksAdded.test.tsx` and `OutreachNoSignal.test.tsx` cover the rest. In `outreachShellWorker.test.ts` the page now takes its answer as a browser does, so it can be read once only. Fictional data only.

## 2026-12-28: a new prescription says when the patient already has that medicine

Branch `feature/prescribing-same-medicine`. Website only, against the backend live today (ORD-10 phase 1, ORD-13).

- **The same medicine.** On a new prescription, once a medicine is picked or its field is left, the page asks the EHR whether the patient already has a current prescription for it at this facility, and shows the EHR's sentence above Save with each one: the medicine, its status and its dates, five at most and how many more. It is a warning only: Save stays on, and the question before saving says it again. An answer for a medicine since changed is never shown. Nothing of the check is drawn while a button is being pressed (`parts/afterPress.ts`), so Save stays where it is under the press.
- **After the save** the prescription's page says what the save's own check found, in the same announcement as "Clinical record saved.", until something is changed there.
- **A check that couldn't run, or hasn't answered yet,** is said on the page and in the question before saving, and never taken for nothing found. A save never waits for it. Where nothing is found the page says nothing. Only the latest request's answer is shown, and after a save that may have gone through the medicine is asked about again.
- **Interactions.** Above Save it always says that drug interactions are not checked by Health ID.
- The check sends the medicine in the request's body, never in the address. `RecordForm` can now tell a page when a field is left (`onFieldLeft`).
- **After Lane D's read (28 Dec):** an answer that arrives while the question is open takes the place of "hasn't finished checking" there, in a live region, and Confirm stays on. A fixed line above Save says what the check covers: current prescriptions written at this facility, by medicine name. After a save with no clear answer the form says that it may have gone through, since the prescription listed can be that one; once another has been sent after it, that an earlier one may have. Where the check finishes with nothing found while the question is open, the question says so, in Lane D's words; above Save the page stays quiet. On the prescription's page, what the save's own check found stays until something there has changed: a change that is refused leaves it. The region that says it is on the page before its words are.
- **Not built:** the check when a prescription is activated, and medicines of the same class (ORD-10 phase 2).

## 2026-12-28: Registration: a second approver may create a Health ID after a possible match

Branch `feature/create-health-id-second-approver`, for hid-system migration 0177 (hid-system#453, final at a3d503d1). Release
before that backend or with it, never after: from 0177 on, opening a registration can put it under review, and the page
before this one then offers an approver only the link. On an Identity before 0177 the page is as it was.

- **Hospital registration** (`registration/RegistrationRecord.tsx`): with a NIN and one or more possible matches, an
  approver who did not start the registration may link a match, as before, or create a new Health ID, with a written
  reason. The person's date of birth, as registered, is shown next to the matches. The approver who started it may
  only link, and is told that another approver must create it; staff who don't approve are told to ask an approver. Opened
  by its Registration ID, the case says the person's name, date of birth and who started it while it is under review.
  With the matches not shown, nothing is offered.
- **Decided on who matches now.** When an approver opens an undecided registration with a NIN, Identity looks again for
  people who match it, lists them all and puts it under review, also when nobody was listed before. The page shows what
  that answer says, not what the list said: the matches, the link, and "Create Health ID" for an approver who did not start it.
- **A match found since** (`staff/registrationFlow.ts` `afterRefusedDecision`, both pages): Identity refuses a new Health ID
  while someone who matches is not listed (409), and any decision on a registration that someone else's opening changed (412,
  or 403 for the approver who started it). After any 403, 409 or 412 to a decision the page reads the registration again. If
  it lists someone not shown before, the page shows them and says that no Health ID was created (or that they were not
  linked) and that a possible match has been found since and must be checked first. That goes for a registration
  without a NIN too, whenever its case lists someone new. If someone else has decided it, with a NIN or without, the page shows what they decided and says so. Otherwise the refusal keeps the words it had. The code
  `REGISTRATION_NEW_MATCH_FOUND` picks words only. If that read fails, the page says how to see them: Refresh, or try again.
- **A link refused for the person chosen** (`linkRefusedText`, all three pages): Identity's `PATIENT_ALREADY_HAS_NIN` and
  `PATIENT_NOT_A_REVIEW_CANDIDATE` say why, and neither says to try again. "Check the other matches" is said only while others
  are listed, and a new Health ID only where that page offers this member one. It isn't suggested in place of a record that is
  no longer active, as they may have another. Someone found since is said and shown as above. (branch `feature/unfinished-registrations`)
- **Opened again on the same visit** (`Registration.tsx` `openVisit`): a registration under "Continue a registration" is read
  again before it is shown, as a row of the list is, so nothing is offered on what it said before.
- **A form goes with the version it was opened on** (`RegistrationRecord.tsx`): once more matches are listed, the open
  form closes with the reason typed in it, so a second press of the same button decides nothing. Focus goes to the heading.
- **An Identity before 0177** doesn't say in the case who started it (`createdByMe`): the page then offers the link only,
  in the words it had, wherever the case was opened from. Reading a case never lists anyone new there, so a refused decision
  says what it said; the one difference is that one more read.
- **Pharmacy and lab** (`pharmacy/newHealthId.tsx`): whoever fills in this form started the registration. The form says
  that another approver must decide, where they do it at a pharmacy, a lab and a hospital, and to write the Registration ID
  down; "Check again" shows the Health ID once it is made. That approver opens the registration on any sale or request with
  no Health ID ("Open a registration", also while NIN checks are off), as a pharmacy or a lab of its own has no Registration
  page: they compare, link or create the Health ID, and send it or leave that to whoever started it. Back keeps a way to every
  registration started in the form and left waiting, whatever else is opened there. An Identity before 0177 keeps "Someone new"
  for a registration without a NIN; with one, only the link is offered, and the form says that a new Health ID can't be made there yet.
  - **Whose it is** (`registeredAs()`): a registration opened by its ID shows the name and date of birth it was registered with. The
    case leaves them out while it only waits and once it is decided (before 0177, always), so they are read from the facility's
    list, which approvers may see: only that stage and kind, a page at a time, and no further than the one asked for. Where they
    can't be read it doesn't open, and nothing can be linked, made or sent. No name is typed for a registration any more.
  - **Its Registration ID** is on the matches screen of every registration started here, and in each notice that one isn't finished:
    on its own line, broken only at its hyphens, with a Copy button.
  - **Why, past a possible match:** whoever links or creates there writes the reason, 8 to 500 characters, as on the hospital's
    page. It is written again once other people are listed. For one opened by its ID with nobody listed, the reason recorded
    says that, and no longer that the person asked for it there.
  - **"New sale" and "New request" ask first** while a registration in the form isn't finished, with its Registration ID, while
    staff haven't said whose the sale or the request is, and while Health ID hasn't answered. So does the lab's "Open work list".
    An answer that comes while they are asked is said there, and leaves the focus there.
    They ask too while a Health ID that was made isn't on the sale or the request yet; one that was sent already asks nothing. The
    lab's form for the request before this one no longer changes what is asked about this one. What is left is known to the page
    before the screen shows it (`useLayoutEffect`), so a press in that same moment goes by it.
- **Whose sale, whose request, and whose email** (Sell, Sales & receipts, the lab's New request): the form sits on one customer's
  sale or one patient's request, and nothing takes a Health ID off it again. Two rules in `newHealthId.tsx` hold for every way to
  a Health ID there. The straight way is Create, and then either nobody matches or staff press "This is them" or "Someone new" on
  the screen that Create opened, with nothing in between.
  - **The email** (`settle()`): it goes by itself only on the straight way. Every way back to a registration ("Go back to it", "Open
    a registration", "Check again") goes through one function, `comeBack()`. After a decision made there, one
    someone else made, or a Health ID the NIN check itself finds, the form shows whose it is, with the date of birth, and the email
    in its box, and nothing goes until staff press "Send their Health ID". The email shown is the one on the form only while the form still holds that same person (first name, last name,
    date of birth and NIN). Otherwise it is the one given with that registration, or none. The one the box shows is kept with
    their registration from then on, whether it was put right in the box or on the form before.
  - **The sale or the request** (`give()`): the Health ID goes on it by itself only on the straight way, and only where the form has
    had to do with one person, nobody was started on that sale or request before, and the name and the age on it are theirs. The name
    agrees where all of it is in theirs, their first name too; a sale with no name has nothing to compare. Everyone Create was pressed for is counted before Identity is asked, so a start whose answer was lost
    or refused counts too, and so does everyone whose registration was opened by its ID and shown. In every other case staff are
    asked, by name and date of birth, whether the sale or the request is theirs, and why they are asked. "No" goes back to the form
    with nothing added. Putting a mistyped name, date of birth or NIN right costs one such question.
  - **The way back stays** on the form until their Health ID is sent from it, also after a decision, and where a registration was
    made but the Health ID couldn't be: typing them again may not find it. It says only what is known: that it is waiting for a
    decision, that they have a Health ID, or to go back to it to see what is left. One person has one way back, to the
    registration of theirs started last, while it is open: Identity holds one undecided registration for a NIN, so an earlier one
    was decided before a later was made. One the NIN check itself finds needs none, as typing them again finds it. One whose NIN
    wasn't typed there keeps its own way back, whoever else of that name is typed or sent, until it is sent or turned down itself.
  - **Two people of the same name:** the notice of a registration left waiting and its button, the possible matches, the Health ID
    shown and the last question all give the date of birth, where it is known. Each "This is them" says it to a screen reader too.
    When a registration was started tells two of one name and one date of birth apart. Where it is known it is on its notice, on every
    screen that a way back leads to, and in the last question, and the buttons say it too where two of them are there. It is known for
    one in this member's own list, as the list says, and for one started in the form, by the press of Create that started it: where no
    answer came, by the first press of that same Create. For one opened by its Registration ID it is not always known, and then nothing
    is said of it. An earlier registration that Create leads on to says its own start, where that is known.
  - A new person whom nobody matches, and "This is them" straight after Create, go through as before.
- **Decided differently meanwhile:** if someone else linked another person or made a new Health ID while staff pressed "This is
  them" or "Someone new", the form shows that Health ID, says that it is not the one they chose and whose it is, and sends
  nothing. It says to ask the approver who decided it first, and sending is then not the main button. Where it is another
  person's Health ID, the screen, the slip and the question about the sale or the request name that person, not the one who was
  registered; where the matches didn't list them, nobody can see whose it is, so it can't be sent or used there. Sending it is a button of its own, not offered for one made without a NIN.
- **What was decided is said each time** (`decision()`), whatever way staff come to it: "Go back to it", "Check again", its
  Registration ID, or the NIN check, which finds a person by the decision on an earlier registration of theirs. A new Health ID
  is said to be new. A link is said to be to a Health ID that already existed, and whose, by the matches the form showed. It is
  held against what staff chose there, which is remembered before Identity is asked, as its answer can be lost. If it isn't what
  they chose, or is for another name or date of birth than was registered, that person is named and the approver is asked first.
  One opened by its ID in a new form says that whose it is can't be shown there, and to ask the approver first. The question, the
  panel and the slip then name no owner: "Is HID-… this customer's Health ID?" (patient's, in the lab) and "Registered as (name)".
  Where the NIN check finds someone whose earlier registration this form showed, that one is read again (`earlierOf()`), so typing
  them again says the same as going back to it. Not one made without a NIN: nothing can be sent from it.
- **Another person, another form** (`whoIsIt()`). It is another person once two of the three have changed: their name, their date of
  birth and their NIN. The email, phone, address, stated Health ID, consent and sex are asked for again then, and the form says
  so; a NIN that is still the one from before goes too. One of the three alone is a slip put right, and keeps everything, but for
  a NIN once a registration was started with it: that NIN is theirs, and with another whole one the form is for another person. It is
  theirs too where no answer came, or where a registration was there already for it (409). A NIN that was refused with nothing
  started can be put right. They are held against the details the rest was given with until it is emptied: pressing Create in between changes nothing there. "No,
  leave this sale as it is" opens an empty form if it still holds the person who was asked about, and else leaves it alone.
- **Sending it:** while it is sent, the form says so and has the focus. A 409 means that it was sent already, that there is
  an account, or that the registration has changed: the form says that, offers no Try again, and lets the Health ID be used; Back is to the email, to type another. An email Identity doesn't accept (400, 422) is said as that, in the same way, with Back as the main button.
  For someone registered there just now it says "Not sent", as nothing had been sent before. The panel and the slip say "Not
  sent" only when that is known. An approver who opens a registration with no Health ID yet is told that sending creates it. A
  registration made without a NIN gets no account (0032), so no email is asked for and nothing is sent; the reason is the
  Registration page's. The form never says to refresh the page, which would lose the sale.
- **Once it is added** (Sell, Sales & receipts): the Health ID and its slip stay on screen, with the focus, until staff press
  Close or start a new sale. One added late, once the next customer is being served, no longer brings the earlier sale back.
- A NIN whose registration is already started and not finished says so, in both places, and that it may be at another facility:
  there is one open registration per NIN across all of them. An ID that no registration here has says that.
- Possible matches' dates of birth read as "2 Jan 1990", like every other date.
- **Tests:** `RegistrationCases.test.tsx`, `Registration.test.tsx`, `NewHealthIdDesk.test.tsx`, and `HealthIdForSale.test.tsx` for
  each place the form is, with the rules as two tables: every way through a decision, and every way back with everyone else who can
  have been there and every email that can be on the form. Made-up people only.
- **Found again** (branch `feature/unfinished-registrations`, the same form in all its places):
  - **The ones a member started** (`pharmacy/ownRegistrations.tsx`): "Open a registration" also lists the registrations this member
    started at this facility that wait for a decision: name, date of birth, when, and Open, which says all three to a screen
    reader. It is their own list (`view=mine`), one page of 100 for each of the two states one waits in, read when the panel opens and never on a timer or as the form
    opens. One already decided isn't in it, as Identity's list doesn't say whether its Health ID was sent: the panel says so, and
    that those, and older ones, are opened by their ID. The matches screen says the same: once it is decided, its ID is needed. One
    goes the way every way back goes (`comeBack()`), its email isn't known, and the reason recorded says who opened it again.
    One without a NIN that their own list shows is theirs, also on an Identity before 0177: another approver must decide it.
  - **After Create** without an answer, or refused with a 409, that list is read once for that name and date of birth. Two people
    can share both, so what is said goes by the NIN (`offerOwn()`). One typed there with the same NIN is said to be theirs. One
    typed there with another NIN is never offered, and the form says that it has another NIN. Of any other the list doesn't say
    whose it is: a single one is offered with the day it was started and "Check that it is the same person before you go on.";
    with more than one, none is, and the form says to look under "Open a registration". Nothing typed for the person on the form
    goes with one that wasn't typed there: its email box is empty. Where none fits, or the list can't be read within 8 seconds,
    nothing is offered. "Go back to it" stays, with the focus, until there is an answer. Create again is still the same request,
    and one gone back to first and then found by Create counts as one person. One found either way counts as started in the form:
    its notice, its Registration ID, and the question before the next sale or request.
  - **Leaving the page asks first too** (`parts/askBeforeLeaving.ts`): any link, the side menu, the back links of the lab's New
    request and of a sale, a phone's Menu (it takes the page's place) and the browser's Back, in the same sheet, and only while
    something isn't finished. Back is heard before the router hears it (`browserBack.ts`, started in `main.tsx`), and the page is
    put back first, so nothing on it is lost. Help, All guides,
    Search's Enter and a notification ask too (`leaveFor`); the facility switch, signing out and closing the tab don't. While it is
    asked, Tab, Escape and a press are the question's alone, over a phone's Start sheet and the top bar's menus too (`AppShell.tsx`),
    and focus goes back to the link. A sale that isn't found when it is read again asks as well, about what was started on it. A
    form that was left reads nothing more once an answer comes.
  - **A sale or a request that already has a Health ID:** after a refusal the bill is read again. If it has a patient, the form
    says whose Health ID it is on, with Close, and offers no Try again.
  - A refusal comes into view, clear of a phone's fixed bars. The whole email stands under its box as it will be used. The facility
    list behind `registeredAs()` is read 100 at a time. One opened by its ID and sent from the form isn't offered again; one shown
    there as "can have a new Health ID" is remembered. "No, leave this sale as it is" empties the form only if name, date of birth
    and NIN are all still theirs, and not for one opened by its ID while a NIN is typed.
  - A record's actions (`departments.css`) wrap inside their button, so the hospital's Registration page fits at 360px.
  - **A button stays where it is while it is pressed.** What leaving a box changes on the form, and what Health ID answers, is drawn
    once no button or link is being pressed (`clinical/parts/afterPress.ts`, `parts/answers.ts`): in the form, in the question before
    the next sale or request, and as a sale or a request is put on a Health ID. An answer waits for the end of the press only, and is still
    acted on where the form was left by that press. "They agree" is ticked before the box it was pressed from is left, so a new tick is
    the new person's, and a tick that was the first one's goes when it is pressed. Seen in Chromium at 1280px with a mouse and at 820
    and 390px with touch, with stand-in answers after 50, 300 and 600 ms and presses of 90 and 700 ms, some of them also with the
    browser's own scroll anchoring off.
  - Seen in Chromium at 360, 390 and 1280px with stand-in answers: every word of each refusal clear of the bars at 740px
    and at 400px high, each way out asked, and no page wider than its screen. What is said now of two people of one name, and when each
    registration was started, came after that and is checked by the tests only.
- **Small ones.** The question whose the sale or the request is comes before the Health ID, with the focus, so a phone shows it. Long names wrap. "Copied." is said for a moment only. The lab's form opens with the focus on its title. The panel says "Health ID for (name)", true also for someone who had one. Where they had one and there is an account already, the slip says to sign in with the email they signed up with. With the receipt and the slip both on the page, the browser's own Print prints the receipt alone. "Try again" for a sale or a request that wasn't added keeps the keyboard focus on their Health ID. "Check again" while NIN checks are off moves it to where the work goes on.

## 2026-12-28: two refusals that only test (QA) accounts get are said plainly (hid-system#456)
- **A platform role for a test account** (409 `SEALED_QA_PLATFORM_ROLE_REFUSED`, Users and roles): "This is a test (QA) account, so it can’t have a platform role. Nothing was changed." It was said as if someone else had changed the item.
- **A phone number for a test account** (409 `QA_PATIENT_PHONE_NOT_ALLOWED`, the patient's own profile): "This is a test (QA) account, so it can’t have a phone number.", under the phone number.
- The codes only choose the words. Before the backend sends them, both pages say what they said before.

## 2026-12-28: staff are named as records name them

Branch `feature/staff-registered-names`, for hid-system release 3 (0173, SX-9 `registeredName`). Safe before that backend: it then shows what it showed.

- Where the website looks a name up itself (appointments, emergency, "Accepted by" in the pharmacy), a member of staff who goes by another name than the one they are registered with reads "Chi Fictional (registered as Chidinma Fictional)", as the backend writes it in every record. The rule is in one place, `recordName` in `staff/api.ts`, and is the backend's own (`identity.staff_record_name`).
- `STAFF_NAME_CHANGE_ENABLED` stays off until this is live.

## 2026-12-28: what a save says reaches the order's page, and a lab request the laboratory doesn't have says so

Branch `feature/order-message-after-save`. No backend change.

- **After saving a prescription or a lab request**, what the save says is on the page it opens: saved, sent, where it waits, and each warning. The message is kept in memory for the open patient and that order (`leaveForOrder`, `leftForOrder`, `saidOnce` in `consult/orders/orders.ts`), as `parts/chart.tsx` keeps what it keeps. The order's page says it once: a page left while it was still loading has not said it yet, and one that has never says it again, when it may no longer be true. Opening another patient, or the same one again, ends it.
- **An active lab request that the laboratory has no copy of says so for good** (words agreed with Lane D): "Not received by Demo Hospital laboratory yet", in the caution tone, in the consultation, its history, triage's history and "Ordered by me"; on the request's page with what to do ("Press Send to Lab, or contact the laboratory."). The line that says Lab may already be working on it is not shown beside it, and whoever can't send it from there is told whom to ask. It goes once Lab has accepted the request. After a send with no clear answer the request is read again, and while the page can't tell what the EHR holds now (a read that failed, a send to another laboratory that went or may have gone), it isn't said. What such a send said stays on the page once its form is closed, until a read or another send settles it; where the read settles it, or shows that the request changed meanwhile, the page says so and the form goes. That read locks nothing.
- **When the laboratory did get it.** After a create that Lab refused or didn't confirm, and after Send to Lab with no clear answer where the laboratory had no copy before, a read that shows the laboratory has the request puts Lane D's words in place of the warning: "Demo Hospital laboratory has this request." The laboratory's progress doesn't say which version it holds, so everywhere else the warning stays, and always the one that Lab holds an earlier version.
- It is said only when the EHR's answer says that the request went nowhere else (`orderRoute: null`). An answer that leaves the route out says nothing about it: the chart summary sends no route yet, so it stays silent there until it does. A laboratory that couldn't be asked still reads "Progress not available right now". Prescriptions are as they were.
- **Tests:** `journeys/message-after-save.test.tsx` goes through the whole frame: the laboratory accepting, refusing, not confirming and finding the request changed; another laboratory taking it, refusing it and not answering; a draft; a prescription; a page left while it loads; Back; another patient opened afterwards. Made-up people only.

## 2026-12-28: lab requests the laboratory doesn't have, and what a send says, hold together

Branch `feature/orders-small-points`, on the change above and the same-medicine check. No backend change. The words are Lane D's or were checked by them, except what is left of a sentence without the part that no longer holds.

- **"Not received by Demo Hospital laboratory yet"** now follows the EHR's own rule for a route in force (`routeInForce`; here `routedElsewhere`): it is also said where another laboratory declined the request, where it was withdrawn before it was accepted, or where it was not accepted in time. A route the answer leaves out still says nothing. Where the patient stopped the send, the request's page says "Ask the patient before you send it." to someone who can send it, and to anyone else "Ask the patient if they still want the test here. If they do, someone who may send requests to Lab can send it.", with nothing beside it that asks for the send whatever the patient says. Older active requests that never reached a laboratory show the line from the first day.
- **"Cancel request"** is offered while the laboratory has no copy, with "The laboratory doesn't have this request, so cancelling it here is enough." The page reads the request again just before: it cancels only where that read shows no copy, at the version shown, and otherwise says why not and whom to contact. The other actions wait until it is done, and it says what it came to, also where its form was closed meanwhile. Once confirmed it is carried out also where the page is left; the request, opened after it has ended, says once what became of it where it isn't cancelled: refused, not checked, or not confirmed, and whom to contact where the laboratory has it by then.
- **How a cancellation ended** goes by the request as read after it. After a refusal: "Your cancellation did not go through. This request still stands."; after no answer: "Health ID didn't confirm the cancellation. This request still stands. Cancel it again if the test should not be done." Both say "Check the request." instead where the request has changed since "Cancel request" was pressed, can't be read, or the laboratory can't be asked. Where the page is still open and no answer came, it reads the request again first: it says "This lab request is cancelled." where it is, and whom to contact where the laboratory has it; where nothing has changed, the form says so and keeps the reason. Where the read after a cancellation fails, "Try again" stands beside the words, which then follow what the request shows; no list is named, as this page has none. A refusal that says why keeps its own words in the form, and one because the request changed says that on the page.
- **A cancelled request that the laboratory has a copy of** says, each time it is opened, "Demo Hospital laboratory has this request, and isn't told that it was cancelled here. Contact the laboratory if the test should not be done." Once there are results it says so instead: "This request was cancelled here, but Demo Hospital laboratory did the test and the results are ready. Check them.", or, where only some are, "... has some results ready. Check them, and contact the laboratory if the rest should not be done." It goes by the request's own progress (`ownProgress`: `results_ready` is every result released, `some_results_ready` at least one), which is read again, behind the page, when released results are shown on it; where the laboratory can't be asked then, what it says stays. A request opened while the laboratory can't be asked says nothing of it.
- **"Demo Hospital laboratory has this request."** also stands after the first activation of a draft, and only at the version that was saved. After a resume, and after a create whose answer names no request, the warning stays, without the part that the request's own progress answers. A warning asks for Send to Lab only where the request as read can still be sent there.
- **What a save says is kept for the patient's record** while the member is at work there (`StaffPeriod` in `staff/App.tsx`): closing the patient and opening them again doesn't lose it. A save answered while another patient is open moves nobody, and its order says it when it is opened. In memory only, gone at sign-out, for another account and at another facility.
- **After a create whose send to another laboratory had no answer** the page says what is saved, and what to do in a minute. A send from the order's own page that had no answer says that the order was sent where the order, read again, shows it there. Otherwise it names the facility and says to open the order again in a minute, before a prescription is sent or printed, or a lab request sent again; that page has no list to check. While it says so, nothing beside it asks for a send to this hospital's own laboratory: a request that the laboratory has no copy of says only "Not received by Demo Hospital laboratory yet." The pages that have a list keep "Check the list before sending it again" (`staff/orderRoutes.ts`). Where the check of the patient's access just before the send fails, nothing was sent, and the page says only that failure.
- **An order of a consultation that was marked entered in error**: every send says so in the same words, a prescription's and a lab request's (`VISIT_IN_ERROR`). So does Complete. Once the order's page knows it, it offers no send, Activate, Resume or Complete, asks for none, and keeps saying why. Put on hold, Cancel and Mark entered in error stay, as the EHR takes them.
- **"Try again" keeps the warning it stands beside**, whether the order can be read then or not.
- **Send to Lab.** Lab's answer that it already holds the request stays on the page until the request is opened again, said once, in the form or above the actions, and isn't read again for. No other send is asked for beside it: one that had no answer then says only "We couldn't reach the laboratory." Where Lab accepted a send and the request has changed since, that is a warning, and it stays as long: "Lab accepted this lab request as it was when it was sent. It has changed since, and Lab isn't told of the change. Contact the laboratory." After either, a request that is resumed, and whose resumption Lab doesn't accept, says that Lab holds an earlier version, and to contact the laboratory. Once Lab has accepted a send, or the request as read shows that the laboratory has it, nothing another one pressed by then comes to is said. Of a request the laboratory has, the page never says that it may not have been sent: a send with no answer says only that the laboratory couldn't be reached. A read that ends late closes only the Send to Lab form. "Send it again if it is still needed" is said only where it can be sent from the page; elsewhere the page says to check the request and whom to contact. A warning that the request changed is brought into view.
- **A list's notice** ("This list changed since it was opened, so it shows the newest entries again." in a consultation and its history, and its like on "Ordered by me") is drawn in a region that is on the page before it, so that a screen reader says it (`Announced` in `parts/Notices.tsx`).
- **Left for a later change:** a page of the request that is open when a cancellation ends will say how it ended, an order that is opened later will say that a send to another facility had no answer, and while the page is open that will stay said beside any later warning.
- **Tests:** `consult-orders.test.tsx`, `order-progress.test.ts`, `ordered-by-me.test.tsx`, `triage.test.tsx`, `chart-summary.test.tsx`, and through the whole frame `journeys/message-after-save.test.tsx`, whose stand-in answers a create as the live EHR does. Made-up people only.

## 2026-12-29: a lab result that the laboratory is correcting says so

- `correctionPending` (hid-system `docs/INTERFACE_CONTRACT.md`, "The released view of a result") is read wherever a clinician
  opens a request's released results: the order's page, the emergency summary, and the older clinical page (`staff/labRevisions.tsx`,
  `correctionOf`). The words are the clinical lead's.
- Before the value: "The lab is correcting this result. The value below is the earlier one. Check with the lab before you use it."
  Beside "Released": "Being corrected". The other results of the request stay as they are. Without the field nothing is said.
- **Print result** leaves that result out and says "Not printed: the lab is correcting this result.", on the page and in its place
  on the paper. With nothing else to print, the button isn't offered.
- A result entered in error keeps "do not use it": it gets the badge, and not the sentence that says to ask the lab before using it.
- Orders sent to another laboratory don't carry the field yet.

## 2026-12-29: "Print result" reads the results again before it prints

- A paper lasts longer than a page that was left open. On the order's page, **Print result** reads the released results again
  first, and prints only what the page shows (`consult/orders/Results.tsx`). Each print is one more audited read.
- Where what the paper would hold has changed since they were opened (a corrected or added result, or one now entered in error or
  being corrected), nothing is printed: the page shows them as they are now, and says "These results have changed since you opened them, so they were not
  printed. Check them, then press Print result again."
- Where they can't be read again, nothing is printed, and the page says so. A refused read hides them, as "Refresh released
  results" does. Leaving the page or refreshing drops the print, and so does a read with no answer after 15 seconds.
- The print still starts in the press, as Safari opens the paper's tab only then. Every paper's tab now says from the start that
  the paper is being made ready (`print/printPaper.ts`), and closes where its page is left first (`parts/clinicalPrint.tsx`).

## 2026-12-29: the patient's chat says again which records could not be read

Branch `feature/chat-lab-unread-words`. No backend change.

- Under an answer, the chat says what could not be read: "Your lab results could not be checked just now. This does not mean that
  you have none. Please ask again later." (Lane D's words) and "Some scanned documents could not be read." The backend has worded
  its notes differently since 11 November, so only the general line showed. Both wordings are known now (`routes/PatientRecordChat.tsx`).

## 2026-12-29: an approver can close a registration (hid-system#472)

Branch `feature/close-registration`. For the hospital's Patient registration, classic registration, and "New Health ID" in a sale, a paper prescription and a lab request. Right with today's Identity too, which sends none of this.

- **"Close registration"**, for approvers, also of one they started: an undecided registration with a NIN is ended without a Health ID, and the NIN can be registered again. It asks first and needs a reason (`staff/CloseRegistration.tsx`). A press without an answer is the same request when it is pressed again. Such a registration reads "Closed", never "Cancelled". In "New Health ID" it says that they can be registered again there, and Create then starts a new one.
- **When it is offered.** Under review, only where Identity says `candidatesShown`: one before #472 doesn't, and can't close. With nobody listed both answer the same, so it is offered; a 404 for a registration that can still be read then says "Registrations can’t be closed here yet. Nothing was changed.", and it isn't offered on it again until it is read again (Refresh, or opened again). So the backend goes first. A page open across the release gets Close without being loaded again.
- **A NIN that a patient has already:** nobody can be linked or made new for it, so only Close is left, and checking the NIN again then finds them, but only with the name and date of birth on their Health ID: Identity answers any other as it does a NIN record that doesn't match (422 `NIN_VERIFICATION_FAILED`), and doesn't say whose the NIN is. Every page says so, before the Close and after it, and that refusal now says what to check in place of the general "try again". "New Health ID" still shows the possible matches then, as one of them may be that patient. Nobody is said there to have decided it. `approve-new` still answers a plain `CONFLICT` when it finds that before it starts, so it is told apart by its text (`isNinTaken`) until Identity sends `NIN_ALREADY_LINKED` there too.
- **Who isn't shown the possible matches** reads that it waits for an approver, and who started it. A missing count is never read as none.
- **A listed patient whose record is no longer active** says so, and can't be picked.

## 2026-12-29: the payment pages hold a pharmacy's whole day (hid-system#478)

For Payments, End of day, Payment setup, the pharmacy's Sell, Sales, Stock and paper prescriptions. The backend goes first: before hid-system#478 it refuses these saves (400).

- **Money waiting to be checked is never called paid:** the payment step, the receipt, the sales list, the sale and Payments say "Waiting for check" and who can confirm it. The items aren't handed over until then, and the next customer can be served.
- **After a payment without an answer** the bill is read again before an amount is offered. Where it can't be read, the page says "We don't know yet if the last payment was saved. Don't take the money again". This is kept in the page's memory only, and is gone after a reload; the server's version check still refuses a second payment then.
- **End of day** reads the day again when the tab comes back, before confirming and after a refusal, and says when it changed. Transfers waiting for check are in its figures, and it says so.
- **A refunded sale** reads "Refunded" and offers no payment. A cancelled bill never asks for money.
- **Payments** is in the pharmacy's own menu for those who may confirm transfers. **Payment setup** warns when only one person can, and that this person can't refund or cancel what they took.
- **Boxes** use the server's limits, and the box it names is marked. A paper prescription can't be dated in the future.
- **Left for later:** billing of a dispensed prescription, and the rules for a person who works alone; both need the backend.
- **Tests:** the commerce and pharmacy folders and `frame/BillingOnEverySite.test.tsx`. Made-up people only.

## 2026-12-29: two small points on registrations left unfinished (on health#455)

Branch `feature/registrations-small-points`. No backend change.

- **The list of registrations started here and still waiting** (`ownRegistrations.tsx`) is read by state: one page of 100 for each of the two states one waits in, the first before the second, which a registration moves to once a match is found. So one that still waits is listed however many newer ones have been decided. "Some older ones … aren't shown" is said where either has more than a page.
- **The top bar's ways to another page ask too** while a registration isn't finished: Help, the facility menu's Help, All guides, the support chat's guides, Enter in Search, a notification, and "See what's left" in the demo note. Search for the page that is open already asks nothing. After Cancel the focus is back on what was pressed, or on the button that opened it. The facility switch, signing out and closing the tab still don't ask. What opens another page from a button or a key goes through `leaveFor` (`browserBack.ts`), and the page that asks holds it (`holdPage`), as it does links and the browser's Back. Where no page asks, they open at once, as before.
- **Tests:** `frame/LeavingFromTheTopBar.test.tsx` (each way through the whole frame with a real question: asked, cancelled and not asked), `browserBack.test.ts`, and in `HealthIdForSale.test.tsx` a hundred newer decided ones, a page that is full in either state, one that moves between the two reads, and Help asked and not.

## 2026-12-29: why the patient page's chart summary never showed, and why it stays off for now

Branch `feature/chart-summary-allowed` (health#458). No backend change. Nothing changes on screen: the patient page shows "Visits here", as before.

- **It never showed** because `ehr.chartSummary` was not among the calls the staff site may make (`packages/contracts/src/boundaries.ts`): the
  client refused it before it was sent, and the page fell back. The page's own tests replace the client, so they could not see this.
- **It stays off.** The first look in a real browser with real services found that it isn't ready for clinicians. What it needs is listed for the
  team; both the website and the backend have a part. To turn it on, add the name to `boundaries.ts` and empty `HELD_BACK` in the test.
- **Already done for it** (Lane D's words): every list says that it is this facility's alone, and to ask the patient about the rest. A problem says
  how sure it is. A medicine says its dates. For someone under 18 no vital is marked High or Low and no BMI is worked out.
- **Test:** `routesAllowed.test.ts` looks up every address that `staff/api.ts` and `api.ts` name, as the client does, so that a refused one is
  a decision and never an oversight.

## 2026-12-29: the allergies an old Health ID kept, for clinicians (hid-system#480)

Branch `feature/old-allergies-web`. Works with today's backend as before; what is new shows once hid-system#480 is live. Until a patient who moved from the old Health ID first saves their health details here, the EHR answers the allergies that old Health ID kept.

- **Where they come from.** The Allergies card, triage, a new consultation, a new prescription, the emergency summary and the allergy warning say "From the patient’s old Health ID" with that record's date, and never that the patient reported or entered them. The EHR's own warning line still begins "Patient-reported allergy", so the page changes that line's first and last sentences (`warningLineWords`). On a saved prescription the date is read only when such a warning shows (`OrderAllergyWarning.tsx`).
- **Whole.** The patient's text, and a warning or stored term that quotes it, is never cut. It keeps its own lines and wraps.
- **None entered** always comes with "Confirm allergies with the patient", also beside allergies that clinicians recorded. An old "none" reads so too.
- **When the read is refused or fails** the Allergies card stays: "Allergies can’t be shown. Ask the patient about their allergies." A role that doesn't read allergies still has no card. An answer whose patient part is missing or isn't text counts as failed, never as "none entered".
- **A reason to go ahead** that is stored in several rows shows once, with all it covered. The rows' times differ by milliseconds, so rows with the same reason, step and member count as one up to five seconds apart. It names the old Health ID while that is what the patient's list holds. After the patient's first save the page can't know which text a reason covered, so it says "from the patient’s Health ID".
- **Test:** `clinical/old-health-id-allergies.test.tsx`, and in each page's own tests. Made-up people only.
- **While the allergies load,** the patient's page, triage, a new consultation and a new prescription say "Loading allergies. Confirm allergies with the patient." The place was empty before, which reads as none on a slow line.

## 2026-12-29: what the cashier is told after a slow or lost answer

Branch `feature/payment-last-words`. No backend change. A lost answer means "we don't know", never "not saved".

- **Change to give stays on screen.** A Check again that answers late, while the payment drawer or a question is open, only puts the newer bill in place. The page moves on when that is closed.
- **Who took a payment** found after a lost answer is read from its receipt: `payment.receivedBy` against `issuedBy`, both the staff register's name (`commercial.member_name`), and no longer the name signed in with. Not readable or a name missing: the words cover both cases. When a colleague's payment left nothing due: "Give the cash back. Don't take it again".
- **Payments page:** after a lost answer to a refund, a cancelled line or cover, an added item and the like, the bill is read again. If it is there, the sheet closes and the page says it was saved, or who cancelled the payment first. Pressing again is the same request.
- **Hand over**, from Sell and from Sales, reads the sale again after a lost answer.
- **A sale's receipt** is asked for the payment whose money was kept, not a refunded one.
- **End of day:** a close whose answer was lost is kept as it was sent. Once the day is read as closed (Close day, or coming back to the tab), the same request goes again with its own key, and the page shows how it was closed, over or short. "Someone else closed it" is said only when the server refuses that request (`TILL_DAY_NOT_OPEN`). No answer again: "This day is closed. We don't know yet if it was with your count", with Check again.
- **The same words** ("We don't know yet if ...", `commerce/NotSaved.tsx`) on the price list, payment setup, opening and closing the day, receiving and adjusting stock, a new sale, a lab request, a sale put on a Health ID, accepting a prescription and a Health ID decision.
- **Still not known** (branch `feature/payment-minors`). Pressed again and refused before the server looked at that request (too many tries, signed out, not switched on, a gateway's own refusal), a page keeps "We don't know yet" with the new reason under it. Only success, the server's own check of that request, or a reading of the bill settles it (`commerce/stillUnsure.ts`, one helper for all these pages). The next press is still the same request with the same key.
- **An older bill never replaces a newer one** (same branch). A slow reading of a bill is put in place only when its version is not lower than the one shown (`commerce/useBillRead.ts`): a sale refunded meanwhile stays Refunded. It holds on the sale's page, in the payment drawer, at the payment step and in Sell.
- **Check again while a payment is not known** (same branch) opens the payment drawer. It looks for the payment and says how much change to give, or who took it, before the page goes on to Hand over. The same while one said as not saved is still looked for, as it may land late. A drawer closed before it has shown the payment (the receipt still loading) keeps it: the page stays on Pay, and the next look shows it.
- **Left for later:** the short success notes (toasts) still don't show on the staff pages, as no provider is around them. Two members with the same registered name can't be told apart; a "recorded by you" flag from the backend would settle that.
- **Tests:** `commerce/LostSaves.test.tsx`, `commerce/WaitingForCheck.test.tsx` and `pharmacy/CounterLateAnswers.test.tsx`. Made-up people only.

## 2026-12-29: the Health ID card says what is known of a patient's health, and sharing says what the email holds

Branch `feature/patient-card-old-details`. Website only. Words agreed with Lane D.

- **One rule for the card, wherever it is shown** (`cardHealth` in `routes/profileSources.ts`; Home, Profile and the preview of a provider's page): what the patient saved here, or the details from their old Health ID account until they first save, also where Health ID keeps none of their own. Only Home did so before. Old details kept as a list of texts are shown too; they were left out.
- **An empty place means that it was read and there is nothing to print.** Until then the card says "Loading health details…". It says "Health details unavailable" when what the patient saved can't be read, or when they have saved nothing yet and the old details can't be read. On Home, "Try again" under the card reads what failed, both where neither could be read; so does the one in Health information.
- **An old answer that says there is nothing isn't printed**: "None", "NKDA", "N/A", "-" and the like. It would read as an answer of today. For the old allergies hid-system's list decides, on the whole text (`oldTextsThatSayNone.ts`), so "Unknown" is printed there; for an old blood group or genotype it is `saysFact` in `profileParity.ts`, and "Unknown" isn't. What the patient saved here stays as they wrote it: "None" or "No known allergies" is printed now too where that is all they wrote; beside an allergy the front says "See list".
- **An old blood group or genotype is printed as the form has it** ("O positive", "O-positive" and "Group O Rhesus positive" are "O+", "HbSS" is "SS"; with two signs, or none, it is left as written; "0+", with a zero, too), and no answer takes the place of the allergies beside it: a longer one is smaller, over two lines. The list of allergies that the card opens says when they come from the old account, and to save them.
- **Health information waits for the old details until the first save.** The form starts from them, and a save counts as all the patient has to say from then on. An old answer longer than the 1,000 characters that fit is no longer cut: its box starts empty, the whole old text is shown under it, and the patient writes it again. Where that is the allergies nothing is saved until the patient ticks that every one is written, and a box left empty is asked about first. The tick goes when a word it was given for is taken out, or other words are pasted in its place, or when it was given over an empty box and something is written there; adding to a list, or writing on in a word, keeps it. While they are being read, or can't be, there is no form and no Save: it is shown as loading, or "Couldn't load your health information" with "Try again", also when what the patient saved can't be read again either. The emergency contacts under it go on working. Once read, they stay for as long as the portal is open, also when a later read fails. A save is no longer undone on that page by a read it had asked for before (`usePatientResource.ts` `replace`).
- **Sharing says what the email holds.** The picture of an email with the patient's card is taken out, and so is "Your card is on its way": the email Health ID sends names no patient and holds no card and no health details. The page says that before sharing, with "We also email them if we can. It's best to tell them yourself too.", and after it that they sign in to see the record; that an email is on its way only when Health ID says so (`emailsClinician`), and otherwise to let them know, also when Health ID doesn't say; both times "If you have an allergy, tell them yourself too." The email with the card is still to be built (`BACKEND-NEEDS.md` §2, `docs/email/share-card.html`).
- **Tests:** new `CardHealthDetails.test.tsx` (each case on each page, the form, the contacts under it), `ImportedHealthProfile.test.tsx`, `ShareRecords.test.tsx`. Fictional data only.

## 2026-12-29: Paid and the change at once, and what a new sale or a second send to Lab asks

Branch `fix/pay-and-send`, on health#455. No backend change. From a look at the whole release in a real browser.

- **Paid shows as soon as the payment is answered**, with the change to give. The receipt loads inside it: a line while it does, "Try again" if it fails, and Print once it is there. Before, the drawer could be closed while the receipt loaded, and Sell went to Hand over with no change shown. The same drawer serves the counter, the cashier, the laboratory and the pharmacy. A payment found after a lost answer still waits for its receipt, which says whose it is.
- **The change is said only once a bill from the server holds the payment as it was sent.** The answer to a new payment always does today. If it doesn't, the drawer can't be closed until the receipt is read; if that doesn't hold it either, the drawer says that the change isn't known. A payment sent again whose first try was saved and given back since is said to be cancelled or refunded, not recorded.
- **Done, Close, Escape and Print wait 0.8 seconds once Paid (or its change) shows**, so a second press on Take payment, which lands on Done or Print, doesn't close it unread or start printing. For half a second after the drawer closes, a press by hand on the page behind does nothing: the second tap of a double tap on Done landed on the phone's menu (`pressesBehind.ts`).
- **After two lost answers the change is for the payment the bill holds, and names the cash it is from:** "Change to give: ₦100.00 (from ₦600.00)". Of two tries that look the same on the bill, it is the one with the bill's paper receipt number, else the last one sent (`findSent` in `unanswered.ts`). Before, it was the first.
- **A payment that was not saved, on a bill settled another way meanwhile, is said so:** "Your payment was not saved. This bill is already paid. If you took money for it too, give it back." Before, the drawer said only "Nothing to pay". The same where the bill was cancelled or waits for a transfer's check, and where the payment was saved and given back since.
- **The keyboard stays in the payment drawer.** Take payment and Check the bill again are marked unavailable while they run, not disabled. Where the button pressed has gone, the focus goes to what is said, or to the drawer's title. It also leaves Take payment where the payment was given back, so a second Enter doesn't take the money again.
- **End of day takes a return to the tab as the page is then** (`useTabReturn.ts`). A return in the moment the page changed ran what the page before it said: nothing was read, or a day just closed was said to be closed by someone else. That was also why one End of day test failed now and then.
- **In Payments the keyboard goes to the page's heading** when a bill paid in full has left To pay. A waiver whose receipt fails is called a waiver, not a payment.
- **Start again in Sell**, after a payment with no good answer, reads the bill first. If the payment has landed, the payment drawer shows it with the change. If not, or if the bill can't be read, it asks: the payment may still arrive, and a new sale would take the money twice. Where the bill has changed without it, that payment can't arrive any more: it says so, with what is still due, and asks too. After Cancel the page goes on saying that the payment is not on the bill yet, and Take payment says what its check found. Where no payment was sent, or it was plainly refused, it starts again at once as before.
- **Send to Lab goes** where this hospital's laboratory holds the request as it is now (`labHoldsThisVersion` in `orders/progress.ts`): it received it after the request last changed. It stays where the request changed since, where the laboratory couldn't be asked, and where a time is missing.
- **Tests:** `commerce/WaitingForCheck.test.tsx`, `commerce/EndOfDayAgain.test.tsx`, `pharmacy/CounterLateAnswers.test.tsx`, `clinical/consult-orders.test.tsx` and `clinical/order-progress.test.ts`. Fictional data only.

## 2026-12-29: a laboratory withdraws its own result

Branch `feature/lab-result-withdraw-web`. Goes with hid-system's `POST /lab/results/:resultId/withdraw` (`docs/INTERFACE_CONTRACT.md`,
"Withdrawing a result").

- On a request, beside **Correct**: **Withdraw result**, for `lab.result.entered-in-error`. The window asks why (five reasons,
  none chosen) and says that it can't be undone. A press that didn't do it is said beside the buttons
  (`departments/laboratory/WithdrawResult.tsx`). One without an answer keeps its key, so pressing again can't do it twice.
- Then the page says **Withdrawn**, when, why, and what to do now. It offers no Correct, Check, Release or Print for that result.
- A withdrawn result shows no value on any screen or paper (`staff/labWithdrawal.ts`). Only the laboratory's own staff can still read it,
  in the result's history, marked Withdrawn, so that they can tell a doctor what the number was. Anyone else who reads the
  laboratory's work (an administrator) sees only that it was withdrawn, and when.
- A doctor's print of the request's other results says in its place "Not printed: the lab withdrew this result."
- After another person's result or a sample mix-up, the page lists the tests asked for with it (`requestGroupId`, hid-system ORD-6)
  and those this patient had sent to the lab the same day: "These may be wrong too. Check each one."
- The patient page's chart summary says it too, once that card is switched on; it stays off here (29 December, "why it stays off for now").
- Checking a result that you entered yourself says why it is refused, and what to do if you work alone.
- The doctor's request says that the laboratory withdrew its result, with **New lab request** and **Cancel request**.
- The work list says Withdrawn, and Results leaves it out. Searching for a whole sample number that isn't on the list offers
  **Find by sample number**. An older backend ignores that number and answers its whole list, so only a request with that very
  number is opened.
- A backend without the route: the press says "This can’t be done yet. The result was not withdrawn."
- **Release order.** The backend first: lab-api and ehr-api with this route are out, every lab-api copy is replaced (one deployment, rollout
  completed, no earlier task running or draining), and `config/production-release-dependencies.json` names that release for both. Then these pages.
- **If lab-api goes back,** these pages stay: they read an earlier backend’s answers too, and a press then says that it can’t be done yet.

### 2026-12-30: what the window and the pages say

- The window names the sample number (with the tube where there are several) and the released value. While a correction waits, that is the
  released one, and both go. A withdrawal can’t be undone: the test has to be requested again.
- Where the patient’s name isn’t shown there is no withdrawal, only "Phone the clinician now." (the clinical lead, where no doctor asked for
  the test).
- Neither the window nor the page after it says that the result disappears at once. Before the press the window says "Once you withdraw it,
  nobody who opens it will see it any more. A page that is already open may still show it, so phone." Only the page after it says "It is no
  longer shown to anyone who opens it."
- "Only the number is wrong … Correct it instead" stands above "Why?". On a phone (390 by 844) all five reasons are in view, or at least begin
  there, also for a critical value and while a correction waits: the two buttons share a row and the reference range is left out.
- The window and the page after it say to phone the clinician who asked for the test. What they say of a critical value stands under "The
  clinical lead’s words" below.
- A sample used again for a new request can carry the time it was really taken: **When it was taken**, beside **Mark collected**
  (Nigeria’s time; empty sends the time of the press, as before).
- For every reason the clinician reads since when the result could be seen, to look again at anything decided because of it, and that the
  laboratory can say what it was. Only another person’s result says that it was not this patient’s.
- The request’s page says it above everything else: whose or why, whether it was critical, to look again, then to ask for the test again, and
  that the rest is below. These words are on the first screen of a phone.
- A withdrawn result that was never released is said to be just that: "The result the lab withdrew was never released here. If the lab phoned
  it to you, do not use it.", with "The results below stand." where there are any. "No result released yet." isn’t said then. The page only says it once
  the released results were read after the withdrawal.
  A critical one says that it was withdrawn, with nothing to close it. hid-system sends both (`withdrawal.releasedAt` and
  `withdrawal.wasCritical`). A backend from before that sends neither: then the time is left out, and the released versions say whether it
  was critical.
- Critical is one rule in the laboratory’s window and on the clinician’s page: any released version flagged so. Where the value shown isn’t
  the critical one, the window says "An earlier version of this result was critical."
- The request’s page opens the released results by itself where the laboratory withdrew its result, whatever the request’s status, and keeps
  them open after "Cancel request". Results that were open before are read again, and the old value goes at once, also when that read fails.
- The critical line stays where the answer to a withdrawal didn’t come and the results can’t be read, also after the window is closed.
- **When it was taken** is asked for a walk-in too. A time in the future, or more than a year ago ("Check the year."), is not taken.
  The label prints when the sample was collected; the time of printing only stands there before that. The warning that Health ID didn’t send
  the person’s name stays with a time entered too.
- Where no doctor asked for the test, the window and the page say to phone the patient, and leave the lines about the doctor out. A refused
  withdrawal then says to phone the patient first where the result was released, and then the clinical lead; else the clinical lead only.
- For another person’s result a new sample is asked for, unless only the typing was mixed up.
- In both record chats, opening a source that is gone takes the answers that named it off the page, and reads the saved conversation again:
  a later answer can hold the same value and name no source. Only what the service still returns is shown. Where that can’t be read, the later
  answers are not shown either ("This answer could not be checked again …"). An open chat in which no source is opened keeps its answers until
  it is loaded again.
- Not here: marking a withdrawal as seen, and the notices themselves (they need hid-system’s database change).
- Where one result of a request was withdrawn and another is released, or still to come, hid-system sends `withdrawn: true` beside the
  progress. The request’s page then opens the released results by itself and, once they are read, says "The lab withdrew a result on this
  request. Ask for that test again if it is still needed." The progress says "A result was withdrawn." too, there and wherever a request is listed with it.
  A backend from before that leaves the mark out, and only the released results say it, once they are opened.
- Where "Refresh released results" shows a withdrawal, the request is read again, and until then its progress, such as "Results ready", isn’t shown.
- "An earlier version was withdrawn … withdraw it" stays on the Laboratory pages for the rollout only: hid-system now reads such a result as
  withdrawn altogether, but a lab-api from before that, while it is being replaced or after going back to it, still answers one. Remove it
  once no such copy can come back.

### 2026-12-30: the clinical lead’s words

The clinical lead for the laboratory read it and said yes with these words (`staff/labWithdrawal.ts`).

- **A critical value from a bad sample may still be true**, such as a high potassium from a haemolysed one. So the line at the top of the
  request’s page goes by the reason. Sample not certain or not good enough, test or machine wrong, or no reason known: "It may still be true.
  See the patient, and repeat the test now." Wrong test, or entered twice: "Look at the results that stand, and phone the lab if you are
  unsure." Another person’s: as before. Where every withdrawn result shown says to repeat the test now, the page leaves out "Ask for the test
  again if it is still needed."
- **The emergency summary says the same lines first**, above the released results it shows.
- **In the laboratory’s window** a critical value says only whom to phone now, and nothing yet of whose sample it was. **"What to do now"**
  then goes by the reason: find out whose sample it was; ask for a new request now and take a new sample at once, whether or not the test is
  still needed; or check now that the right result is there. The classic Laboratory page says it too.
- For every reason the clinician also reads "If the patient was told this result, tell them it was withdrawn."
- **Never released doesn’t mean that nobody knows it:** laboratories phone urgent values first. The window and the page after it say "It was
  not released. If you phoned it to anyone, phone them again."
- A value opened with "Show the withdrawn value" (an order sent to another facility) has "Withdrawn. Do not use it." beside it.
- **When it was taken**, seven days ago or more: "That is 12 days ago. Is the date right?" It stops nobody. A year stays the limit.
- A correction that was waiting is still called that on the page after the withdrawal.

### 2026-12-30: the way to repeat the test, and no "if it is still needed" before that is known

- **New lab request** is also there where only one result of the request was withdrawn, and on a closed request. **Send to Lab** isn’t, once
  the laboratory has withdrawn a result of it: the laboratory keeps one work item per request, so a send would be accepted and repeat nothing.
  Nor is anyone told to ask a colleague for it.
- **A list doesn’t know whether the withdrawn result was critical**: the progress doesn’t say. So the visit’s orders, "Ordered by me", the
  chart summary and the histories say "The lab withdrew this result. Open the request to see what to do."
- **The request’s page** says "Ask for the test again if it is still needed." only once it has read the released results. Where that fails it
  says "We couldn’t read why. It may have been critical: phone the lab.", and doesn’t point to the error below. Where it can’t show them (no
  access to results, or a request that is with another facility since) it says "This page can’t show why. It may have been critical: phone the lab."
- The clinical lead said yes to these words, with one line more for a walk-in no doctor asked for: the laboratory phones the patient, who
  goes to a hospital now if they feel unwell. Fuller, later: hid-system could send whether it was critical beside the progress.
- Also: the laboratory is told that an earlier version was critical when nobody released it either, a refused save no longer names
  a doctor there may not be, and the emergency summary says "No released results" with what to do if the lab phoned one.

## 2026-12-29: a release can leave the portal pages exactly as they are live (`page_build`)

Branch `fix/held-page-number`. Release tools only: no page and no backend changes. First used for the public website's first-visit chooser (#463).

- **Why.** Every portal page carries the first 12 characters of a commit as its number, so each release changed every portal page, also one that only changes the public website.
- **`page_build` in `config/production.json`** (optional, the whole 40-character commit): the seven portal sites are built with that commit's number. The public website, the manifest, the candidate and the deployment keep the release's own commit.
- **The build refuses it** as soon as anything that goes into a portal page differs from that commit: any file outside the public website, the documents, the tools and the edge (and the two logos the portal takes from the website's folder), the rest of `config/production.json`, or the settings the build gives a portal app. That one commit is fetched by its full name; if it can't be fetched, the build refuses.
- **The proof.** The build job of `production-frontends.yml`, on pull requests and on main, compares every file of the seven portal archives with those of the release that put that commit live. GitHub keeps those for 14 days (for `decbc734` until 11 January 2027). After that a release with `page_build` is refused.
- **To take it out**, delete the line. Any change to the portal, the shared packages or the dependencies has to do that in the same pull request. A release without it is as before and needs no network for this.
- **Pins:** the nine backend pins are at what is live since 29 December (hid-system#461, #473 and #482).
- **Tests:** `scripts/test_production_deployment_held_pages.py` (`production_deployment_held_pages.py`).

## 2026-12-29: the next website release takes `page_build` out again

This release changes portal pages, so the line that held them at `decbc734` for health#465 is gone from `config/production.json`. All sites carry the release's own number again. The guard and the comparison stay for later use.

## 2026-12-30: Outreach health checks fit one screen, and the next person is one tap away

Branch `feature/outreach-next-person-live`. No backend change, and nothing changes in what is sent or in what a phone keeps.

- **Closed rows.** Each group of health checks, and each sensitive test, is one row that opens on a tap. A closed row shows what is recorded with its unit, or "Not done", and every warning in full, "Refer today" first. A row opens by itself when a value in it is refused, half there or was changed by someone else. A sensitive test's row never shows its result.
- **"Save and next person"** saves what is typed, or keeps it on the phone, and only then opens a new registration. With any warning, of either level (blood pressure 200/125 too), or a sensitive result to act on (reactive, positive, invalid, SS, SC, CC), it saves at once and stays, with those words in full and a "Next person" button. Without one it moves on by itself.
- **Never lost, mixed up or falsely said.** While results are being saved, what is on the page is read only. A person left during a slow save is left for good: the save never opens a page over the next one. What Health ID did not accept is never said to be saved. Enter in a box never saves what came from the last person: only a button beside it does. What is kept on the phone and can't be read there just now is said to be on the phone, never to be saved at Health ID.
- **What comes along.** The campaign, area and language of the last registration, and the medicines and complaint of the last person saved. They are named above Save ("Also saved for this person"), with Change and Remove. A dose goes from adult to adult only. They go only into the empty, never saved health checks of the person registered just now, once, and end after an hour, with the day, at sign-out, and with another account, group or campaign. They are held in the page's memory only. Nothing else is carried.
- **The under-18 messages** on New registration name the answer that is needed, without the word "Choose". The rule is the same.
- **`page_build` is out of `config/production.json`**, as portal pages change.
- **Tests:** `CheckRows.test.tsx`, `NextPerson.test.tsx`, `nextPersonCarried.test.ts`. Made-up people only.

## 2026-12-30: Outreach: what came from the last person stays, is saved and is named, also with no signal

On `feature/outreach-next-person-live`, from the clinical lead's review of `38e56ebc`. Nothing changes in what is sent or in what a phone keeps.

- **Medicines from the last person no longer disappear with no signal.** The page of a registration waiting on the phone read again every minute and each time the phone was unlocked. With something typed, that took the medicines off without a word, and they were not saved. It reads again only when the registration changes. Any other second read leaves the form as the volunteer left it. If someone else has recorded checks meanwhile, what came along is left out and the page says so.
- **Typed after a save, then the phone sends that save:** the new typing is still unsaved and is no longer taken for saved.
- **Another name in place of a carried medicine** empties the dose that came with it. The medicines are named after the save also where all of them were changed.
- **Only what was recorded today goes on** to the next person, never what an old record held already.
- **"Medicines saved" is said only after a save that worked**, and never beside "No health checks or medicines were saved".
- **After the hour**, taking off what came along is said beside Save, until the next save.
- **Earlier checks that can't be shown:** an empty row says "Can't be shown right now", not "Not done".
- **A pregnancy test chosen now** brings an earlier reactive syphilis result into what is said before the next person.
- **Tests:** in `NextPerson.test.tsx`, `CheckRows.test.tsx` and `OfflineOutreach.test.tsx`, each seen to fail first. Made-up people only.

The rest of both reviews (the clinical lead's second part, and the reader's), on `feature/outreach-np-round2`:

- **Health checks and test results are saved each by themselves.** Half a blood pressure, or health checks that were refused, no longer hold back a test result: "Save", "Save and next person" and "Next person" save both, then stay. Beside Save it says what became of each. With both unsaved, Back asks "You have health checks and test results that aren't saved. Leave anyway?"
- **"Results saved." goes as soon as anything is typed**, and before every save. It has the green sign. "Unsaved changes" counts test results too.
- **Typing kept in the tab is never said to be saved.** While the health checks are still loading, "Next person" stays and says to wait. Where they couldn't be loaded it asks, and the next page says that not everything is in Health ID. Back asks in both cases.
- **One tap too many on "Save registration"** saves nothing: a person's page takes no tap in its first second, and a tap in that second starts it again.
- **A registration form left open past the hour, or into the next day,** loses the campaign, area and language that came along and are untouched, and says so. Once it was sent for this person they stay, so the same registration is sent again.
- **Test results' rows:** one kept on the phone that can't be sent says "Not sent" and "Check this", not "Recorded". Someone else's result that came in with a save opens its row.
- **A page under 500 px tall** (a keyboard that shortens it): the bar at the foot is not pinned, so it doesn't cover the box being typed in.
- **Half a value:** "Finish what is marked in red, or empty it, then save again."
- **The signal back on a waiting person's page** has its own test: 200/125 stays in its row, and "Next person" stays with the warning.
- **Tests:** in `CheckRows.test.tsx`, `NextPerson.test.tsx` and `HealthChecksPhone.test.tsx`. Made-up people only.

The last corrections before release, on `feature/outreach-next-person-live`:

- **Typed, then the page reloads:** what comes back and is saved counts as recorded now, so its warnings hold "Next person" as any other.
- **Half a value with no signal** stays unsaved after the rest is kept on the phone: "Next person" stays, and Back asks. The same once the phone has sent the rest by itself.
- **A result typed for a test switched off meanwhile:** said once, then the next tap asks "You have results that aren't saved. Leave anyway?" and goes.
- **Beside Save,** "to be sent" goes once the phone has sent the results, and changes to "Read what is said about the test results under Sensitive tests." once Health ID refused them. The section's own "Save results" clears that line.
- **"Next person" is the one way from a person's page to a new registration.** "Register another person" is off that page: it did the same without stopping for a warning. Back to list is as it was.
- **What is for the person today comes first,** above "Saved on this device" and "Health checks saved.". What could not be saved still comes before it.
- **Counselling ticked for a test with no result chosen** is said ("Not saved yet") when the rest is saved, and leaving asks.
- **What was sent stays sent.** Opened again after the phone sent the rest by itself, the page brings back only what was not in it, on top of what Health ID holds now.
- **Kept on the phone and then taken off the form** counts as unsaved. If it was never sent, Save takes it off the phone and says so; if it was sent once with no answer, the page says how to mark it.
- **The hour ends with the registration form open:** the first Save after it stays once and shows what was taken off, the language of the notice with it.
- **A registration sent while its page is open:** "Next person" looks for what is kept under the registration made since, and never says "saved" of what Health ID refused.
- **Not accepted by Health ID** is said on the new form too, with "Open the list". A result for a switched-off test is no longer said to be saved on the page.
- **A carried medicine** keeps its dose when a space is added, or gets it back when the same name is typed again, never when the dose was typed or emptied by hand. With a space added it is still named above Save, and "Remove" there takes it off.
- **Taken off one person,** a medicine isn't offered to the next one either.
- **The warning that something was taken off** isn't passed by the second of two quick taps on Save.
- **"Today" is Nigeria's day,** not the phone's own time zone, for what goes on to the next person.
- **Tests:** `NextPersonUnsaved.test.tsx`, `ResultsBesideSave.test.tsx`, `HealthChecks.test.tsx`, `nextPersonCarried.test.ts`. Made-up people only.

## 2026-12-29: an organiser can remove a helper from an outreach group

Branch `feature/outreach-remove-volunteer`. Needs the backend's `POST identity/outreach-team/:membershipId/remove`; without it the page says that removing people can't be done right now.

- **Your team** (`TeamMembers.tsx`): each active helper has Remove, never an organiser or oneself. It asks first (Remove, Keep), sends one request, says who was removed and how many campaigns the organiser now runs in their place, and reads the list again. Someone removed is shown as Removed under the others, and only when Health ID said so. Without an answer the page says that it couldn't check, and that pressing again is safe. Keep then reads the list again.
- **Work still on the helper's phone** can't be sent once they are removed. The server answers `401 OUTREACH_MEMBERSHIP_ENDED`: the work stays waiting on the phone, goes by itself after they accept a new invitation, and is deleted 14 days after it was saved. The helper reads that in the clinical lead's words (`ACCESS_ENDED`), and the question to the organiser says the same and asks to have it sent first. A login that is not in the team for another reason (403, `refusedNotInTeam`) is refused, and that work doesn't go by itself.
- **The helper** who is in no other facility comes to Start an outreach group, which now says that they aren't in a group and whom to ask.
- **Campaigns:** the page no longer tells the organiser to add helpers by hand (hid-system 0178 does it). Add everyone who has joined stays for anyone still missing.

## 2026-12-29: a new password needs 8 characters, not 12

Branch `feature/password-eight`. Owner's decision of 29 December 2026: the shortest password is 8 characters in every Health ID product. The longest stays 256, and there is no other new rule.

- **Changed** on every page that sets a password, in its hint, its check, its button and its error: patient sign-up (with and without a NIN), the reset for patients, staff and administrators, facility sign-up, staff invitations, clinician sign-up, outreach organiser sign-up and outreach invitations. The blog's sign-up guide too. Signing in is as before.
- **Release order: the server first** (hid-system, same branch name). With this website on a server that still asks for 12, a password of 8 to 11 characters is refused after the page said it was fine. The other way round nothing breaks: until this release the pages go on asking for 12, which the server takes.
- **Counted as the server counts:** an emoji is one character (`passwordLength` and `newPasswordProblem` in `authSteps.ts`), so no page sends a password the server then refuses. The patient reset and the outreach invitation now also say so when a password is over 256.
- **Tests:** 7 characters are refused and 8 accepted on these pages. Four emoji and 257 characters are refused on the patient reset and the outreach invitation. Fictional data only.

## 2026-12-30: a new password that is very common is refused

Branch `feature/passwords-common-list`, on top of the 8-character rule. Owner's decision of 30 December 2026: very common passwords are refused, and there is no rule about capitals, numbers or symbols.

- **Identity decides** (hid-system, same branch name): it answers `400 PASSWORD_TOO_COMMON` before a code, a link or an invitation is used up, so the person can send another password at once. The list stays on the server; no page holds one.
- **Every page that sets a password** then says "This password is too easy to guess. Choose another one." beside the field: patient sign-up (with and without a NIN), the reset for patients, staff and administrators, facility sign-up (both looks), staff invitations (both looks), clinician sign-up, outreach organiser sign-up and outreach invitations. The words and the check are `PASSWORD_TOO_COMMON` and `newPasswordRefusal` in `authSteps.ts`.
- **Signing in is as before.** A password someone already has is never checked.
- **Release order: the server first is fine.** A page from before this release shows its own general words for a refused password, and the person can try another. This website on an older server changes nothing.
- **Tests:** on each of these pages the refusal is shown at the field, and on all but the sign-up with a NIN the test then sends a plain phrase without capital, number or symbol. Fictional data only.

## 2026-12-30: Outreach, second part: removing helpers, passwords and joining with a login, together

Branch `feature/outreach-part-two`: `feature/outreach-remove-volunteer`, the password changes of `feature/password-eight` and `feature/passwords-common-list` (their entries are above), and what follows. **It goes live about 20 minutes before the server release that holds the rest** (see the end). No service worker, offline store or saved format changes.

- **Joining with a login** (`OutreachInvitation.tsx`; hid-system `POST identity/outreach-invitations/accept/with-login`). "Already have a Health ID login?" is now a form of its own: email, password, security check. The link goes with them in one request, and the person is signed in and starts at the group, also when their login has a hospital too. The rules for a new password are not applied to a password someone already has.
- **What it says.** A wrong email or password is said as at sign-in, and no more. Someone who is in the group already gets the sign-in link beside the words, also when a second try after a lost answer finds that out. A session that had ended on this device (a helper who was removed) is cleared, and one more press joins. If the same answer comes twice in a row, it says to use another browser, and names clearing this site's data only when no outreach work is kept on the device. Signed in as somebody else: a Sign out button on the page, which keeps the invitation and what was typed; work waiting on the phone stays. Too many people joining from one network (429): wait an hour or use mobile data.
- **Sign out on the page** always reaches Health ID, also while another tab of the browser is refreshing its session (the two staff invitation pages too: `signOutStaffSession`). Before it deletes a registration or health checks typed in this tab and not saved, it asks, in the words of the workspace's own sign-out.
- **Joining, or starting a group, tells the browser's other tabs** that the session has changed, so each asks whose it is.
- **While the one-step join isn't there yet**, someone whose login doesn't open Outreach is told to open the link again later today.
- **A sign-out made with no signal** no longer ends the session someone has just joined with, whichever way they joined.
- **Repaired:** "Join with my login" never sent anything. Its request waited for a workspace, and this page has none. The browser's own session now accepts when Health ID says that it is signed in, or when it doesn't have the new route yet.
- **The organiser** reads beside the invitation form that helpers will see everyone registered in the group's open campaigns, including test results.
- **`page_build` is out of `config/production.json`**, as portal pages change.
- **Order: next-person pages, then this, then the server about 20 minutes later.** Until the server has its part: a new password of 8 to 11 characters answered `400 VALIDATION_FAILED` says that it couldn't be taken right now, and to try 12 characters or more, or later (`newPasswordRefusal`); what was typed stays, and no code, link or invitation is used up. Removing says that it can't be done right now and that nobody was removed. Joining with a login says to sign in first. The team page says that helpers can register people in all open campaigns, which is so once the server puts them there. This replaces the release order in the two password entries above.
- **Tests:** `OutreachOrganiserSignUp.test.tsx`, `outreachSignupApi.test.ts`, `OutreachRemoveHelper.test.tsx`, `AccountOnlyOutreach.test.tsx`, `passwordLength.test.ts`, `boundaries.test.ts`, and the test of each page that sets a password. Made-up people only.

## 2026-12-30: once an outreach campaign has ended, volunteers can't change saved results

Branch `feature/outreach-closed-page`, the pages for the owner's rule in contract 48.9. They go live before the backend that applies it. One more read is made, of the list of campaigns, and only where checks typed with no signal differ from saved ones. What a phone keeps gains three optional fields (`campaignId`, `corrects`, `notTaken`); an older page still reads and sends it, without telling of `notTaken`. The words are the clinical lead's, but for one new line under "Outcome or advice" that waits for their yes.

- **An ended campaign** (closed; or past its end, where a time Health ID wrote says so, never the phone's own clock): someone without `outreach.campaign.write` reads saved results without changing them, with "This campaign has ended. Saved results can’t be changed here…". Empty fields, a test that was "Not done", counselling and referral stay open. Whoever has that right sees no change. The pages follow the rule; the backend decides.
- **409 `OUTREACH_CAMPAIGN_ENDED`** on health checks and on sensitive results: the saved result comes back on screen, and what was typed is listed under "What you typed, not saved", on the page and on the phone, with what to do. It is never said to be saved and is not sent again. What may still be saved with it is sent without the refused value or test, under a new Idempotency-Key, from the page and from the phone's own sending alike.
- **401 `OUTREACH_MEMBERSHIP_ENDED`**: "Your access to this group has ended…" in place of "Sign in again to send them", also on the page the person lands on. What they saved stays on the phone, waiting, until it can be sent or its 14 days are over. Only the group's id is remembered, for the tab, until sign-out.
- **Before a campaign is closed**, its admin and Health ID support read what to do first and what closing stops.
- **A campaign's staff list** says "no longer in the group" beside someone whose access has ended, for the group's organiser once their own team list has been read.
- **What was refused stays beside the form, never in it.** The phone keeps only that, on what Health ID holds once the rest was saved, so an old referral, clinician or medicine never goes back over a later correction. What is typed last is what is sent.
- **Something typed later on the same phone** is kept and sent by itself. What was refused before stays beside it (`notTaken`), is told on the page and in the phone's own list, and is never part of what is sent.
- **Two pages of one phone open on the same person**: what each had refused is kept together. A later save on either, with signal or with none, leaves both on the phone, and that page then tells both.
- **"Outcome or advice"** can still be added to, by the backend's rule: the saved text in full, a full stop, comma or semicolon directly after it if there is one, a space and more; and a blood group in its place, over none or over "Not known", with an old genotype kept before it and none typed by hand. Both can go in one save. The saved text is shown fixed, above a box for what is added. The rule is one function, `outcomeMayBecome` (screening.ts), with its table in `screening.test.ts`.
- **The blood group from one person and the advice from another** are joined when a phone sends late, as on the open page, in a running campaign too. Never where both have a different blood group or a different advice, where a blood group is written by hand in the advice, or where both are too long together: those are checked by a person.
- **Checks typed with no signal that differ from a saved value:** once the campaign has ended, the first values and the referral go, and only the field that differs stays on the phone, to be told. Whether it has ended is read from Health ID's list of campaigns. In a running campaign, for someone who may correct saved results, or where that can't be told, all of them wait to be checked, as before.
- **Follow-up that someone else recorded otherwise** stays theirs. The one typed here is told, and is not sent unless it is typed again.
- **A medicine corrected here that someone else changed too** (500 mg read, 1 g typed, 2 g saved meanwhile): once the campaign has ended, theirs stays and the one typed here is told. It is never sent as one more medicine. In a running campaign both are saved, as before, and can be put right.
- **Checks kept by an older page** (the whole visit, not saying what was saved): opened once the campaign has ended, what nobody has saved yet is sent, nothing saved is changed, and what isn't taken stays on the phone, listed. Until they are sent, the form shows what is saved, with only the first values of the older visit on it. Not opened, they wait as before.
- **The same sensitive result, with another tester's name or agreement:** the counselling and the referral are saved with the name and agreement on record, and only the name or agreement not taken stays on the phone, with why.
- **Someone who works in two groups:** access ended in one no longer holds back what they saved for the other.
- **Tests:** `CampaignEnded.test.tsx`, `campaignEndedRule.test.ts` (the page's rule against the backend's, over made-up records), `screening.test.ts`, `staff/OutreachAccessEnded.test.tsx`, and the closing words in `OutreachCampaignAdmins.test.tsx` and `NovuOutreachOrganisers.test.tsx`. Made-up people only.

## 2026-12-30: Outreach: the next-person pages, the second part and the ended campaign, in one release

Branch `feature/outreach-second-part`: the next-person pages, then `feature/outreach-part-two` and `feature/outreach-closed-page` merged in (their entries are above), and what only the three together need. **It goes live before the server release that holds the rest**, as those entries say. No service worker, build file or saved format changes beyond the optional fields named above.

- **"Next person" from someone whose campaign has ended** still saves what is typed, and stays with every warning and with whatever wasn't taken, before it goes. The new registration then says at the top that their campaign has ended, and what to do: check the campaign for this person, or, with none running, ask the organiser to open one. The way back to the person and the list stay. A campaign Health ID has said has ended is no longer offered, also where the list was read before that.
- **Beside Save**, the page now says in the clinical lead's words that the campaign or the access to the group has ended, for health checks and for sensitive results, once for both. "Save and next person" stays there for that to be read. Before, results were only said to wait to be sent.
- **What wasn't taken and is on this page only** (the hospital EHR's site) is asked about before "Next person" goes on, and the next page never says that all of it is saved.
- **What to do for the person stays with what wasn't taken.** A reading or a result that Health ID refuses because the campaign has ended leaves the form, and its warning ("Refer today", "Make sure a clinician sees this person…", "Needs a confirmation test and referral.") now stands under "What you typed, not saved". It is said again before the next person, also when kept checks are opened another day, and under the readings opened from the phone's own list.
- **Medicines and complaint of the last person** are never put in once the campaign has ended.
- **No campaign to register in, at an outreach group:** "Your group has no running campaign yet. Ask your organiser to open one, then press Refresh on the list." Helpers are put in every campaign of their group by the server, so nobody is told to ask to be added. In the minutes before that server release, a helper who is not in a running campaign reads this too.
- **"Your access to this group has ended…"** is said once on Start an outreach group, also for something kept on the phone a moment after.
- **Tests:** `NextPersonCampaignEnded.test.tsx`, `AccountOnlyOutreach.test.tsx`, `OutreachGroup.test.tsx`. Made-up people only.

## 2026-12-30: Outreach, "Refer today" beside a plain Save

- After a plain Save (Enter in a box too), the words "Save and next person" stays for are shown beside Save, with the
  focus on them: on a small phone the warning in its row can be out of sight. Shown so, the next tap on "Next person"
  goes on; typing takes them away until the next save. A refused save shows them too: the
  reason has the focus and the page keeps it clear of the bar, and "Next person" still stays for the words once. A field
  that has to be put right comes first, with nothing over it.
- A reactive HIV test under 2 years and a reactive syphilis test in pregnancy ask for today: red, and right after
  "Refer today".
- A linked registration no longer says "No further step is needed here" above its health checks.
- The box takes the focus without moving the page, so the next tap lands in the box it was meant for (Lane D). A field to
  put right comes before the box, a list to choose from too: with test results to save, the page is read only until all is
  saved, and what is in red takes the focus after that. A result chosen meanwhile isn't named: it isn't saved yet.
- **What a volunteer does while a save runs comes first.** Once they type, choose or tap elsewhere, the end of a save, or a
  late answer in "Create Health ID", doesn't move the cursor or the page. A key pressed in a locked box gives a note under
  that box: "What you typed here while it was saving wasn't taken. Type it again." It goes when that box is changed.
- **When the sign-in ends at a save,** the readings and results that weren't saved stay on the phone and are back after
  signing in. After signing out on purpose they are gone, as the page says, and so they are once "Leave anyway?" is
  answered yes: a save still on its way that comes to nothing isn't kept and sent after all.
- **Kept on this page only** (a browser that can't keep them): once this page has sent them, they no longer come back as not
  saved, over what someone else recorded since. After a reload what was typed still comes back.
- **The button says "Saving…"** until the test results are saved too: every box is locked until then.
- **"Next person" stops once more** when something is in red under "Create Health ID". The next press goes on.
- **Tests:** `CheckRows.test.tsx`, `CreateHealthId.test.tsx`, `HealthChecks.test.tsx`, `NextPersonUnsaved.test.tsx`,
  `ResultsBesideSave.test.tsx`. Made-up people only.
- Small ways out of place on a person's page, put right with no new words: a switched-off test's typed result beside a
  result that can't be saved no longer keeps "Next person" from working; a reading put back after a lost answer is saved as
  put back; a slow old read never goes over a later save; typed results stay when they can't be read again; medicines taken
  off after their hour hold "Next person" once; the bar shows "Saving…" while results go.
- "Go back" opens the person's registration once it was sent, and the list where it was not accepted; "Open the list"
  gives the focus to what waits; what another tab kept is never passed as "saved"; a part left out is named once the
  rest is sent.

## 2026-12-30: Outreach, nothing typed is lost when the session or access ends

- Health checks and a sensitive result saved in one press are both kept on the phone when the answer says that the session, or
  the person's access to the group, has ended and the page closes by itself. Not after a sign-out, nor for someone who left the page.
- Health checks put on top of someone else's save by the phone are kept with those values on the form too, so opening them again
  after a lost answer never takes the other person's values off.
- Once a campaign has ended, a saved medicine stays read only after a save that left something out, and when opened again from the phone.
- 320x568: the bar at the foot no longer goes in and out of the page by itself. A field put right no longer keeps the words for a
  reactive result from being said beside Save, someone else's warning is said there at once, and why a result was refused is said again.
- Joined with "Refer today" beside a plain Save (above): a sensitive result typed beside the health checks is kept on the phone too
  when the person's access to the group ends at that save, or while someone else's save is read. The page says so once beside Save, and never to
  sign in again. A browser that can't keep them says to write them on paper.
- A linked registration says "Check their health checks below." only where health checks are served. Elsewhere it says only that it is linked.
- A box that is read only for good, as the campaign has ended, no longer asks to type something in it again.
- What a volunteer leaves ("Leave anyway?", "Sign out and delete") stops there too: once a campaign has ended, nothing more is sent
  without the refused part, and nothing of it stays on the phone. Also where the page went by itself while the question was open.

## 2026-12-30: Outreach, what is given up isn't saved after all

- **"Leave anyway?" answered yes** while a save is on its way: nothing more of it is sent or kept, also after someone else
  saved first, and also for a test result. Someone else's readings stay as they are. What the phone had before that save
  is still there. Only the page that was left: another person's save goes on.
- **It is taken off the phone as "yes" is answered,** not once the request ends: the same person opened again never shows it
  as kept or sent, a reload doesn't send it, and a result chosen since is never taken off with it.
- **If that save had arrived all the same,** its readings no longer come back as "weren't saved" over newer ones.
- **If its answer comes late,** health checks saved on the phone for that person since then stay there and are sent.
- **Checks kept on the phone go by their own key** once the same page saves, whatever the phone's clock said when they were
  kept. A delete at sign-out that the browser stopped is tried once more.
- **"Sign out and delete"** also deletes what a save put on the phone while the question was open, or puts there after it was
  answered. What was saved before the question, and isn't named in it, stays.
- **Small:** no "Unsaved changes" beside "Saving…". "Check their Health ID before you go on." goes once it is put right. An
  email refused only after "No email" was chosen leaves nothing in red.
- **Tests:** `CreateHealthId.test.tsx`, `ResultsBesideSave.test.tsx`, `OutreachNoSignal.test.tsx`, `offlineQueue.test.ts`,
  `sensitiveQueue.test.ts`. Made-up people only.

## 2026-12-30: Outreach, readings kept on the phone stay whole after a reload

- **After a reload with no answer from Outreach yet** (no signal, or Health ID unavailable), the page forgot which of the checks
  added in 0170 are offered: breathing rate, oxygen level, haemoglobin, PCV, urine, cholesterol, and a meter's LO or HI. Their boxes
  were not on the page, and the next save left out what was kept on the phone, or typed before the reload, in them.
- They are taken as offered now where the checks kept on the phone, or what this tab keeps of the typing, were typed with them. So
  the boxes are there, with their warnings, and a save keeps every reading. Outreach's own answer decides again as soon as it comes.
- **Tests:** `HealthChecksAdded.test.tsx`. Made-up people only.

## 2026-12-30: Outreach, a reading left unfinished keeps what was saved

- **After a save whose answer never came, but that had arrived,** the next save first looks at what Health ID holds and goes on from
  there. A reading left unfinished meanwhile (one blood pressure number emptied, a blood sugar typed out of range) was then sent as it
  was before that first save: empty. It stays as Health ID holds it now, as with any other save, and is marked on the page to finish.
- **Tests:** `HealthChecks.test.tsx`. Made-up people only.

## 2026-12-30: Outreach, the 14 days on the phone are counted more carefully

- **A send that was stopped** as the session, or the person's access to the group, ended is not an answer: what waits past its 14 days
  stays, and is tried again. Only Health ID's own answer counts.
- **The phone's clock is checked against Health ID's.** The time on every answer is remembered on the phone. While the two are more
  than a day apart nothing is deleted (but see "Someone no longer in a group"), so nor on a phone with no signal for longer than a day:
  it goes once Health ID is heard again.
  What was kept while the clock was known to be days behind has its 14 days from when it is right. Everything
  else counts by the date it was given.
- **Someone no longer in a group:** what they saved for it goes after its 14 days once two answers, at least an hour apart, came without
  the group. One alone is enough only 14 days after it, as someone removed may never sign in on that phone again: from then on, and
  once its own 14 days are over, what they saved goes the next time the site is opened there with signal. An answer that shows the group
  starts it again. The time between the answers is Health ID's, not the phone's. On a phone whose clock is more than a day wrong it
  goes 14 days after the first answer, by Health ID's time.
- **A page that has gone** as the access ended no longer takes back that it did, so what is kept for that group still goes after its 14 days.
- **A registration the phone would not delete** is counted as removed only once it has gone.
- What is kept on the phone can still be read by the version of the site before this one.
- **Tests:** `removedVolunteerDays.test.tsx`, `OutreachAccessEnded.test.tsx`, `keptOnPhone.test.tsx`, `keptClock.test.tsx`,
  `offlineQueue.test.ts`, `client.test.ts`. Made-up people only.

## 2026-12-30: Outreach, 14 days also on a phone whose date is never put right

- **A phone whose clock is more than a day from Health ID's** counts the 14 days of everything kept on it by Health ID's time, from the
  first look that finds an answer heard since it was saved. So nothing goes sooner than 14 days after it was saved; on a phone seldom
  opened, or whose clock is put right midway, it goes later.
- Still nothing is deleted by such a phone's own date, and a phone opened again after more than a day without signal deletes nothing until
  it hears from Health ID. What the person signed in saved is tried first, as always.
- **Tests:** `removedVolunteerDays.test.tsx`, `keptOnPhone.test.tsx`. Made-up people only.

## 2026-12-30: Staff sign-in, the security check can be tried again in place

- **Reported from the live site:** Cloudflare's check said "Verification failed", the page asked for a refresh, and "Sign in" stayed grey.
  Why Cloudflare refused that browser is not known from the page alone; its code, now shown, says which kind of failure it was.
- **Try again** under the message renders a new check, or loads Cloudflare's script again if it had not loaded. The email and password
  stay. Focus waits with the check, and goes to the new Try again if it fails again, as on the patient pages.
- **When Cloudflare's own retry succeeds,** the message goes and "Sign in" opens. Before, the message stayed.
- **Two messages in plain words:** the check could not load (connection), or it did not pass in this browser (VPN or ad blocker, private
  window, another browser or network). For codes 110600 and 200100 it also says to check the device's date and time, and for the codes
  about the site's own set-up it says that nothing is wrong with the device and to tell support. "Code 300030" stands under it, digits
  only. The same failure reported again is not announced again and does not move focus.
- On both sign-in pages, the blue one and the classic one; the words are in `staffSignInCheck.ts`. What is sent, the site key, the action
  and when "Sign in" can be pressed are as before.
- **Tests:** `staff/routes/SignIn.test.tsx`, `BlueAuth.test.tsx`. Made-up people only.

## 2026-12-30: Outreach, the notice read at registration says that hospitals can see the results

- One sentence of the notice is replaced (the owner's decision, 30 Dec 2026): "Hospitals can see them through your Health ID." The rest is
  as it was, and nothing is asked of the volunteer that wasn't before. New version `outreach-notice-2026-12-30`; the earlier words are
  kept for the record. No page shows a hospital these results yet.

## 2026-12-30: Outreach, Export only for the person who runs the account

- **Export** (the file with everyone's details and results) is offered only to an outreach group's organiser and to a hospital's
  administrator (owner, 30 Dec 2026). A group's volunteers never had it; at a hospital, nurses, clinicians, receptionists and community
  health workers no longer do. They register and read as before. The rule is `mayExportRegistrations` in `outreachRoles.ts`.
- **Tests:** `OutreachExportRole.test.tsx`, on the list and on a campaign's page, for each role.

## 2026-12-30: Outreach, a Health ID for people under 18 too

- **Owner, 30 December 2026:** "we need health id for under age cause we are documenting their health records", and no new step or notice
  for the volunteers or the parents: the agreement given at the registration covers it.
- **Made by itself** as the registration is saved, exactly where it is for an adult with no email; for a child registered earlier, or with
  no signal, with the usual "Create Health ID" button. The card asks nothing else: no tick, no email, no claim code. The sign-up QR code is
  no longer shown for them where their Health ID is made, so nobody gets a second one that way.
- **At a hospital,** where Outreach makes no Health IDs, a child's page stays as it was: no button, and the QR code for the parent or guardian.
- **Afterwards:** "Their Health ID has been made. Print their slip, or write the Health ID on it." The slip says it is the child's Health ID and to
  show it at any hospital that uses Health ID. A slip without one says a parent or guardian can ask for it at this outreach.
- **An age corrected across 18** keeps the Health ID, and the words follow the age. Someone whose Health ID was made under 18 is never told
  of a claim code. An adult's claim code is not shown or printed while they are under 18, and is there again if they are 18 or over after all.
- **The answer lost:** pressed again, "already created" is shown as made, as there is no code to lose.
- **An Outreach that doesn't make them yet** (422 `OUTREACH_HEALTH_ID_UNDER_18`): the card says "A Health ID can't be created here for under-18s yet.",
  with nothing in red, the QR code and the slip's old sentence stay, and that person is not asked for again while the page stays open. So the website can be released before or after it.
- **What it needs of outreach-api** (0181): `health-id/create-unverified` for under-18s with a parent's or guardian's name on the registration (422
  `OUTREACH_GUARDIAN_REQUIRED` without), `claimCode` null, and `healthIdStatus` "made" on the registration. And `possibleDuplicate` without the phone under 18: brothers and
  sisters share the parent's, and nobody marked as a possible duplicate gets a Health ID by itself.
- **"This may be someone already registered"** now stays on the page of the person just registered. It went away as soon as the list was read again,
  because only the answer to the registration says it.
- **Tests:** `HealthIdUnder18.test.tsx`, `OutreachSlip.test.tsx`, `GetHealthIdNow.test.tsx`. Made-up people only.

## 2026-12-30: a laboratory number and the vital signs keep what was typed

- The laboratory's "Numeric value" and the hospital's vital signs are text boxes with the number keyboard. A browser's
  number box doesn't hand the page what was typed when there is a comma in it.
- A comma is the decimal point ("4,1" is 4.1), but not where it can mean thousands: "150,000" is kept as typed and the
  page says how to write it. The same in a reference range, with a comma or a space: "150,000-400,000" sets no flag by
  itself any more, and the page says so once the range is typed. Nor does a range whose first figures aren't its limits:
  "<10^5", "<1:80", "150.000-400.000", a second range in the same box, or a range written the wrong way round.
- The flag follows the number and its range until it is chosen by hand: typed key by key, after a correction (a saved
  flag that the number and range gave), and gone when the result is written in words. A saved flag never stays, or goes,
  without a word: one chosen by hand stays with "Check that it is still right", and one from a range that can't be read is
  worked out again once the number or the range is changed. A flag that isn't the one the range gives is pointed out.
- The confirmation also says the flag. What isn't a number ("1:80", "2+", "less than 5") is sent to "Text".
- The confirmation shows the number that will be saved. Limits and decimal places of the vital signs are the same as
  before, now checked by the page. None of them reaches 1000, so a newborn's "3,255" is 3.255 kg. A unit or a sign typed
  in the box is refused in words.

## 2026-12-30: a rejected sample shown on the doctor's order, and the laboratory's steps after a colleague's

- **Sample rejected.** When this hospital's own laboratory rejects a sample, the lab request says "Sample rejected" with the
  time: in the orders list, on the order's page, in the chart summary, the visit's and the triage history, and in Ordered by
  me. Its page says that no result will come from this request, and that a test still needed takes a new one. It offers no
  other laboratory (the EHR refuses that) and no released results. Read from `ownProgress.sampleRejected` and
  `sampleRejectedAt`; an EHR that doesn't send them changes nothing on the screen.
- **Cancel request and New lab request** stand on such a request. The laboratory is no longer working on it, so cancelling it
  here is enough. Before it cancels, the page reads the request again, and it says why where it can't be cancelled any more.
  New lab request stays once it is cancelled.
- **Beside a withdrawn result.** What was withdrawn is said first, and no other laboratory is offered: the EHR sends no
  request elsewhere that this hospital's own laboratory has. A correction refused because the result was withdrawn
  meanwhile says only that: the value typed for it is not shown again. A correction of another test stays open.
- **A step a colleague did first.** After a refusal for a change (412, or a 409 that isn't about who may check), or an
  answer that never came, the laboratory's page reads the request again. After a refusal it says "This request was
  changed somewhere else first, so your step was not saved. Check below what is recorded before you go on." Where an
  earlier press on the same sample or test was recorded just before, or its answer never came, it says only that the
  request changed a moment ago: that press may be the one recorded. Registering a sample is the exception: after an
  answer that never came nothing is read again, and pressing again opens the sample that was saved. A result that was
  typed and neither saved nor given up is shown in words once its form is gone, whatever took it away, until a step on
  that test's result is recorded, with a line that it may not be saved where the request itself didn't change. While the
  request or its results can't be read, it is hidden with them and comes back once they are read again. A correction
  closes when the result under it is another one.
- **"Send it elsewhere" and "Send it again"** beside an order sent to another facility are said only where the EHR's
  answer, read with the order, still allows it: not where this hospital's own laboratory has it, nor where the order was
  cancelled, completed or put on hold.
- **Limits said at their field**, before anything is sent: reasons of at least 3 characters in the laboratory, and a
  quantity to dispense or a dose above what the record keeps (most barcodes scanned into the quantity; one of 8 digits is
  still taken as a number). The earlier staff pages do the same, and no longer offer Reject on a sample that wasn't taken
  yet. "Book a demo" and the referral form take a phone number of at most 32 characters, its "+" counted, as hid-system does.
- **Tests:** `consult-orders.test.tsx`, `order-progress.test.ts`, `Laboratory.test.tsx`, `PharmacyDispensing.test.tsx`,
  `LabWithdraw.test.tsx`, `ProviderFieldErrors.test.tsx`, `orderRoutes.test.ts`, `contactPhone.test.ts`. Made-up people only.

## 2026-12-30: a printed prescription and discharge summary name the patient's allergies

- **Why.** Whoever dispenses from the paper is often elsewhere and can't see the chart (agreed by the clinical lead and for data protection, hid-system#258, question 322).
- **What the paper says,** under the patient's details and above the medicines: the active allergies clinicians recorded, in the EHR's order; those among the older health records, whole, with what was written or spoken with them and who they are from; then what the patient reported or their old Health ID kept, word for word, "not checked by a clinician". Where no clinician recorded one, "Ask the patient." follows, also after "No known drug allergy" or a patient's own "None". Where an older record of another kind (a condition, a document) mentions allergies, the paper says that one does and to ask, never which one. With none at all, one line: "No allergies recorded. Ask the patient."
- **They are read when Print is pressed,** never before, and in the press itself: in Safari the paper's own tab then puts the page out of view, and a page out of view sends nothing. That tab says to go back to the page if nothing opens, for a read that has to be sent again.
- **They never hold a paper back.** Refused, down, no connection or longer than 8 seconds (counted from the return to the page in Safari): it prints with "Allergies couldn't be loaded when this was printed. Ask the patient." Where only the older health records couldn't be read, or not all of them, the paper says that.
- **The two papers wait in turn** (`usePapers.ts`), each until its allergies and all its other parts are read, and nothing prints over a locked screen. Meanwhile the page says "Getting the paper ready to print…". **A status change of the visit or of the prescription holds its papers back** from the moment it is sent until the records are read again: then they print as they are now, or, no longer active, not at all, and the page says so. Saved but not read again, its answer lost (also after the 15 seconds a page waits for one), or refused because a colleague had changed it first: nothing of it is printed, at the next press either, until the page is opened again. A visit reads its prescriptions again once one was changed on its own page, and a prescription's page holds its paper back once its visit was cancelled. A PDF that is still being made when something on it changes is let go, and its tab closes.
- **A paper that waits is never lost without a word** (`leftPapers.ts`, `paperTurn.ts`). Its page left, or drawn again as a side drawer closes: it prints as that page held it, one paper at a time, and the patient's pages say that it is being made ready. A part of it still being read then, its Safari tab closed, or a medicine changed on another page meanwhile that is, or may be, on it: it isn't printed, and the page says so. One that the browser doesn't print goes from the page again, before anything else prints, and the page says "Not printed. Print it again." It prints only in the session it was asked for in: after sign-out, or for another account, nothing does. A lab result's paper has no allergies on it.
- **The paper itself:** a long word breaks at the edge instead of running off it, the medicines are numbered, the signature stays on one page with whom the paper is for and the paper's last line, and a long list of allergies, or a long first one, starts on the first page, with the medicines right under it. A second sheet says how many medicines the paper has and where the allergies are. In Safari's PDF one stretched line no longer stretches the lines after it, and where the font has no letter for part of an allergy the paper says that "?" stands for it.
- **Code:** `paperAllergies.ts` (the words), `readPaperAllergies.ts` (the read), `usePapers.ts`, `leftPapers.ts`, `paperTurn.ts`, `clinicalPrint.tsx`, `EncounterPage.tsx`, `OrderPage.tsx`, `printPaper.ts`, `paperPdf.ts`.
- **Tests:** `paper-allergies.test.tsx`, `paper-allergies-session.test.tsx` (under the real session), and the print tests of the consultation, of a prescription's page and of the PDF.

## 2026-12-30: the other number boxes, and a count in full against a range in thousands

- "Quantity to hand over" in the pharmacy, the dose of a prescription, and the older pages' numeric result, quantity dispensed
  and vital signs are text boxes with the number keyboard, for the same reason. "2,5" is 2.5. "1,250" can be read in two ways:
  it is kept as typed, and the page says how to write it. A unit in the box is refused in words. The limits are the same as
  before, now checked by the page (`amountProblem` in `typedNumber.ts`, `vitalProblem` in `vitalNumber.ts`, one place for both
  vital signs forms).
- A blood count typed in full with its range in thousands (250000 against "150-400", with "x10^3/uL" in the range or in the
  unit), or the other way round (7.5 against "4000-11000"), gets no flag by itself where counting it the other way would give
  another flag: the page says that the two look counted differently, and the laboratory chooses. The confirm sheet says so
  too, as the line in the form is out of sight while the range or the unit is typed. A count that can truly be that high or
  low keeps its flag: 180 x10^9/L against "4-11" is High, 20000 x10^3/uL against "150000-400000" is Low; so do cells in
  spinal fluid, a pregnancy test, ferritin.
- Whole numbers that are typed for stock (received, adjusted, reorder level) and for a line on a bill are text boxes as well:
  what is typed stays as it is, and a part of a whole is answered in words. The checks and their words are the same as before
  (`wholeNumber` in `typedNumber.ts`).
- The dose box said "at least 0.0001, to 4 decimal places" with the browser's own words; the page says it now.

## 2026-12-31: Find a patient says when a Health ID was tried too often

- identity-api (hid-system#505) refuses a search with a Health ID and a last
  name or date of birth after 5 wrong ones in an hour at one facility, for an
  hour: 429 `PATIENT_SEARCH_HEALTH_ID_LIMITED`. The page says so in its own
  words, and that the Health ID alone still finds a patient who has been there.
- The pin of identity-api moves to its live commit, 2c7bf2ae.

## 2027-01-01: number and date boxes left over, and the comma

- **A comma is read only as what it is.** In a money box a comma or a space is for thousands, with three digits after it
  ("1,250", "1,250.00", "1 250"). Anything else stays as it was typed and is refused, with how to write it: "Write
  thousands like 1,250 and kobo after a point, like 1,250.50." (`parseNaira` and `amountWords` in `commerce/money.ts`).
  In the price list's form, Save goes back to the price that is wrong.
- **More number boxes are text boxes with the number keyboard:** the quantity between minus and plus at a counter sale,
  the age at the laboratory's New request and on the older Outreach page, the amounts on the admin's Pricing page, and the
  sample pages. In the counter's box only a whole number becomes the quantity; with anything else the one from before
  stays, and the page says so. Every other press works at once, but Take payment waits until those words have been on the
  screen for a moment: before that, a press on it goes back to the box, by hand, by keyboard or with a screen reader.
- **A box keeps what is typed or pasted,** and says what to write where it is no number it can take: "The reading missed…"
  (0 to 200), a campaign's version on the admin pages, a clinic's minutes, the estimated age at the emergency department.
- **Dates** (`typedDate.ts`). A date typed by half, and a year of two digits, are said at the box, and nothing is sent: the date of birth in the patient searches, with a NIN check and at an
  incoming order, the arrival time at the emergency department, the date on a paper prescription, the day of a record a
  patient adds, and From and To on the admin's Audit page. A date of birth can't be after today in Lagos.
  Where a browser doesn't tell the page that a date is half typed, it still reads as empty.
- The limits are the same as before.
- **Tests:** `money.test.ts`, `Stepper.test.tsx`, `typedDate.test.ts`, and the tests of each page. The changed pages were
  looked at in Chromium and WebKit at 320, 390 and 1280 px, but for incoming orders and the pages no longer shown.
  Made-up people only.

## 2026-12-31: the first allergy on the front of the Health ID card, or "See list"

- The front has room for about ten letters of the first allergy. Where that
  allergy holds a word that says none, or turns round what is said ("No known
  allergies but reacts to latex"), the front now says "See list" under
  "Allergies", without a number, and the list it opens has the whole text. The
  words are Lane D's (health#455, 29 December), with the same words as people
  type them without the apostrophe or in one word (`mayReadAsNone`).
- An answer that only says none ("No known allergies") is printed as before,
  and so is every other first allergy, with how many more there are.

## 2026-12-31: older Safari can read the patterns

- The website's regular expressions are written without a lookbehind (`(?<=`, `(?<!`), so that older Safari can read it. What
  each one finds is the same as before. `replaceWhere.ts` is a replace that looks at what stands before a match.
- ESLint refuses one in a pattern, a string or a template, and `npm run audit:launch-build` refuses a build that has one, the
  libraries' code included.
- **Tests:** `replaceWhere.test.ts`, `RecordAnswer.test.tsx`, `outreachExport.test.ts`, `PharmacyLaunch.test.tsx`,
  `EhrBlueSupportChat.test.tsx`, `launchBuildShell.test.ts`.

## 2027-01-01: older Safari follows the size rules

- The styles are built with their size rules in the form every browser reads, `(max-width: 768px)`. Before, the build wrote
  `(width <= 768px)`, which Safari before 16.4 leaves out. The numbers are the same, and nothing else in the styles changes:
  72 rules, compared file by file (`build.cssTarget` in `vite.config.ts`).
- `npm run audit:launch-build` refuses a build that has one in the newer form.
- **Tests:** `launchBuildShell.test.ts`.

  words are Lane D's (health#460, 29 December), with the same words as people
  type them: without the apostrophe, in one word, with a slip of the finger,
  shortened, or as they are spoken (`mayReadAsNone`, one list).
- An answer that only says none ("No known allergies") is printed as before,
  and so is a first allergy with none of those words in it, with how many more
  there are.

## 2026-12-31: sharing no longer promises an email, and the allergies are shown as the patient wrote them

Branch `feature/share-and-card-words`. Website only. Lane D's and the
coordinator's points of 29 December.

- **Check and share** says "We also email them if we can. It's best to tell
  them yourself too." That and "If you have an allergy, tell them yourself
  too." stand above the summary: below it they lay under the buttons that stay
  in place on a phone 390 px wide. On one 320 px wide and no more than 640 px
  high part of them is still under those buttons until the page is scrolled.
- After sharing, "Let them know that you shared it." is added where Health ID
  doesn't say whether an email goes out.
- The hint at the name on **Invite them by email** says that the person invited
  sees it on Health ID, and that it isn't put in the email.
- **The list that the card opens** has the patient's text whole and as they
  wrote it, under "Allergies": its lines are kept, long words break, and nothing
  is capitalised, left out or numbered. The tooltip and what a screen reader
  says use the same words. It lies over the whole page now: on a computer the
  top bar of the profile lay over its title. The preview of a provider's page
  (off until its link works) has the same button and list, with only Close, so
  on a screen the card never says "See list" where nothing opens one. A printed
  card has no list under it yet.
- **The front** (`allergiesOnFront` in `profileParity.ts`, with the one list of
  words) also says "See list" where the first part has only the words of a
  heading in it ("Drug allergy", "I am allergic to", "Foods I avoid"), where any
  part only says none ("No allergies, thank God"), where nothing can be read,
  and where the first part holds one of the listed words that say all is well
  ("I am fine, only latex"). Where the text has lines, each line counts as one
  and nothing is split inside it.
- **Old allergies**: a text is left out only where it is one of the 130 that
  hid-system takes for a none. An object with nothing but a name is shown by
  that name; one with nothing in it is left out beside others; every other one,
  and a list inside the list, is shown whole, as it is written, and the front
  then says "See list".
- **Old blood group and genotype**: "Don't know" and "Not sure" aren't printed;
  one with only a digit or a plus in it ("0+") is, as it is written.
- **The tick "I have written every allergy I have."**, given over an empty box,
  or one that only says none, goes as soon as an allergy or anything else is
  written there. It is still needed over an empty box before the question. The
  words are compared now, not only their letters, so it also goes when one paste
  puts other words in the place of an allergy.
- **Tests:** `CardHealthDetails.test.tsx`, `ImportedHealthProfile.test.tsx` (with
  5,000 made-up forms of old allergies, of which no text may be lost or become
  a none), `OldTextsThatSayNone.test.ts` (every text spelled out),
  `ShareRecords.test.tsx`. Fictional data only.

## 2027-01-01: the support chat's check answers at once

- The check before a question is sent reads up to eight dates or times joined in one row ("07:00-15:00 / 15:00-23:00"). A longer
  row counts as a long number (`STAMPS` in `supportPrivacy.ts`). It answers at once for both.
- **Tests:** `EhrBlueSupportChat.test.tsx`.

## 2027-01-01: dialogs stand on the screen in every browser

- A page's dialogs, drawers and the record chat's source panel are drawn in a place of their own at the end of the
  page's shell (`kasuwa/screenLayer.tsx`), beside the page and not inside it. The page is a style container
  (`@container`), and until 2024 browsers laid what is fixed in such a box over the box, not over the screen.
- The place is inside the shell, not at the end of the document: a dialog still hides, and can't be used, with the
  workspace it belongs to (session check, a question about signing out), and keeps the shell's look and print rules. A
  part of a page that hides takes its open dialog with it, as before. Outreach's "No signal" page has the same place.
- A question opened from a drawer is drawn over it, outside the drawer's own scrolling box.
- The allergy list of the Health ID card stands there too, and no longer beside the whole page, where it didn't hide with it.
- A receipt printed from an open dialog prints once, whole, at the top of its first page, and no empty page follows it, on
  80 mm paper and on A4: what holds the receipt doesn't place it on the paper, and nothing beside it takes room there
  (`commerce.css`).
- A long email address or other long word breaks inside a dialog by the dialog's own rule, not by one of the page around it.
- Measured in Safari 18.0 and Chrome 120 at 390 and 1280 px: each dialog and its last button are on the screen.

## 2027-01-01: "Follow-up needed", the people with something still to be recorded after a test

- **Why.** Nothing left empty stops a sensitive result being saved (the owner, 17 December), so its follow-up can be
  forgotten. Outreach lists those people (hid-system#447), and the page shows them, longest first.
- **The list** never says which test, the result or how many. It is read only when it is opened or refreshed, and is let
  go when it is left. While this phone holds results not sent yet it says so, never that no one is waiting.
- **The person's own page** shows the result and takes the follow-up. It works online only, saves straight to Health ID
  and writes nothing to the phone. It sends only what was typed there: what a colleague took off or corrected meanwhile
  stays, and where both changed the same thing the page shows what is there and asks once. It names someone else only
  where it can't be this person's own save that got no answer.
  Emptying the box after that lets the colleague's referral stay: it comes back in the box, and only emptying it again
  removes it.
- **The end of the list** is named only when this phone holds no results that aren't sent.
- Most of its words are the clinical lead's (28 December).
- **Not in it yet:** the note "Follow-up not recorded" in a registration's own sensitive tests.
- **Code:** `OutreachFollowUps.tsx`, `FollowUpTests.tsx`, `followUpSave.ts`, `followUpWords.tsx`, `outreachServed.ts`.
- **Tests:** `OutreachFollowUps.test.tsx`, `followUpSave.test.ts`, `outreachFollowUpsWire.test.ts`. Made-up people only.

## 2027-01-01: The card's "See list" knows more words, and an invitation whose email isn't known to have gone out is "saved"

- **The front of the Health ID card** says "See list" in more places where the first words could read as no allergy (Lane D's
  list): more ways to say that all is well or to give thanks; "none", "except" and "I don't know" in Hausa, Yoruba, Igbo and
  French; a zero in front of "allergies"; "unsure" and its like. "Strong perfume", "Fits after chloroquine" and "Kosai" are
  still printed, as are the medicines of the prescribing form.
- **The number beside the first allergy** is left out where there are several lines and one of them holds a comma, a semicolon
  or an "and": it may be two allergies or one and what it does, and a number too low would hide one. "See list" stands there.
- **An invitation to share** whose email isn't known to have gone out is headed "Invitation saved" and says to tell them
  oneself; in the list it is "Invited", not "Sent".
- **Tests:** `CardHealthDetails.test.tsx`, `ShareRecords.test.tsx`.

## 2027-01-01: the pharmacy's counter: true words, directions, and a Medicine list to print or share

- A counter sale put under someone's name is the pharmacy's own record: the page, the questions and the receipt say so, and
  that it doesn't show in their Health ID yet. A laboratory request that is on the record keeps its words. After a lost
  answer both pages say that they don't know yet, also in the question before the next one.
- Every medicine in the basket can have directions: how much each time, how often, anything else. All are optional and none
  stops a sale. Health ID doesn't save them yet, and the page says so.
- After the sale, "Print or share" has the receipt and a Medicine list (no prices, no customer's name), with the buttons over
  the paper: a phone shows Print without a scroll. The list counts as the price list does ("1 × Strip of 10"), with the
  number alone where stock is counted in something else, and says which medicine a prescription was for. Share makes the PDF
  on the device and opens the device's own share list; where there is none for files, the PDF is saved on the device. What
  went wrong is said in words: closed, press again, the PDF could not be made, not printed.
- Before "New sale", and before the page is left, it asks while the Medicine list with directions was neither printed, shared
  nor saved.
- Sell says "Save Payment setup first" until it is saved, with a button for those who may save it, and "Ask your
  administrator to save Payment setup" for the rest. While that isn't known, nothing is said. Sales go on as before.
  At the payment it says where the sale stays, before the button leads away from it.
- A registration that was started, though Create got no answer, is offered in Safari before 16 too.
- **Code:** `printOrShare.tsx`, `Sell.tsx`, `saleAfter.tsx`, `newHealthId.tsx`, `NewRequest.tsx`, `sharePaper.ts`, `printPaper.ts`.

## 2027-01-01: the Health ID card's sizes on older iPhones

- Every size on the card is a number of `--cq`, a hundredth of the card's width (`index.css`, `hid-card-sizes`). Where the
  browser has no unit for that (Safari 15.4 to 15.8), it is worked out from the width of the screen. Such a browser has no
  container rules either, so Home and Profile stand in one column there, and the card is 460 px wide at most.
- In newer browsers nothing changes: the card's 139 elements have the same place, size and style, compared at 320, 390, 820,
  1024 and 1280 px.
- **Tests:** `CardSizes.test.ts`.

## 2027-01-01: the health form shows what was saved in another place before it is replaced

Branch `feature/health-form-two-places`. Website only. Lane D's and the
coordinator's points on health#460.

- **Changed in two places.** Where the same answer was changed here and
  somewhere else, the other text stands under the box, whole, with what a save
  now does to it: "Saved somewhere else: “…”. If you save now, your text
  replaces it." The line is read with its box and goes once it isn't true any
  more. A second quick press on Save, by mouse, finger or Enter, and Enter held
  down replace nothing.
- **A newer reading that no save asked for** is also said at Save first: where
  the patient's text would replace what was saved somewhere else, the first
  press sends nothing and says so, and the next one saves.
- **"I have none" and an allergy saved somewhere else.** The box shows that
  allergy, and "An allergy was saved from another place. It is shown now."
  stands at the heading, where the focus goes. The page is scrolled there too.
  The common ways to write that there is none ("I have no allergies") count as
  none. Where the other text may say none in other words, the page says "An
  answer about allergies was saved from another place. It is shown now."
- **While a save is on its way** nothing in the form can be changed. After any
  answer, and after none, it can be again. Where no answer came, the page says
  that it can't tell if this was saved, and Save stays on until it is known.
  "Your earlier changes were saved." is said only where what is saved is the
  whole of such an earlier save.
- **The same text, once from a save here with no answer and perhaps once from
  another place,** is named under its box before it goes, for as long as it is
  saved: "Saved now: “…”. If you save now, it is removed.", or "your text
  replaces it." It costs no extra press.
- **The latest is read after a refusal.** The boxes can be written in meanwhile,
  and what is typed stays. If it can't be read, the page says so. Until
  it is read, another place is named only where every save of this page had an
  answer.
- **The old details** that arrive after the patient has saved change nothing in
  the form.
- **The question before a save that replaces an old text by nothing** says what
  happens to the old list, and **Go back** is the blue button.
- **The tick "I have written every allergy I have."** has two messages: one for
  an empty box, one for a box with something in it.
- An old blood group or genotype that isn't one of the choices ("0+") is said
  under the choice, and an old text keeps every kind of line break.
- **Tests:** `HealthFormTwoPlaces.test.tsx` (new), `CardHealthDetails.test.tsx`,
  `HealthEmergencyLaunch.test.tsx`, `ParityB3Api.test.ts`. Looked at in Chromium
  and WebKit at 320, 390 and 1280 px. Fictional data only.

## 2027-01-01: "Follow-up needed", the clinical lead's later points

- **A save without an answer.** Where a colleague's referral was shown, this person saved theirs over it, no answer came and
  it never arrived, emptying the box now leaves the colleague's referral, and the page says so. Where it did arrive, it is
  this person's own to clear. While such a save may still arrive and change what is recorded, the page says "An earlier save
  had no answer and may still arrive. …", and asks before it is left.
- **An emptied referral box** never clears a newer referral at once, also where it isn't known whose that is: "This referral
  stays: …". Emptied again, it is cleared.
- **Whose it is.** "Someone else recorded: …" is said only where the page can know it. Opened again before a save was answered,
  opened only minutes ago, saved in another tab (here or at the registration) or from the phone itself: "Health ID now has: …".
- **Pregnant.** A reactive HIV or hepatitis B test says so in its own block, first, also once the pregnancy's own follow-up
  is recorded. Syphilis did already.
- **What needs care today** comes first on a person's page, and the list says to look at the newest ones too.
- **Words** for someone who doesn't want to hear the result, for a child's result, for how partners are told, and after a
  refusal ("Keep it on paper. They stay on the “Follow-up needed” list.").
- **The phone.** Where its storage can't be read, or hasn't answered yet, the list says that it couldn't be checked, and never
  that no one is waiting.
- **Code:** `followUpSave.ts`, `followUpOwn.ts`, `followUpWords.tsx`, `FollowUpTests.tsx`, `OutreachFollowUps.tsx`, `sensitiveQueue.ts`.
- **Tests:** `OutreachFollowUps.test.tsx`, `followUpSave.test.ts` (any order of saves, now with some that arrive late, and
  with and without knowing whose a referral is), `sensitiveQueue.test.ts`.

## 2027-01-01: small points of the dialogs

- On the lock screen, Escape no longer closes the dialog hidden behind it: what was typed in it is there after unlocking.
- The question before signing out stands over every open dialog, in every browser.
  Escape on it means "Stay signed in", and the dialog under it stays open.
- A dialog whose first box is switched off takes focus in the next one.
- Escape pressed as soon as a dialog shows something new closes what is on the screen.
- A dialog that opens in a hidden part of a page is hidden from its first moment, so it takes no focus.
- A long action in a new registration ("Register reviewed duplicate as distinct person") goes on two lines on a phone, so that
  the button isn't wider than the page.
- **Tests:** `ScreenLayer.test.tsx`, `OpenDialogLocked.test.tsx`, `OutreachNoSignal.test.tsx`,
  `CloseAtOnce.test.tsx`.

## 2027-01-01: Vital signs, High and Low go by age

- **High, Low, Critical and the BMI go by the patient's age when the reading was taken.** From 18 on they are as before, at
  the same limits. Of a reading taken before the 18th birthday only the temperature and low oxygen are marked, and it has no
  BMI; it stays so once the patient is an adult. Both keep the marks they had at every age. Temperature: High from 38.0 °C,
  Low below 35.5 °C, as Outreach goes by at every age; a healthy child isn't at 38.0 °C. Oxygen: Low below 94%, Critical
  below 90%; WHO has the same two numbers for a child. The age is counted to the day in Lagos, from the reading's own time
  (`recordedAt`; the time it was saved where there is none). A correction goes by the reading it corrects. A date of birth
  that hasn't come yet counts as a newborn's.
- **The page says it.** For a child: "Only temperature and SpO₂ are marked for a child. High and Low aren't marked for the
  other values, and the BMI isn't worked out: the ranges here are for adults. A value without a mark may still be too high or
  too low." For an adult's older readings it begins "In readings taken before the age of 18 only temperature and SpO₂ are
  marked." and goes on in the same way. The pages of an adult with a date of birth have no new words.
- **No date of birth:** the marks stay as they are for an adult, and the page says "This patient's age isn't known, so High,
  Low, Critical and the BMI are worked out as for an adult. For a child the temperature and SpO₂ marks still apply;
  others may be wrong or missing."
- **An estimated age** (a patient registered as unknown; the lookup's `recordKind` says so) counts by the calendar year, as
  its date of birth is 1 July of a year: someone put down as 18 is an adult from January on. The sentence about a child ends
  with "This patient's age is an estimate." For an adult the page says "This patient's age is an estimate. High, Low,
  Critical and the BMI are worked out as for an adult."
- **Where the sentence is:** once above the readings of a list, a page or a card, in a quick view, and right above the boxes
  of the vitals form (Record vitals and a correction), whose group of measurements is described by it for a screen reader.
  Record vitals has it above the earlier vitals as well, for those.
- **Limits for children by age are written and off.** `triage/childRanges.ts` has them by completed months (breathing,
  pulse, blood pressure, temperature, SpO₂). Each block names its source and the ages that source is for, and where a number
  is used at other ages. They are suggested, not signed: while `CHILD_RANGES_SIGNED` is null no page reads them. Once the
  clinical lead has signed them and the constant says so, every page marks a child's reading by them through the same rule,
  and its sentence, Help and the page's guide say so. Then too no child has a BMI, low diastolic pressure and high blood
  pressure under 1 year have no mark, and under 2 years an estimated age gives none but for temperature (38.0 and 35.5 °C)
  and oxygen. An adult's marks never come from that table. `ageInMonths` in `packages/ui` counts the months, by the rule `ageInYears` has. A test has the whole
  table written out, and checks both sides of every limit.
- **Where:** Record vitals with its earlier vitals, the Triage & Vitals list with its quick view and its search, a reading's
  page with its correction and its earlier versions, the Vitals card of a consultation, and the chart summary. All of them
  ask the one rule in `triage/ranges.ts` (`vitalsAge`, `vitalFlag`, `marksNote`). The age has to be handed over, so a page
  that leaves it out doesn't build, and a test lists the files that may mark a value at all. Help and the page's guide say
  whom the marks are for, a patient whose age isn't known included.
- **Tests:** `vital-ranges.test.ts`, `vital-ranges-by-age.test.tsx` (the limits for children, with a made-up signature),
  `triage.test.tsx`, `consult-vitals.test.tsx`, `chart-summary.test.tsx`, `HelpPage.test.tsx`, `display.test.ts`. Made-up
  people only.

## 2027-01-01: a sample's times go by the laboratory server's clock

- The page sends when a sample was taken only where somebody typed it, and no longer sends when one was received. Where
  nothing is typed, the server writes its own time, so a computer whose clock is wrong writes no wrong times.
- Where the server finds that a time typed can't be right, the page says what to check: the date typed, and the date and
  time of this computer. A new request names the test, as others may be saved. What is saved there is shown as it is
  recorded, and no longer typed, asked about or sent again.
- **Order:** needs lab-api at `dc59d774` (live, and in the release pins). Before an undo of that lab-api, this page goes
  back first: the earlier one needs both times.
- **Tests:** `labApi.test.ts`, `Laboratory.test.tsx`, `LabLaunch.test.tsx`.

## 2027-01-01: what is paid for, and prices in kobo

- **Take payment** lists how many of each thing are paid for, also where it is one ("1 × Consultation"). A long name goes on to
  the next line, so "check quantity" beside it is never cut off on a phone.
- **The admin's Pricing** shows naira ("₦12,500.00"), not "minor NGN units". The box asks for the amount in kobo and says under it
  what that is in naira, so a slip of a hundredfold is seen before it is saved. What is sent is the same as before.
  The refusal of an amount goes once it is typed again, and an amount that didn't come as a number reads "No amount".
- **A bill's card in Payments** puts how many before the name, as everywhere else: "2 × Strip of 10".
- **Tests:** `BillingPayments.test.tsx`, `Pricing.test.tsx`.

## 2027-01-01: printed papers

- **A paper that wasn't printed says so on the page:** receipts (the bill, a sale, Take payment), Health ID slips, laboratory
  labels and results, a result in a consultation, the Outreach slip, the call list and the wristband. The words are those
  that prescriptions have: "Not printed. Print it again.", or that its tab was closed before the paper was ready.
- **Outreach:** where a slip with a claim code wasn't printed, the page asks again to write the code down, and holds Back
  again. Until now it took every slip as printed.
- **A corrected result** says so on its paper, and on the laboratory's page: "Corrected result: replaces the one released on …".
- **The Health ID card on paper** has the person's allergies whole under it, where its front has room for one or says "See
  list", and says there if they come from the old account. It prints in its own colours in either theme, also where the
  browser leaves out backgrounds, so that its letters and its QR code can be read.
- **Code:** `print/notPrinted.tsx` (new), `print/printPaper.ts`, `print.css`, `laboratory/labPrint.tsx`, `clinicalPrint.tsx`,
  `labRevisions.tsx`, `HealthIdCard.tsx`.
- **Tests:** `notPrinted.test.tsx` (new), `printPaper.test.ts`, `print-css.test.ts`, `CardHealthDetails.test.tsx`, and those
  of each page that prints. Fictional data only.

## 2027-01-01: the admin types prices in naira

- **Pricing's box takes naira,** "12,500.00", read as every other amount on the site (`parseNaira`, `amountWords` in
  `commerce/money.ts`); kobo is sent, as before. It opens with the price as it is, for Edit price and Propose a change.
- **Under the box** it says how it reads what is typed and, where that is another price, the one of now: "That is
  ₦1,250,000.00. The price is ₦12,500.00 now." Another currency keeps its minor units.
- **Code:** `AmountField` in `admin/Pages.tsx`. **Tests:** `admin/__tests__/Pricing.test.tsx`.

## 2027-01-01: a walk-in's result as a file, at the demo laboratory

- **Owner decision 2026-12-31:** a result goes out as a file, with no link and no code. "Give the result" on a walk-in's
  released result makes a PDF of it on the laboratory's device and opens that device's own share list, or saves it there
  ("Save as PDF"). Health ID sends nothing, asks the server nothing for it and keeps no record of it, and the page says so.
- **Before the file leaves:** two checks of the person (name, age, phone, request number) and the name and number read back,
  none of them ticked beforehand. The result is read again first, as for Print: one that changed since, or can't be read,
  isn't shared, and the sheet closes where the page shows another result by then. Afterwards the page says when the share list was opened, never "sent".
- **On paper only:** a result that may be critical ("Needs a doctor now: on paper, and call the patient."), a patient under
  18, every test that isn't on the page's list of everyday ones, and a typed result with a private word (the clinical reader's
  list) with any word that isn't an everyday one, or with a yes or a no that names no test ("HB: positive"). The laboratory's server will say this itself once its walk-in routes are
  there; then its answer takes the lists' place.
- **"Tell the patient it's ready"** shares words alone: no name, test, value or link. Without a share list it opens WhatsApp.
- The file has no Health ID on it. A paper of several tests names the last release. A result's PDF, in Safari's Print too, says
  so where a letter of it couldn't be printed.
- **Gone:** the sheet that was to send a link by SMS or email, with its address, which no server ever had. New request says
  "The laboratory calls this number about the result."
- **Where:** the demo facilities, as the rest of the laboratory's counter (`labCounterOpen`). At every other facility only the
  paper changes: the time where it has several tests, and the line about a missing letter.
- **Code:** `laboratory/GiveResult.tsx` and `asFile.ts` (new, for `ShareResult.tsx`), `laboratory/Results.tsx`, `print/sharePaper.ts`.
- **Tests:** `GiveResult.test.tsx` (new), `PointOfCareServed.test.tsx`, `LabLaunch.test.tsx`. Made-up people only.

## 2027-01-01: New request at the laboratory, in two steps (demo facilities only)

- **The tests, then the patient,** and one save. The tests are the laboratory's own list for its counter: what it doesn't take
  there can't be added, what needs a doctor's paper goes no further without one, and one tick says that the tests are done here.
- **An age is a number with its unit,** so a baby is "5 days" and never 0 years. Under 18, the adult is named, or, with a doctor's
  paper, why none came. Without a phone: why, and whom to call instead.
- **Three questions, asked aloud:** do they agree to these tests, may the doctor on the paper be told, may somebody else collect
  the result on paper. None is answered beforehand, and they are asked again when the tests, the patient's or the adult's name, or
  who answers, change. A test that isn't taken at the counter at this age is said before they are asked.
- **What is shown and printed is what was sent,** whatever is typed while it is saved. A lost answer is said until it is known what
  became of it, in both steps: "Nothing was saved" never stands beside it, and a changed request, or leaving the page, asks first.
  A refusal goes to its box. After "Pay later" the page says what is left to pay, or that a transfer isn't confirmed.
- **Then the slip:** the laboratory's part is signed and stays; the patient's part has the number and no test's name. The words on
  it wait for the clinical lead's signature. The payment is taken now or later, and never holds the sample or a result.
- **Every laboratory paper** (labels, results and this slip) prints without an empty page after it: the page behind it kept its
  height on the paper.
- **Gone from this page:** the search for a Health ID, "Give them a Health ID" afterwards (the pharmacy keeps it), the photo of the
  paper, the doctor's email, and taking the samples in the same form: that is done from the work list.
- **Order:** nothing to go before it. The laboratory's server doesn't have these routes yet, so the page says "New requests aren't
  open here yet" before anything is typed. Real facilities don't see the page at all.
- **Code:** `laboratory/NewRequest.tsx`, `walkInForm.ts`, `walkInSlip.tsx`, `walkInAnswer.ts` (new), `staff/labWalkIns.ts` (new),
  `pharmacy/pointOfCare.tsx` (`onLater`), `kasuwa/interactive.tsx` (a choice that a form can go to), one reading of phone numbers
  for the laboratory and the pharmacy (`pharmacy/walkIn.tsx`), `pharmacy/newHealthId.tsx`, `lab.css`, the stand-in server's walk-in routes.
- **Tests:** `NewRequest.test.tsx` (new), `LabLaunch.test.tsx`, `LostSaves.test.tsx`, `HealthIdForSale.test.tsx`,
  `print-css.test.ts`. Made-up people only.

## 2027-01-01: Take the sample of somebody who walked in (demo facilities only)

- **On the work list** a walk-in's request has one step for all its samples, "Take the sample", or "Take a new sample". A bill
  that isn't paid is shown and never comes first. The card says what the server asks for (a call, a new sample, a check again)
  and those cards stand first; then the urgent, then who has waited longest. A phone number is no longer searched for: the
  list doesn't carry it.
- **One page for the request:** who they are, two ticks (they said their name and date of birth; the slip is signed), a third
  only with a doctor's paper. Nothing is ticked beforehand. The tests stand by the tube they share; one that isn't taken now is
  unticked and stays in the list. Another tube than the listed one, somebody else who drew it, an earlier time, and the
  questions (fasting, medicines, pregnant, last period) are there, and none of them holds the sample up.
- **Then the labels,** one for each tube, before the page goes on to the test. They can be printed again from the same page.
- **"Sample no good"** says why and for which tests; the other tests of the same tube are asked about next. The test then waits
  for a new sample, which costs nothing extra, with the number to call. It takes the place of Reject for somebody who walked in.
- **A test that isn't for this age** is named and not asked for. A test that was cancelled or ended says so, and still shows a
  call that is open for it.
- **A result that may not be given out now** (the sample may be someone else's, the sex or age was corrected after it, not for
  this age, ended) says why, and has no "Print" and no file.
- **Withdrawing a result** no longer says that no doctor asked for it while the request can't be read.
- **A save whose answer is lost** is looked up by the page itself. Until it knows, the same press sends the same request again.
- **The number on a result** ("Give the result") comes from the request, as the list doesn't carry it: nothing is shared before
  it is read.
- **Order:** nothing to go before it. The laboratory's server doesn't have these routes yet; the page says so. Real facilities
  don't see any of it.
- **Code:** `laboratory/TakeSample.tsx`, `SampleNoGood.tsx`, `Refused.tsx`, `walkInRow.ts`, `walkInRequest.ts`, `Tick.tsx` (new),
  `Laboratory.tsx`, `LabRequest.tsx`, `GiveResult.tsx`, `Results.tsx`, `WithdrawResult.tsx`, `staff/labWalkIns.ts`, `staff/api.ts`, the browser's list of
  routes (`packages/contracts`), a refusal's `rule` (`packages/http`), the stand-in server.
- **Tests:** `TakeSample.test.tsx` (new), and the neighbours that used the old form of a walk-in. Made-up people only.

## 2027-01-01: the card prints the first allergy only where it knows the name

- **The front of the Health ID card** prints the first allergy only where it starts with a name from a list: medicines, foods,
  latex, stings, and what touches the skin or is breathed in. "Severe reaction to penicillin", "Ground nuts" and "Penicilin" are
  found too. Anything else is "See list", with the whole text behind it, as before. A list of the words that say "none" can't
  have them all, in every language, so until now a word it lacked could stand on the card beside an allergy (Lane D's advice).
- A name that isn't on the list yet costs a tap and hides nothing. To add one: `knownAllergies.ts`, in one word.
  "PAS" and "Nono" (cow's milk) stay off it: they read like a "no".
- **The number** of further allergies isn't guessed where "&", "+", "/", "or", "plus", or "and" in French, Hausa, Yoruba or Igbo may
  join two: "See list" there too. "Artemether/lumefantrine" on one line is still printed.
- An answer that only says none ("No known allergies") is printed as before.
- **Code:** `knownAllergies.ts` (new), `firstAllergy.ts` (new: moved out of `profileParity.ts`, unchanged but for `allergiesOnFront`).
  **Tests:** `CardHealthDetails.test.tsx`, `ImportedHealthProfile.test.tsx`.

## 2027-01-01: The focus comes into view in Safari too

- **What was wrong:** when a page gets longer or shorter in the same moment as the focus moves, Safari moves the focus and leaves
  the screen where it was. After a save at the end of a long form, or a refusal at its top, the person looked at the wrong part
  of the page. A screen reader was always right; the eye wasn't.
- **Now** the site settles the new layout before each `focus()`, in one place, so the title or the box comes into view. A call
  that asks for no scrolling is left alone. Chromium did this by itself already. A focus moved before the page is drawn again is as it was.
- **Measured** with a plain page in Chromium, WebKit 26, 16 and 15.4, with two long forms of the laboratory, and with about 75 pages of the
  site: 35 places on the pharmacy's prescription pages were off the screen before, none after.
- **Code:** `apps/patient-web/src/focusInView.ts` (new), started in `main.tsx`. **Tests:** `focusInView.test.ts` (new).

## 2027-01-01: The laboratory's calls to make (demo facilities only)

- **"Calls to make" stands above the work list,** and before End of day: a critical result, a critical one that isn't checked
  yet, a result that changed or was taken back, and a new sample that is needed. The most urgent first, each with the time it
  is due and never later than. It reads itself again every minute, as nobody gets an alarm. A list that can't be read says so,
  keeps what it showed, and never says that there is nobody to call.
- **One page for a call:** whom (the patient, who came with them, a second contact, the doctor on the paper, a hospital's doctor
  who rings), how, who is speaking, what to say, and what happened. Nothing is chosen or ticked beforehand. The result is said
  only after they gave their name and date of birth, and only where the test may be told by phone. Until the request is loaded,
  nothing to say is shown, and nobody can tick that they said a result that isn't on the page.
- **What there is to tell can change while the page is open** (a newer result, another test, another name). The ticks go, the
  page says so, and the note stays. Of two tests in one call, it names the one that changed or needs no call any more.
- **If it may be someone else's sample** (the server says so of each call, `swapOpen`), a critical result becomes a warning,
  without the value: at once where the result is released, else after the half hour and once the test was repeated. Of a
  changed result nothing is said before it is settled whose sample it is: the call stays on the list. What was ticked before
  that question came up doesn't count after it.
- **Nobody reached:** it stays on the list, with how often and when it was tried. Only a call in which the right person was told
  takes it off, and the server decides that.
- **Before the check** the patient may be warned, once the test was repeated. The full call is made after the check.
- **"Hand on for the night"** writes down who goes on with the calls. They stay on the list until somebody is reached. The page
  says that a call is handed on only as long as the server's list has that name on it, and names a call that came in meanwhile.
- **A "Call" button** also on the test's own page and where a new sample is needed.
- **A save whose answer is lost** says so. The page stays as it was sent and the same press sends the same call again; whatever
  is changed after it is another call, about what is true by then. A call that a colleague closed meanwhile counts as done.
- **One of two tests closed, or a new call about the same one:** the page goes on with what is still to be told, and says so.
- **What the page says stands only for what it was said about:** a refusal goes when the result moves on. A save's answer takes
  away only the calls it was asked about, so one that came in meanwhile stays on the list.
- **A sample taken "now" is sent without a time:** the server's clock counts, not this device's. After a lost answer, where the
  request has a sample, the same press goes once more by itself: the server says whether it is this one or a colleague's. An
  answer that says nothing of it (too many tries, signed out) leaves that open, and the same press stays the same. Pressed again
  more than 5 minutes later, and not saved, "now" would be wrong: the page asks for the time it was taken, or received, until it
  is typed. If a sample was saved meanwhile, it never says that it wasn't.
- **A result that was taken back, of a child or of somebody whose age isn't known:** the page says to phone the patient, or the
  adult named for a child.
- **Order:** nothing before it. The laboratory's server doesn't have these routes yet; until then no list shows. Real
  facilities don't see any of it.
- **Code:** `laboratory/calls.ts`, `CallsCard.tsx`, `CallPage.tsx` (new), `LabRequest.tsx`, `TakeSample.tsx`, `WithdrawResult.tsx`,
  `walkInRow.ts`, `Laboratory.tsx`, `page.tsx`, `commerce/EndOfDay.tsx`, `staff/labWalkIns.ts`, `staff/labWithdrawal.ts`,
  `staff/routes/Operations.tsx`, `staff/api.ts`, the browser's list of routes
  (`packages/contracts`), a refusal's `allowedAt` (`packages/http`), `docs/POINT_OF_CARE_SPEC.md`, the stand-in server.
- **Tests:** `LabCalls.test.tsx` (new). Made-up people only.

## 2027-01-01: Giving out a walk-in's result (demo facilities only)

- **"Give the result"** on a released result: "Print and hand over", or "Share the file" ("Save as PDF" where the device has no
  share list). A sheet asks who takes it and for two checks of the person. Nothing is ticked beforehand. Health ID writes down who took it and
  when, and only then does the paper print or the file leave.
- **Who takes it:** the patient, or the adult named with a child. Somebody who was named to collect it may take an ordinary result
  on paper, never a private one. They may take an adult's that needs a doctor now, and the patient is called all the same; never a child's.
  A private one asks for a talk first. What was asked of one person counts for nobody else: with another receiver, or a request that was
  corrected, the checks begin again.
- **A file:** are they here, where does it go, and was that read back to them. Where they aren't here it goes only to the number on the
  request. Results that stay on paper still do, by the server's word and by this page's own list.
- **The paper is what the server answers** and nothing else: the laboratory and its phone number; for each result its sample, who checked
  and who released it, and its own sentences, such as "Copy". It never says that a result is normal. A file has no medicines, pregnancy or doctor.
- **Several results of one request** fit on one paper for the patient. Somebody who collects gets one result at a time.
- **A lost answer** says that we don't know yet. The sheet stays as it was sent, and the same press again is the same hand-over; "Start
  again" says that an earlier try may be written down already. "Print it again", after a jam, is the same hand-over too. Another sheet,
  later or for somebody else, is a new one. All of this is remembered until they sign out or load the page anew; a paper the browser
  didn't print counts as not given.
- **If it can't be given out after all** (a newer result, a correction, maybe someone else's sample), the sheet closes, the page
  reads the result again and says why.
- **"Handed over"** lists what was given out: to whom, when, how and by whom; and a file that went to a wrong number can be written down there.
- **What is still to pay** stands beside it, with "Take payment". It never holds the result.
- **"Tell the patient it's ready"** asks first whether they said that WhatsApp is all right. If not, they are rung.
- **Not offered yet:** typing in later what was handed over while the internet was down.
- **Order:** after the calls to make. The laboratory's server doesn't have these routes yet. Real facilities don't see any of it: there a
  result prints as before, and so does a hospital's own order everywhere.
- **Code:** `laboratory/GiveResult.tsx`, `HandOvers.tsx`, `handOver.ts`, `handOverTries.ts`, `handOverPaper.tsx` (new), `Results.tsx`, `TakeSample.tsx`, `Tick.tsx`, `stage.ts`,
  `walkInAnswer.ts`, `walkInRequest.ts`, `staff/labWalkIns.ts`, `staff/api.ts`, the browser's list of routes (`packages/contracts`),
  `docs/POINT_OF_CARE_SPEC.md`, `docs/ARCHITECTURE.md`, the stand-in server.
- **Tests:** `GiveResult.test.tsx` (written anew), `PointOfCareServed.test.tsx`. Made-up people only.

## 2027-01-01: Find a request again, and cancel tests (demo facilities only)

- **"Find a request"** on the Work list and in Results: any request made at the counter, however old, by its number, a phone number or at
  least 3 letters of a name. The two lists hold the last ones only. What was typed in a list's own search is taken along; where that search
  finds nothing, "Search all requests" stands there too. The newest come first, with "Show older ones".
- **A request has a page of its own:** who it is for, where each of its tests stands with the way to go on, what is still to pay or to give
  back, what was handed over, and the details. Its number leads there from each of its tests, and Back leads to the test again.
- **"Cancel tests"** there, for tests without a result: which ones, and why. Nothing is ticked beforehand unless there is only one. A test
  whose sample was never taken comes off the bill, also when it was paid, and the page then says what is to be given back; one whose sample
  was taken stays on it. After a lost answer the same press again can't cancel twice. If the request moved on meanwhile, nothing is
  cancelled, and the page says why.
- **A test that has left the lists** opens from its request all the same: it is read by itself.
- **What was searched for** can be a name or a phone number. It is never in the address and never stored: in memory only, until they sign out.
- **"Not taken at the counter at this age"** now says where to cancel it.
- **The keyboard's place** goes along when a test is opened from another page, and back to its card in the list afterwards. This holds at every
  facility: before, it was lost on the page, or went to the list's heading. If that card is gone once the list is read, it goes on to the heading;
  and where an order was just ended, to what is said of it.
- **Order:** after giving out a result. The laboratory's server doesn't have these routes yet. Real facilities see nothing else of it.
- **Code:** `laboratory/Requests.tsx`, `OneRequest.tsx`, `CancelTests.tsx`, `Owing.tsx`, `RequestLinks.tsx`, `olderItem.tsx`,
  `listFocus.ts`, `requestSearch.ts` (new), `GiveResult.tsx`, `LabRequest.tsx`, `Laboratory.tsx`, `Results.tsx`, `TakeSample.tsx`, `stage.ts`, `page.tsx`, `returnPaths.ts`,
  `kasuwa/parts.tsx`, `staff/labWalkIns.ts`, `staff/api.ts`, the browser's list of routes (`packages/contracts`), `docs/POINT_OF_CARE_SPEC.md`,
  the stand-in server.
- **Tests:** `Requests.test.tsx` (new), `Laboratory.test.tsx`. Made-up people only.

## 2027-01-01: Correct the details of a request (demo facilities only)

- **"Correct the details"** on a request's own page: the name, sex, date of birth or age, the phone numbers, the adult who came with a child,
  and what the patient agreed to. Only for the same person: a request made for somebody else can't be turned into another person's here.
- **Two steps.** First what is right, then what changes: what was typed first, what it says now and what it will say, and why.
- **A new slip** is printed and signed where somebody else answers for the patient, where the doctor may be told now, or where somebody new may
  collect the paper. For a new phone number it is offered, not asked for.
- **After it is saved** the page says which results have to be checked again, which tests aren't done at the new age, and what to print again.
- **If somebody else corrected it meanwhile,** nothing is saved: the page shows what it says now beside what they typed, each detail as a whole,
  and asks them to look again. A signature is asked for again too. It says "corrected" only where all of theirs is what the request says now.
- **After a lost answer** the same press can't save twice, and what an earlier try saved can be put back.
- **The doctor's number** stands on the request's page too.
- **Order:** after finding a request again. The laboratory's server doesn't have this route yet. Real facilities don't see any of it.
- **Code:** `laboratory/CorrectDetails.tsx`, `correctDetails.ts`, `personFields.tsx` (new; the last was part of `NewRequest.tsx`), `Requests.tsx`,
  `OneRequest.tsx`, `NewRequest.tsx`, `requestSearch.ts`, `walkInForm.ts`, `walkInSlip.tsx`, `staff/labWalkIns.ts`, `staff/api.ts`, the browser's list
  of routes (`packages/contracts`), `docs/POINT_OF_CARE_SPEC.md`, the stand-in server.
- **Tests:** `CorrectDetails.test.tsx` (new). Made-up people only.

## 2027-01-01: The Audit trail names what was opened from an outreach

- **"Opened what was recorded at an outreach"** for a record of that kind, or "Tried to open…" where it was refused. Without words of its own it
  would have read as the health information that a patient entered. The server doesn't write this kind of entry yet.
- **Code:** `audit/actionLabels.ts`, `actionLabels.spec-tables.md`. **Tests:** `auditRow.test.ts`.

## 2027-01-01: Whose sample is it? (demo facilities only)

- **"Whose sample is it?"** where a sample of a request may be someone else's. It opens by itself when a sample is marked as no good for that
  reason, and from the request, each of its tests, its results and the list of calls. Until it is answered nothing of the request is given out,
  and it can be left open.
- **No, it is theirs:** with how they know. **Yes, it could be:** the other requests it could belong to are found by number, phone number or name, and
  ticked. Nothing of those is given out either until it is settled there too, and the page leads to each of them.
- **On a request that another one named,** "yes" isn't saved: the page says to mark its samples as no good, or to take new ones, and leads to the tests.
- **Which sample it is about:** the one in doubt, never one that was taken since. With "yes", other tests from the same tube are to be marked first, and
  the page names what is no longer held before it saves, and again after.
- **After it is saved** the page says which new samples are still to be taken, and which samples of the same request to look at too.
- **After a lost answer** the same press can't save twice, and the answer can't be changed until it is known. If a colleague answered first, or the
  samples changed while the page was open, nothing is saved and the page says so, also which ticked requests are not held.
- **The age of today** is shown where only an age was typed, and who may take a result goes by it. The box where details are corrected keeps what was
  said, with the day it was said.
- **From the calls** Back leads to the calls again. Who can't settle it is sent to a colleague.
- **Ticked requests stay** while another is searched for; one unticked by mistake stays until the next search.
- **Order:** after correcting the details. The laboratory's server doesn't have this route yet. Real facilities see none of it.
- **Code:** `laboratory/WhoseSample.tsx`, `PickRequests.tsx`, `MaySwapped.tsx`, `requestFinder.ts` (new; the last was part of `Requests.tsx`), `Requests.tsx`,
  `OneRequest.tsx`, `LabRequest.tsx`, `TakeSample.tsx`, `SampleNoGood.tsx`, `Results.tsx`, `CallPage.tsx`, `CallsCard.tsx`, `calls.ts`, `handOver.ts`, `walkInRow.ts`,
  `requestSearch.ts`, `CorrectDetails.tsx`, `correctDetails.ts`, `personFields.tsx`, `staff/labWalkIns.ts`, `staff/api.ts`, the browser's list of routes (`packages/contracts`), `docs/POINT_OF_CARE_SPEC.md`, the stand-in server.
- **Tests:** `WhoseSample.test.tsx` (new), `TakeSample.test.tsx`, `GiveResult.test.tsx`, `LabCalls.test.tsx`, `CorrectDetails.test.tsx`, `Requests.test.tsx`. Made-up people only.

## 2027-01-01: Does this result need a doctor now? (demo facilities only)

- **Before a walk-in's result is checked** the page asks "Does this result need a doctor now?", each time, with nothing chosen. "Yes" makes it critical:
  the page says to release it now and that somebody must be called. At a one-person laboratory it is asked with the same press.
- **"No" doesn't take a critical flag away,** and the page says how a wrong flag is put right.
- **Who was looked at** stands above the question as the window opened. Where the details were corrected since, nothing is checked, and they are read
  again first.
- **A result nobody had checked** is asked about in the same way before it is withdrawn. After "Yes", or where somebody had said so at its check,
  the first thing to do is to phone the patient, as for a critical flag.
- **The answer belongs to the value that was looked at.** If the result changed meanwhile, it is asked again, and the answer can't be changed while it
  is being saved. After a lost answer the page keeps saying that somebody must be called until the work list says so too.
- **Where the sample may be someone else's,** a checked critical result says to settle that first, and not to release it.
- **After a withdrawal with no answer,** where the result is another value by now, the page says that it changed and was not withdrawn, in place of "Press
  again". This is the one thing that changes at a hospital too.
- **Why a step can't be done** is said in words of its own where the sample was replaced, the test ended, sex or age changed, or the sample may be
  someone else's.
- **Order:** after the calls. The laboratory's server doesn't take the answer yet. Nothing changes for a hospital's orders or at real facilities.
- **Code:** `laboratory/NeedsDoctor.tsx` (new), `labSteps.tsx`, `LabRequest.tsx`, `WithdrawResult.tsx`, `Tick.tsx`, `staff/labWithdrawal.ts`,
  `staff/api.ts`, `docs/POINT_OF_CARE_SPEC.md`, the stand-in server.
- **Tests:** `NeedsDoctor.test.tsx` (new), `LabWithdraw.test.tsx`, `onePersonLabApi.test.ts`, `labWithdrawApi.test.ts`. Made-up people only.

## 2027-01-01: What a doctor reads when a pharmacy reverses a dispensing

- **The words:** "{pharmacy} reversed this dispensing on {day}. The patient may have taken some of it: ask them, and contact {pharmacy} before
  you prescribe it again." Before, it said that the patient may not have the medicine, which could be read as "prescribe it again".
- **Without a day or a name** the sentence still reads well. "Taken back" is "reversed" in the lines beside it too, as in the order's details.
- **Only words,** for a prescription sent to another facility's pharmacy. No server change.
- **Code:** `staff/orderRoutes.ts`. **Tests:** `orderRoutes.test.ts`, `PrescriptionRoute.test.tsx`, `consult-orders.test.tsx`. Made-up people only.

## 2027-01-01: The focus comes into view when the page gets shorter just after

- **Safari scrolls a moment after the focus has moved,** and gave that up when the page got shorter in that moment. On a small phone, after a result was
  withdrawn, the screen stayed at the end of the page, and "What to do now" was above it. What is still off the screen once the focus has moved is
  brought to its middle at once. Nothing moves where it can be seen already, where a page asks for no scrolling, or for what has the focus already:
  the person may have scrolled on since.
- **Code:** `focusInView.ts`. **Tests:** `focusInView.test.ts`.

## 2027-01-01: A NIN that is on a Health ID written differently

- **At the registration desk and at a pharmacy's counter:** where the server says that a Health ID has this NIN with another name or date of birth,
  the page says so: "If it is the same person, type the name and date of birth as they are on the Health ID. If it is someone else, stop and
  tell an approver." Before, the desk would have read only that the NIN couldn't be checked, and the counter that somebody may have changed
  something. Nothing of what is on the Health ID is shown.
- **At the counter** the rest of the form stays as the name and the date of birth are typed, until another NIN is typed.
- **For now:** the page where the desk looks at both and says whether it is the same person comes with the server's part.
- **Order:** before the server starts to answer so. Until then nothing changes.
- **Code:** `staff/registrationFlow.ts`, `pharmacy/newHealthId.tsx`. **Tests:** `ninCheckWire.test.ts`, `RegistrationNinCheck.test.tsx`, `HealthIdForSale.test.tsx`. Made-up people only.

## 2027-01-01: Wrong person (demo facilities only)

- **"Wrong person"** where the whole request was made for somebody else than the person who was here. All of its tests are ended in one press, and the
  results that are there are taken back. It says first what happens to each test, and that a mistake in the name or the age is corrected instead.
- **Where it is found:** on the request, where its details are corrected, where whose sample it is is asked about a request that another one named, and
  where a result is withdrawn because it is another person's.
- **A result nobody had checked** is shown, with "Does this result need a doctor now?". After "Yes", or where a checker had said so, the first thing to
  do is to find out whose sample it was and to phone that patient's clinician, or the patient.
- **A result that can't be shown** is asked about too, and what to do about it is said all the same. Once it can be shown, it is looked at before anything is sent.
- **A "Yes" about a result that a colleague took back first** is never lost: the page says that it may not be saved, and whom to phone.
- **If the request changed while the page was open,** nothing is saved, and it is shown as it is now: its details, its tests, their samples and results.
- **After it is saved** the page says what was ended and taken back, what stays on the bill, what money to give back, and what to do now: whose sample it
  is, whom to phone, and the new request for the right person.
- **After a lost answer** the same press can't end it twice, and nothing can be changed until it is known.
- **Who can:** who makes requests and may take results back. Everybody else is sent to a colleague.
- **Order:** after the checker's question. The laboratory's server doesn't have this route yet. Real facilities see none of it.
- **Code:** `laboratory/WrongPerson.tsx`, `WrongPersonLink.tsx` (new), `Requests.tsx`, `OneRequest.tsx`, `CorrectDetails.tsx`, `WhoseSample.tsx`,
  `LabRequest.tsx`, `WithdrawResult.tsx`, `labRecord.ts`, `requestSearch.ts`, `staff/labWalkIns.ts`, `staff/api.ts`, the browser's list of routes
  (`packages/contracts`), `docs/POINT_OF_CARE_SPEC.md`, the stand-in server.
- **Tests:** `WrongPerson.test.tsx` (new), `CorrectDetails.test.tsx`, `WhoseSample.test.tsx`, `NeedsDoctor.test.tsx`. Made-up people only.

## 2027-01-02: laboratory, four sentences after the clinical read of "Wrong person"

- **When nobody can tell whose sample it was,** and the result needs a doctor now (answered "Yes", marked so at the check, or flagged critical as it stands or as it was
  released), the page says whom to phone: the person named on the request, or the adult named for a child, without giving the result. It also says so where a
  colleague ended the request first and that "Yes" may not be saved. It doesn't where only an earlier version was critical: nobody is sent to a hospital for a value that was corrected.
- **A result that can't be shown:** "If you can't see it, answer Yes." stands at the question, on this page and where one result is withdrawn. Not while an
  answer is sent again after a press that got none.
- **Where one result is withdrawn because it belongs to another person,** the window also says what to choose if only this result is on the wrong request.
  That reason can now mean another person's result, so at the laboratory's counter its steps say what to do then: find that person, and, if it was released,
  phone the clinical lead and the data protection officer.
- **What to do after the whole request is ended** no longer says "Make sure the right person gets their result", which could be read as "hand them this
  paper". The rest of that sentence stays. Where one result is withdrawn it stands as it was.
- **Order:** any. Real facilities see none of it.
- **Code:** `laboratory/WrongPerson.tsx`, `WithdrawResult.tsx`, `NeedsDoctor.tsx`. **Tests:** `WrongPerson.test.tsx`, `NeedsDoctor.test.tsx`, `LabWithdraw.test.tsx`.

## 2027-01-02: the API page says "Request access"

- **The Health ID API isn't open yet,** so the website no longer says that software can connect today: "Coming soon" stands wherever the API is named, and its
  page, the navigation there and its price ask for "Request access" (owner's decision).
- **"Request access" opens the same request form** with the API chosen and its own words. It promises no demo.
- **When the API opens:** put the words back in `apps/public-web/content/` and `API_REQUEST_CTA` in `content/site.ts`.
- **Code:** `apps/public-web`: `content/*`, `app/products/[slug]/page.tsx`, `DemoDialog.tsx`, `SiteNav.tsx`, `Pricing.tsx`. **Tests:** `DemoDialog.test.tsx`,
  `OutreachSignUpAction.test.tsx`, `Pricing.test.tsx`.

## 2027-01-02: a child's vital signs are marked by limits for their age

- **High, Low and Critical go by the patient's age when the reading was taken,** from birth to the 18th birthday: breathing, pulse, blood pressure,
  temperature and SpO₂. The clinical lead agreed to the chart. Until now only the temperature and SpO₂ were marked for a child, at an adult's limits.
- **What staff will notice most:** a child's temperature is High from 37.5 °C and Low below 36.0 °C. It was 38.0 and 35.5 °C.
- **The page says it:** "High, Low and Critical go by limits for a child's age, not an adult's. Low diastolic pressure isn't marked, nor high blood pressure
  under 1 year, and the BMI isn't worked out." Help and the page's guide say that the marks go by the age, and that the page says which values of a child have none.
- **An estimated age under 2 years** is too rough for these limits: only temperature (38.0 and 35.5 °C) and SpO₂ are marked, and the page says so.
  Its years are counted by the calendar, as before: someone put down as 1 is 2 from January on.
- **No date of birth:** the sentence no longer says that the temperature's marks hold for a child too, as a child's limits are others now. SpO₂'s are the same.
- **A reading timed before the date of birth,** as from a computer whose clock is a day behind, goes by today's age and has its marks.
- **Unchanged:** an adult's marks, and those of a patient whose age isn't known. Nothing that is saved changes: the marks are worked out as the page is shown.
  Outreach health checks have their own limits, which stay.
- **Every limit was compared with the signed chart by a script,** for each measure and each month of age: all equal.
- **Code:** `triage/childRanges.ts` (`CHILD_RANGES_SIGNED`; null switches it off again). **Tests:** `vital-ranges.test.ts`, `vital-ranges-by-age.test.tsx`,
  `triage.test.tsx`, `consult-vitals.test.tsx`, `chart-summary.test.tsx`, `HelpPage.test.tsx`.
- **Order:** any.

## 2027-01-02: a side drawer with something typed in it asks before it closes

- **One press of Escape closed the drawer and took a whole consultation note away.** Now the drawer asks "Close without saving?", with "Keep writing" and
  "Close without saving": on Escape, Close, a press beside it, the browser's Back and a link in it. Each answer is for that time alone.
- **It closes at once as before** with nothing typed, after a save or once an access request is sent, when what was typed was taken out again, and where the
  drawer only finds a patient. A word added by a button, a tick, an item chosen for stock or a paper prescription and a date typed in part (where the browser
  tells of it) count as typed; a search box doesn't.
- **While it is being saved or sent** it asks too, also where nothing was typed: it may still go through, so check before doing it again. Once the answer is
  there, the question goes by itself. What is typed while a request is being sent still counts afterwards.
- **Not in it:** the same forms opened as a page of their own (by their address or after a refresh) don't ask yet when they are left, and a refresh or a closed
  tab doesn't ask either. Nor does what is typed while a form is being saved that closes once it is saved, or the buttons inside a record that put one form in the place of another.
- **Code:** `ehr-blue/frame/typedIn.tsx` (new), `routeDrawer.tsx`, `departments/parts/askBeforeLeaving.ts`, `RequestAccess.tsx`, `ReceiveStock.tsx`,
  `PaperPrescription.tsx`. **Tests:** `frame/DrawerAsksFirst.test.tsx` (new), `consent.test.tsx`, `PharmacyCounterBilling.test.tsx`.
- **Order:** any. Nothing is sent or kept that wasn't before.

## 2027-01-02: the staff's record chat can cite an allergy saved in the chart

- The page refused an answer that cites a kind of record it doesn't know. It now takes the kind `allergy` and writes "Allergy in the chart" beside it. A kind
  nobody named still refuses the answer.
- **"Which records can I ask about?"** says to staff: "Always check allergies in the chart as well: an answer includes one saved there only if its references list
  it." That is true before the server reads these allergies, and after.
- **Order:** this page first, then the server that reads them.
- **Code:** `packages/contracts/src/stagingChat.ts`, `ChatSource.tsx`, `routes/StagingChat.tsx`. **Tests:** `patient-evidence-chat.test.ts`, `StagingChat.test.tsx`.

## 2027-01-02: under 18, the laboratory's counter goes by the kind of test

- **Under 18 an everyday result goes on paper to the parent or guardian, as before. Any other isn't given out at the counter:** HIV, syphilis, hepatitis, other
  infections passed on by sex, pregnancy, genotype, and every test the page's list of everyday ones doesn't know. The page says "Not given out here for somebody
  under 18. Send it to the doctor who asked for the test.", or "Ask the clinical lead." where no doctor asked or the doctor isn't to be told. There is nothing to
  print or share then.
- **One result on each paper under 18:** what another result says only its own page shows. The request's page says "Under 18: open it to see whether it can be given
  out here." instead of "Ready to give out."
- **One list:** `asFile.ts`, which already keeps these tests off the file. An everyday test counts as private too where its result names something private, or
  where the server calls it private or sensitive. A blood count in its usual words ("MCH 28 pg, normocytic", "Hb 11.2 (normal)") stays an everyday one.
- **More everyday tests,** from the clinical reader's list: sodium, potassium, chloride, bicarbonate, calcium, the single liver tests, cholesterol and the other lipids,
  neutrophils, lymphocytes, MCV, red cell count, CRP, blood group, microscopy and culture of urine and stool; and "(random)", "(RDT)", "(film)", "routine",
  "(total)" beside a name. An adult's may leave as a file too, as there is one list.
- **More that counts as private:** a genotype in capitals anywhere ("O positive, AS"), or alone on its line; the germs of infections passed on by sex; short names for
  an HIV, syphilis or pregnancy test.
- **A result that needs a doctor now** is handed over as before where the page only doesn't know the test: "on paper, and call their parent or guardian". One known
  to be private isn't: the page shows the call there is to make about it. The server's own reasons against giving a result out stay as they are.
- **With "Send it to the doctor" stand the doctor's name and phone,** and "Phone them to agree how they get it on paper. Don't say the result by phone."
- **The paper of somebody under 18** leaves out the medicines, "Pregnant" and the last period, as a file does for everybody.
- **Somebody whose age nobody knows,** with an adult named for them, counts as under 18 here.
- **"Wrong person":** a result that the server says was marked as needing a doctor now (`critical`) is treated like a "Yes" given on the page; of a corrected one
  the page says "This result needed a doctor now." Where the server doesn't say it, all is as before.
- **Code:** `laboratory/asFile.ts`, `handOver.ts` (`whyNotHere`), `GiveResult.tsx`, `handOverPaper.tsx`, `Results.tsx`, `OneRequest.tsx`, `WrongPerson.tsx`, `staff/labWalkIns.ts`. **Tests:** `GiveResult`,
  `Requests` and `WrongPerson`.
- **Order:** any. Only the demo laboratories have these pages today.

## 2027-01-02: the whole site by keyboard and by ear, part 1: what every page shares

A walk through the site as somebody who can't use a mouse or can't see the screen: sign-up, sign-in, the card, sharing, booking, the front desk, the
clinician's pages, the pharmacy, the laboratory and the cash desk. This part is what all pages share. The single pages follow.

- **The keyboard's place is kept.** A control that went away, or was switched off while an answer was awaited, left the keyboard on nothing: a screen
  reader said nothing, and the next Tab often started at the top of the page. Now the keyboard is put back on the button once it is on again; where a dialog, a
  drawer or a message closed, on what was used before it, also if the page was drawn anew; where a row of a long list went, on the next row; else on the
  heading above. Never behind a dialog that is still open, and never in a box that is only alike. An Enter pressed twice, or held, does nothing more there. The
  screen stays where somebody went on reading, and a phone's keyboard stays down. Where a page moves the keyboard itself, that stays as it was.
- **Option and Tab stays in a dialog.** In Safari that is the usual way to reach buttons; it left the dialog for the page behind it.
- **A slow answer is said.** After a second and a half a screen reader hears what the button says by then ("Signing in…"), until the answer is there.
- **A dialog says what will happen as it opens:** whom or what it is about, what is done, and whether it can be undone. Before, only its title and "Close" were heard.
- **The same message again is said again.** Before, a second "Couldn't save" was silent. A message also stays while the keyboard is in it.
- **Windows high contrast:** boxes, buttons and dialogs have an edge, the keyboard's ring is seen, and what is chosen looks chosen.
- **Code:** `keyboardPlace.ts` (new), `pageFocus.ts`, `main.tsx`, `index.css`, `kasuwa/interactive.tsx`, `parts.tsx`, `toast.tsx`; "Ended…" messages in
  `Pharmacy.tsx` and `IncomingOrders.tsx`. **Tests:** `keyboardPlace.test.ts` (new), `kasuwa/SaidAloud.test.tsx` (new), `DialogFocus.test.tsx` and the pages' own.
- **Order:** any. Nothing is sent or kept that wasn't before.

## 2027-01-02: the whole site by keyboard and by ear: the front desk and the clinician's pages

From the same walk as parts 1 and 2. What was wrong on single pages:

- **The keyboard lands where the next step is.** After a Health ID that isn't found, has no access or couldn't be read, on that answer; after "Show more" and
  "Load more", on the first one added; after "Cancel" in a form that opens in place, on the button that opened it; after a saved diagnosis, a corrected vital
  sign or a marked allergy, beside what is said about it. Whoever went on to another box meanwhile stays there, the page doesn't move, and the answer is said.
- **What a list gives is said:** how many appointments, orders, requests or patients were found, also none. It is said once the typing pauses, not at each letter.
- **A refusal stands where the button was pressed:** closing an access request, checking somebody in from the waiting list, the statements of an in-person check.
  Before, it was at the top of the page, often out of sight.
- **Vital signs:** a box's mark (High, Critical and so on) is tied to its box and said when the box is left, once.
- **Results:** a line says what came ("2 released results for … Possibly critical: 1."). On the screen "critical candidate" is now "Possibly critical", as on the
  laboratory's pages and on paper.
- **Waiting list:** the buttons on a patient's card name the patient.
- **Facility menu, top search and sign-in:** the question "Switch to …?" and a refused switch get the keyboard; the search says how many pages it found; after a
  refused password the keyboard is in the password box.
- **Large text:** the Health ID box keeps room for its letters; the button goes under it.
- **Code:** `PatientsWorkspace`, `NameSearch`, `AllergiesCard`, `OrderedByMe`, `Results`, `Diagnoses`, `Vitals`, `VitalsForm`, `ConsentWorkspace`,
  `EmergencySearch`, `Appointments`, `AppointmentDetail`, `NewAppointment`, `WaitingList`, `InPersonCheck`, `BlueFrame`, `BlueSignIn`, `pausedWords.ts` (new). **Tests:**
  beside each.
- **Order:** any. Nothing is sent or kept that wasn't before.

## 2027-01-02: the whole site by keyboard and by ear: sign-in, sign-up and the patient's pages

From the same walk as parts 1 and 2. What was wrong on single pages:

- **Sign-in, sign-up and reset:** the card stays inside the screen on small phones and with large text. In the list of hospitals, the one the arrow keys are on is
  brought into view.
- **Sign-up with a NIN:** a NIN that is too short, a missing birth date or gender, a short password, a contact already used and a wrong code are said once, right under
  the field. What was missing or too short goes as soon as it is put right, and "Sign up without a NIN", once offered, stays meanwhile. The button is no longer off
  without a word.
- **Codes:** a wrong code is read with each of the six boxes, and the sign-up says when a new code can be asked for.
- **Reset (patients, staff, admin):** a short new password sent with Enter is said at once, also after another one was refused.
- **My appointments:** "Show more" by keyboard goes on to the first new appointment; by finger or mouse the page stays where the person reads. How many came is said.
- **Share your records:** what has the keyboard is never under the held buttons; with large text or on a low screen they go by with the page.
- **Record chat:** after Send, "Ask again" and "Try loading it again" by keyboard the focus goes on to the question box, unless the person went on to something else. The
  source panel keeps the keyboard, closes with Escape, and leaves the keys to a dialog open over it.
- **Add a record:** which file was added or removed is said, and how many are left. After "Remove" the keyboard goes to the next file, or to "Upload a file".
- **Phone menu and buttons:** with large text, names, the email and the words on buttons go on to the next line instead of being cut. At 320 px the person's card in the
  menu is taller for the same reason.
- **Names:** the Health ID card's button says what it shows next, without "pressed"; the logo's link and the staff bell hold the words that are shown; the tab of My
  appointments has its own name.
- **Code:** `Enrollment`, `enrollment/` (`NinStep`, `PasswordStep`, `ContactStep`, `ContactCodeStep`, `HolderCodeStep`, `HospitalPicker`, `Signup`), `Recovery`,
  `WorkEmailRecovery`, `MyAppointments`, `ShareRecords`, `PatientRecordChat`, `ChatSourceDrawer`, `AddRecord`, `HealthIdCard`, `AppShell`, `ui.tsx`, `actionFocus.ts`,
  `authLayout.css`, `index.css`. **Tests:** beside each.
- **Order:** any. Nothing is sent or kept that wasn't before.

## 2027-01-02: the keyboard keeps its place on lists

Follows the keyboard helper of 2 January (#532).

- **A list that one key changes doesn't get the keyboard back where a key was pressed while it was away.** The keyboard goes on the heading above instead. On
  the way back, that key would have chosen another answer, and a value that fits both units could be saved with the wrong one. Such a list is a `select`, a
  radio button, a range, and by role a listbox, option, spinbutton, radio, tab, slider, switch or menuitemradio. A box that is typed into is none of them, and
  nor is a combobox. Only a key that could choose an answer counts: Escape, F5 and the like cost nobody their place.
- **A key that comes within half a second** after the keyboard was put back on such a list does nothing, as Enter already did. A key held down after that is
  somebody walking the list, and it works as always.
- **Unchanged:** a button, a box and anything else keep the keyboard as before, and what is typed in a box is seen.
- **Code:** `keyboardPlace.ts`. **Tests:** `keyboardPlace.test.ts`.
- **Order:** any. Nothing is sent or kept.

## 2027-01-02: the whole site by keyboard and by ear: the cash desk, the pharmacy and the laboratory's lists

From the same walk as parts 1 and 2. What was wrong on single pages:

- **Staff pages:** short notes such as "Payment setup saved", "Price saved", "Payment cancelled" and "Handed over" are shown and read out. What the page or the drawer
  says already isn't said a second time.
- **Payments:** each bill's buttons carry the bill's name and number for a screen reader ("Open bill: Ada Okafor, B-000412"); nothing changes to the eye. After a payment
  is cancelled the keyboard goes on from "On this bill"; while the question is open it stays inside it, also when the save is refused or its answer is lost.
- **Take payment, Payment setup, End of day:** the ways to pay, where people pay, who closes the day and the tills are one Tab stop each, and the arrow keys, Home and End
  move the choice. A wrong amount when a till is opened takes the keyboard to its box.
- **Payment setup:** a save that can't go takes the keyboard to the first wrong part. Once saved it goes to the page's title, but whoever typed or pressed something
  meanwhile stays there and keeps what they entered. An HMO or till added, taken off or already in the list is said. The steps are headings under the page's title.
- **Searches** on Sales, Stock, Products and prices, Payments, Prescriptions, Sell, the laboratory's Results and its Work list say how many were found, or that nothing
  matches, a moment after the typing ends.
- **Sell:** Enter answers a search in the same words, and once. "See basket" takes the keyboard to the basket.
- **Prescriptions:** going back from one puts the keyboard on its card. Cards are named by what is read on them. A sale handed over goes on from the sale's title.
- **Code:** `EhrBlueApp`; `commerce/` (`BillActions`, `EndOfDay`, `PaymentSetup`, `Payments`, `PriceList`, `TakePayment`); `laboratory/` (`Laboratory`, `Results`);
  `pharmacy/` (`Pharmacy`, `PharmacyQueue`, `Sales`, `Sell`, `Stock`, `saleAfter`, `walkIn`); `kasuwa/` (`interactive`, `parts`, `toast`, `useRadioKeys`);
  `staff/focus.ts`. **Tests:** beside each.
- **Order:** any. Nothing is sent or kept that wasn't before.

## 2027-01-02: Health information asks before an old allergy is taken out

From the owner's answer of 2 January (Q381).

- **Who it is for:** a patient with details from their old Health ID account who hasn't saved Health information yet. The form starts from the old answers, and the
  first save ends the old list.
- **What changes:** where the old answer names an allergy and the box is empty at the save, the page asks "Save that you have none?" and shows what the old list
  says. "Yes, I have none" saves; "Go back" goes to the box. Until now it asked that only for an old answer too long for the box.
- **Not asked** where anything else stands in the box, where the old answer says that there is none ("None", "NKDA" and the like), or once Health information was saved.
- **The question is read out as it opens,** with the old answer and what the save does. The page asks of as much as the Health ID card shows as an allergy.
- **Code:** `routes/HealthInformation.tsx`. **Tests:** `CardHealthDetails`, `HealthInformation`.
- **Order:** any. Nothing else is sent or kept than before.

## 2027-01-02: under 18, who hears a private result on the phone

- **"Call", for somebody under 18 whose test is known to be private** (by its name, by what the result says, or by the server): the parent or guardian hears
  that one of the tests needs a doctor now, to take the child to the nearest hospital emergency department, and that the doctor there can call the
  laboratory. A young person who came alone hears the same about "your tests". The page shows no value then, asks for no "Said the result" and no "They read
  it back", and says to staff "Don’t say the test or the result.", by phone and in person. The value goes to the doctor on the paper alone, by phone too, and is
  read back. A hospital's doctor who rings may hear the test's name, not the value. An everyday test, or one the page only doesn't know, is called about as before.
  While its result is on its way, or can't be read, the adult hears only to go to the hospital. Somebody of an age nobody knows who came without an adult counts as
  under 18.
- **The server's word comes first.** It will send `valueFor` with each call and each test: `them`, `in_person` or `doctor`. Until then the page decides by its own
  reading, and by what the request says of the test. If the server wants the result said all the same, the page says that the call can't be saved here yet, and
  still not to say the result. If the server refuses a result that was said, the page says so, takes the result away at once and keeps it away, a newer version of
  the same test included, and has them look again. Several tests are one call: what is kept of one of them is kept of all.
- **While the result can't be read the call can still be saved,** as one where nothing of it was said. Where the server asks for it to be said all the same,
  what the page says about that goes as soon as the result is there and is for them.
- **The doctor on the paper isn't offered where the patient, or the adult, said that they aren't to be told.** That holds at any age.
- **Before the sample is taken,** a new request for somebody under 18 names such tests above the questions, with what to say first: "This result goes to the
  doctor who asked for it, not to you." Without a paper, or where the doctor may not be told: "Ask the clinical lead." Where another sentence is said
  because of an answer, they are asked again whether they agree.
- **A genotype with something between its letters** ("O positive, A S", "A - S") is known as one, where the line ends after it, or a mark, or a word in small
  letters, with or without a capital ("A S repeat sample", "A S Repeat"): "Bottle A S. aureus", "A S T 450", a row of "S S R S"
  and "S. C Reactive protein" are none. Three more everyday names, also as "&", "FBC" and in the singular: "Blood group and Rhesus", "Full blood count with
  differential", "Blood film for malaria parasites".
- **Code:** `laboratory/calls.ts` (`valueFor`, `toHospital`), `CallPage.tsx`, `personFields.tsx`, `walkInForm.ts`, `asFile.ts`, `handOver.ts`, `stage.ts` (`isChild`),
  `staff/labWalkIns.ts`, the stand-in server. **Tests:** `LabCalls`, `NewRequest`, `GiveResult`.
- **Order:** any. Only the demo laboratories have these pages today. The words for calls wait for the clinical lead.

## 2027-01-02: the whole site by keyboard and by ear: the front desk and the clinician's pages

From the same walk as parts 1 and 2. What was wrong on single pages:

- **The keyboard lands where the next step is.** After a Health ID that isn't found, has no access or couldn't be read, on that answer; after "Show more" and
  "Load more", on the first one added; after "Cancel" in a form that opens in place, on the button that opened it; after a saved diagnosis, a corrected vital
  sign or a marked allergy, beside what is said about it. Whoever went on to another box meanwhile stays there, the page doesn't move, and the answer is said.
- **What a list gives is said:** how many appointments, orders, requests or patients were found, also none. It is said once the typing pauses, not at each letter.
- **A refusal stands where the button was pressed:** closing an access request, checking somebody in from the waiting list, the statements of an in-person check.
  Before, it was at the top of the page, often out of sight.
- **Vital signs:** a box's mark (High, Critical and so on) is tied to its box and said when the box is left, once.
- **Results:** a line says what came ("2 released results for … Possibly critical: 1."). On the screen "critical candidate" is now "Possibly critical", as on the
  laboratory's pages and on paper.
- **Waiting list:** the buttons on a patient's card name the patient.
- **Facility menu, top search and sign-in:** the question "Switch to …?" and a refused switch get the keyboard; the search says how many pages it found; after a
  refused password the keyboard is in the password box.
- **Large text:** the Health ID box keeps room for its letters; the button goes under it.
- **Code:** `PatientsWorkspace`, `NameSearch`, `AllergiesCard`, `OrderedByMe`, `Results`, `Diagnoses`, `Vitals`, `VitalsForm`, `ConsentWorkspace`,
  `EmergencySearch`, `Appointments`, `AppointmentDetail`, `NewAppointment`, `WaitingList`, `InPersonCheck`, `BlueFrame`, `BlueSignIn`, `pausedWords.ts` (new). **Tests:**
  beside each.
- **Order:** any. Nothing is sent or kept that wasn't before.

## 2027-01-02: the whole site by keyboard and by ear: sign-in, sign-up and the patient's pages

From the same walk as parts 1 and 2. What was wrong on single pages:

- **Sign-in, sign-up and reset:** the card stays inside the screen on small phones and with large text. In the list of hospitals, the one the arrow keys are on is
  brought into view.
- **Sign-up with a NIN:** a NIN that is too short, a missing birth date or gender, a short password, a contact already used and a wrong code are said once, right under
  the field. What was missing or too short goes as soon as it is put right, and "Sign up without a NIN", once offered, stays meanwhile. The button is no longer off
  without a word.
- **Codes:** a wrong code is read with each of the six boxes, and the sign-up says when a new code can be asked for.
- **Reset (patients, staff, admin):** a short new password sent with Enter is said at once, also after another one was refused.
- **My appointments:** "Show more" by keyboard goes on to the first new appointment; by finger or mouse the page stays where the person reads. How many came is said.
- **Share your records:** what has the keyboard is never under the held buttons; with large text or on a low screen they go by with the page.
- **Record chat:** after Send, "Ask again" and "Try loading it again" by keyboard the focus goes on to the question box, unless the person went on to something else. The
  source panel keeps the keyboard, closes with Escape, and leaves the keys to a dialog open over it.
- **Add a record:** which file was added or removed is said, and how many are left. After "Remove" the keyboard goes to the next file, or to "Upload a file".
- **Phone menu and buttons:** with large text, names, the email and the words on buttons go on to the next line instead of being cut. At 320 px the person's card in the
  menu is taller for the same reason.
- **Names:** the Health ID card's button says what it shows next, without "pressed"; the logo's link and the staff bell hold the words that are shown; the tab of My
  appointments has its own name.
- **Code:** `Enrollment`, `enrollment/` (`NinStep`, `PasswordStep`, `ContactStep`, `ContactCodeStep`, `HolderCodeStep`, `HospitalPicker`, `Signup`), `Recovery`,
  `WorkEmailRecovery`, `MyAppointments`, `ShareRecords`, `PatientRecordChat`, `ChatSourceDrawer`, `AddRecord`, `HealthIdCard`, `AppShell`, `ui.tsx`, `actionFocus.ts`,
  `authLayout.css`, `index.css`. **Tests:** beside each.
- **Order:** any. Nothing is sent or kept that wasn't before.

## 2027-01-02: the keyboard keeps its place on lists

Follows the keyboard helper of 2 January (#532).

- **A list that one key changes doesn't get the keyboard back where a key was pressed while it was away.** The keyboard goes on the heading above instead. On
  the way back, that key would have chosen another answer, and a value that fits both units could be saved with the wrong one. Such a list is a `select`, a
  radio button, a range, and by role a listbox, option, spinbutton, radio, tab, slider, switch or menuitemradio. A box that is typed into is none of them, and
  nor is a combobox. Only a key that could choose an answer counts: Escape, F5 and the like cost nobody their place.
- **A key that comes within half a second** after the keyboard was put back on such a list does nothing, as Enter already did. A key held down after that is
  somebody walking the list, and it works as always.
- **Unchanged:** a button, a box and anything else keep the keyboard as before, and what is typed in a box is seen.
- **Code:** `keyboardPlace.ts`. **Tests:** `keyboardPlace.test.ts`.
- **Order:** any. Nothing is sent or kept.

## 2027-01-02: the whole site by keyboard and by ear: the cash desk, the pharmacy and the laboratory's lists

From the same walk as parts 1 and 2. What was wrong on single pages:

- **Staff pages:** short notes such as "Payment setup saved", "Price saved", "Payment cancelled" and "Handed over" are shown and read out. What the page or the drawer
  says already isn't said a second time.
- **Payments:** each bill's buttons carry the bill's name and number for a screen reader ("Open bill: Ada Okafor, B-000412"); nothing changes to the eye. After a payment
  is cancelled the keyboard goes on from "On this bill"; while the question is open it stays inside it, also when the save is refused or its answer is lost.
- **Take payment, Payment setup, End of day:** the ways to pay, where people pay, who closes the day and the tills are one Tab stop each, and the arrow keys, Home and End
  move the choice. A wrong amount when a till is opened takes the keyboard to its box.
- **Payment setup:** a save that can't go takes the keyboard to the first wrong part. Once saved it goes to the page's title, but whoever typed or pressed something
  meanwhile stays there and keeps what they entered. An HMO or till added, taken off or already in the list is said. The steps are headings under the page's title.
- **Searches** on Sales, Stock, Products and prices, Payments, Prescriptions, Sell, the laboratory's Results and its Work list say how many were found, or that nothing
  matches, a moment after the typing ends.
- **Sell:** Enter answers a search in the same words, and once. "See basket" takes the keyboard to the basket.
- **Prescriptions:** going back from one puts the keyboard on its card. Cards are named by what is read on them. A sale handed over goes on from the sale's title.
- **Code:** `EhrBlueApp`; `commerce/` (`BillActions`, `EndOfDay`, `PaymentSetup`, `Payments`, `PriceList`, `TakePayment`); `laboratory/` (`Laboratory`, `Results`);
  `pharmacy/` (`Pharmacy`, `PharmacyQueue`, `Sales`, `Sell`, `Stock`, `saleAfter`, `walkIn`); `kasuwa/` (`interactive`, `parts`, `toast`, `useRadioKeys`);
  `staff/focus.ts`. **Tests:** beside each.
- **Order:** any. Nothing is sent or kept that wasn't before.

## 2027-01-02: Health information asks before an old allergy is taken out

From the owner's answer of 2 January (Q381).

- **Who it is for:** a patient with details from their old Health ID account who hasn't saved Health information yet. The form starts from the old answers, and the
  first save ends the old list.
- **What changes:** where the old answer names an allergy and the box is empty at the save, the page asks "Save that you have none?" and shows what the old list
  says. "Yes, I have none" saves; "Go back" goes to the box. Until now it asked that only for an old answer too long for the box.
- **Not asked** where anything else stands in the box, where the old answer says that there is none ("None", "NKDA" and the like), or once Health information was saved.
- **The question is read out as it opens,** with the old answer and what the save does. The page asks of as much as the Health ID card shows as an allergy.
- **Code:** `routes/HealthInformation.tsx`. **Tests:** `CardHealthDetails`, `HealthInformation`.
- **Order:** any. Nothing else is sent or kept than before.

## 2027-01-02: under 18, who hears a private result on the phone

- **"Call", for somebody under 18 whose test is known to be private** (by its name, by what the result says, or by the server): the parent or guardian hears
  that one of the tests needs a doctor now, to take the child to the nearest hospital emergency department, and that the doctor there can call the
  laboratory. A young person who came alone hears the same about "your tests". The page shows no value then, asks for no "Said the result" and no "They read
  it back", and says to staff "Don’t say the test or the result.", by phone and in person. The value goes to the doctor on the paper alone, by phone too, and is
  read back. A hospital's doctor who rings may hear the test's name, not the value. An everyday test, or one the page only doesn't know, is called about as before.
  While its result is on its way, or can't be read, the adult hears only to go to the hospital. Somebody of an age nobody knows who came without an adult counts as
  under 18.
- **The server's word comes first.** It will send `valueFor` with each call and each test: `them`, `in_person` or `doctor`. Until then the page decides by its own
  reading, and by what the request says of the test. If the server wants the result said all the same, the page says that the call can't be saved here yet, and
  still not to say the result. If the server refuses a result that was said, the page says so, takes the result away at once and keeps it away, a newer version of
  the same test included, and has them look again. Several tests are one call: what is kept of one of them is kept of all.
- **While the result can't be read the call can still be saved,** as one where nothing of it was said. Where the server asks for it to be said all the same,
  what the page says about that goes as soon as the result is there and is for them.
- **The doctor on the paper isn't offered where the patient, or the adult, said that they aren't to be told.** That holds at any age.
- **Before the sample is taken,** a new request for somebody under 18 names such tests above the questions, with what to say first: "This result goes to the
  doctor who asked for it, not to you." Without a paper, or where the doctor may not be told: "Ask the clinical lead." Where another sentence is said
  because of an answer, they are asked again whether they agree.
- **A genotype with something between its letters** ("O positive, A S", "A - S") is known as one, where the line ends after it, or a mark, or a word in small
  letters, with or without a capital ("A S repeat sample", "A S Repeat"): "Bottle A S. aureus", "A S T 450", a row of "S S R S"
  and "S. C Reactive protein" are none. Three more everyday names, also as "&", "FBC" and in the singular: "Blood group and Rhesus", "Full blood count with
  differential", "Blood film for malaria parasites".
- **Code:** `laboratory/calls.ts` (`valueFor`, `toHospital`), `CallPage.tsx`, `personFields.tsx`, `walkInForm.ts`, `asFile.ts`, `handOver.ts`, `stage.ts` (`isChild`),
  `staff/labWalkIns.ts`, the stand-in server. **Tests:** `LabCalls`, `NewRequest`, `GiveResult`.
- **Order:** any. Only the demo laboratories have these pages today. The words for calls wait for the clinical lead.

## 2027-01-02: the whole site by keyboard and by ear, part 2: nothing covers the box

The second part of the walk (after #532). What has the keyboard is never left under a held bar, and the page moves only where
that helps.

- **Nothing that has the keyboard stays under a bar** (`focusUncovered.ts`): after the browser has scrolled, the page looks at
  what really lies over the two ends of the control and moves by as much, inside a drawer by its own body. On the triage and
  consultation drawers, counted stop by stop at 320 and 390 px, at the usual text size and at twice it, in Chromium and in
  Safari's engine: up to 22 of 52 stops were partly hidden, and none is now.
- **Large text on a phone held upright** (`index.css`, `@media (max-width: 17.4em)`): the held bars would take two thirds of the
  screen, so a form's buttons and the patient's name go by with the page, and a drawer scrolls as a whole, its title and buttons
  too. The rule goes by width, which a phone's keyboard doesn't change: 557 px at twice the usual text, 418 px at one and a half
  times, 278 px at the usual size, so it never switches on at an everyday text size.
- **The page doesn't move for nothing:** not for a control in the held bar itself, not under a mouse pressed in a half visible
  box, and not when somebody comes back to the window. A box pressed with a finger still comes out from under the keyboard.
- **Known limits:** a phone on its side isn't helped; typing doesn't bring a box out (only moving the keyboard there does);
  a 412 px phone at one and a half times the text, with its keyboard up, shows about half of a box.
- **Code:** `focusUncovered.ts`, `index.css`, `kasuwa/interactive.tsx`. **Tests:** `focusUncovered.test.ts` (36),
  `NarrowLayout.test.ts`, `DialogFocus.test.tsx`.
- **Order:** any. Nothing is sent or kept.

## 2027-01-02: eight more allergy names that our wards write

Lane D's later points on health#517, which is live.

- **The front of the Health ID card prints the first allergy** only where it starts with a name the page knows; anything else reads
  "See list", which costs a tap and hides nothing. These eight were missing: crystalline penicillin, IV contrast, cough syrup,
  mag sulph, hydralazine, lamotrigine, TT injection and ATS (anti-tetanus serum).
- **Two medicines** were added by name (hydralazine, lamotrigine) and four short ones as they are written on a chart (ATS, TT,
  sulph, mag). **Four words that may stand before a name** were added too: crystalline, IV, cough and anti. By themselves they
  still say nothing, so "Cough" or "IV" alone is "See list" as before.
- **Code:** `knownAllergies.ts`. **Tests:** `CardHealthDetails`.
- **Order:** any. Nothing is sent or kept, and no words change.

## 2027-01-02: two rows of buttons stack instead of running off the screen

The first of the two larger points the walk left over (the coordinator's list, item 11). It is about the text size somebody sets
in their own browser, not page zoom. `main` already wraps a button's words where its container is narrow (health#542,
`BUTTON_WRAPS` at `@max-[15rem]`); this adds the two rows that are fixed at two across, so the words have somewhere to go.

- **The Health ID card's links** ("Share records", "View profile") wrap to one per row when there is no room for two, each at
  least 8rem wide. Measured in Chromium at the browser's larger text sizes: "View profile" ran 17 px past the right edge at
  320 px and 150%, 129 px at 200%, and 59 px at 390 px and 200%. It now stays inside at every size, and the card no longer makes
  the page wider than the screen.
- **An accepted invitation's "Decline" and "Confirm and share"** do the same, each at least 7rem wide. At 320 px and 200% the
  words ran out of both buttons by 7 px and 12 px; now nothing spills.
- **Nothing changes at the usual text size:** both rows keep the widths they have today at 320 and 390 px, measured.
- **Left for later:** at 320 px and 200% the page is still 59 px wider than the screen, from the row of names at the foot of a
  phone; and most text is still written in pixels, so it doesn't grow with the browser's setting at all.
- **Code:** `routes/HealthIdCard.tsx`, `routes/ShareInvitations.tsx`. **Tests:** `OverviewDashboard`, `AccessSharingLaunch`.
- **Order:** any. Nothing is sent or kept.

## 2027-01-02: the staff record chat says the allergies come with every answer

- hid-system#515 is live: the server now writes the allergies saved in the chart under every answer of the staff record chat, and says so itself where the list is
  empty. Under "Which records can I ask about?" the longer sentence of 1 January becomes Ola's words: "Under an answer from the record Health ID
  writes the allergies saved in the chart. Ask the patient as well."
- **Code:** `routes/StagingChat.tsx`. **Tests:** `StagingChat`.
- **Order:** after hid-system#515, which is live. Before it the sentence would say more than the answers held. Nothing else changes.

## 2027-01-02: the shared text sizes grow with the browser's setting

Area 1 of the large finding from the walk: most of the website's text was written in pixels, so a person who sets a larger
text size in their browser saw no change at all. Pixels don't answer that setting; rem does.

- **The shared parts now size their text in rem:** the design's own text classes (`tokens.css`: display, titles, overline,
  body, caption and the rest), the staff foundation's stylesheet (`ehr.css`), and the shared widgets in `kasuwa/ui.tsx`.
  Each value is the same size it was at the usual setting: 13px is 0.8125rem, 15px is 0.9375rem, and so on.
- **Nothing looks different at the usual text size.** Every box inside `main` on eleven pages, at 390 and at 1280 px, was
  measured on this version against `main`: of 5,518 boxes, 29 differ, and none by more than 1 px, from rounding a rem back
  to pixels.
- **What it gains:** at the browser's doubled text size the share of a page's words that actually grow goes from 0 to 31 %
  up to 56 to 86 %, measured over six patient pages and five staff pages at 390 px.
- **Nothing new runs off the screen:** buttons whose words spill, buttons lying over each other and pages wider than the
  screen were counted in Chromium and in Safari's engine at 150 % and 200 %, at 320 and 390 px: no new one.
- **The line boxes grow with the words.** A size in rem beside a line height in pixels crowds the lines at a large setting,
  so the foundation's nine line heights and the staff stylesheet's seven are in rem too, each the same number of pixels at
  the usual setting. The staff shell's inherited line token keeps its 21 px as `1.3125rem` rather than becoming a plain
  number, so that every row and card it reaches stands exactly as tall as today at the usual setting. Measured at 200 %: no
  line box smaller than its own letters, on eleven pages, as on `main`.
- **Also here:** the staff shell's five text tokens (`--ehr-text-md` and the rest, which the first sweep passed over because
  they are custom properties), four sizes inside a `font:` shorthand (the support chat's answers among them), the notice's
  message, and the support address on Health information, which is one long word and now has to break.
- **Left for later:** the rest of the pages' own text (about 800 places). They follow area by area.
- **Known, and not new:** in Safari 15.4, which has no container queries, the rule that wraps a button's words doesn't run,
  so a long label is cut at 320 px and 200 %. Four are cut today and four with this change; two are the same two.
- **Code:** `packages/ui/src/tokens.css`, `packages/ui/src/ehr/ehr.css`, `kasuwa/ui.tsx`. **Tests:** the EHR foundation's
  checks read the design's sizes back in pixels (`ehrCss.ts`: `drawnAt16`).
- **Order:** any. Nothing is sent or kept.

## 2027-01-02: the patient's pages and the shell grow with the browser's text setting

Area 2 of the large finding from the walk, after area 1 (the shared parts, health#551). Same rule: a size in pixels ignores
the browser's text setting, so the page never grows for the person who asked for bigger words.

- **Written in rem now:** 226 text sizes in the patient's pages, the shell and the staff sign-in and registration screens,
  all 127 in the two stylesheets of those pages, and the record chat's own 47. Each is the size it is today at the usual
  setting.
- **The line boxes and the room kept below go with them:** the two line heights in the patient stylesheet, the space the
  page keeps clear of the bottom menu and of the buttons held above it, and where the sticky bar sits on the menu. These
  all clear things whose height follows the text, so they follow it too.
- **Paper keeps its pixels:** a printed page is measured in real millimetres and doesn't answer a browser setting.
- **Nothing looks different at the usual text size:** every box inside `main` on seven pages is within one pixel of today's,
  32 of 600 differing by exactly 1 px from rounding.
- **Measured at 100, 150 and 200 %** on eleven patient and staff pages at 390 px: no line box smaller than its own
  letters, no text over text, the same buttons with spilling words as today, and no page wider than the screen. The
  sign-in, reset and sign-up screens were measured the same way at 320 and 390 px, in Chromium and in Safari 15.4.
- **The bottom menu leaves the names out where no name fits.** Four names and the ➕ share the width of a phone; at a
  larger text size "Records" is wider than its quarter of the menu and two names ran into each other. Where the screen is
  narrower than sixteen of the person's own text widths (a 320 px phone from about 150 %, a 390 px phone from about 200 %)
  the icons stand alone, and each name is still what a screen reader says. At the usual setting nothing changes.
- **Two pixel floors stay on purpose:** a box an iPhone would zoom must not fall under 16 px, and the room kept below the
  page must not fall under what the Support chat launcher needs, whose height is fixed. Both are written as `max(...)`.
- **Paper keeps its pixels,** the allergies printed under the Health ID card included.
- **Order: after health#551.** On its own, this branch crowds the bottom menu's four labels at 200 % on the staff pages,
  because the staff shell's line token is still in pixels until area 1 is in. With area 1 in, nothing is crowded.
- **Left for later:** area 3, the staff departments' own pages (581 places).
- **Code:** `routes/`, `kasuwa/`, `staff/`, `notificationBadge.tsx`, `index.css`, `authLayout.css`. **Tests:** `SharedStyles`
  (a new whole-file check that neither stylesheet writes a text size or a line box in pixels), `NarrowLayout`, `SignInLaunch`.

## 2027-01-02: the laboratory's counter pages meet the real server, part 1

Lane D's notes on what the real laboratory server answers differently from the stand-in (steps 5 to 8). This is the first
small part: three points that stand on their own. Nothing of it is live yet on the server side.

- **Two refusals the pages had no words for.** Where the phone numbers can't be read at the moment, correcting details now
  says "Phone numbers can't be read now, so nothing was saved. Try again in a moment." The server says it before it looks
  for the key of the press, so nothing was saved and the next press keeps the same one. Where a search by phone can't be
  answered, the page says "Phone numbers can't be searched now. Search by name or number instead."
- **A phone search asks what the server allows:** ten digits or more, or a country code and eight. A number typed with a
  leading 0 is sent with its country code, so the ten are counted on what is sent.
- **An age over 120 years is refused by the server,** so the page says so at 120 rather than letting 130 through.
- **Code:** `laboratory/walkInAnswer.ts`, `requestSearch.ts`, `walkInForm.ts`. **Tests:** `CorrectDetails`, `Requests`,
  `NewRequest`.
- **Order:** any. It only reads what the server already sends.
- **Left for the next parts:** `unreadable` in the read, the answer a critical result needs before the details, the
  field names of the read, `errors[].field` (`catalogueItemIds` and `workItemIds`, not `tests`), and the five minutes a
  typed time may be ahead.

## 2027-01-02: the laboratory's counter pages meet the real server, part 2

Lane D's next two points: what the real server does that the pages described wrongly. The stand-in server is changed with
them, so the demo and the pages agree.

- **After "yes, the sample could be someone else's", the other samples of that request stay held.** The request is named
  as the wrong person (`swap` becomes `named`, not nothing), and each of its samples waits for its own answer. Both
  sentences that said "no longer held" now say "these stay held until each is answered": the one before the save, whose
  heading becomes "Still held once this is saved", and the one after it.
- **Where a request was made for the wrong person, every line comes off the bill,** the ones whose sample was taken as
  well. All four sentences for a test say so now, and the card's "Still on the bill" line is gone, with the field it read
  made optional: an older server still sends it, the real one names nothing there.
- **Code:** `laboratory/WhoseSample.tsx`, `WrongPerson.tsx`, `dev/mock-gateway/routes.mjs`. **Tests:** `WhoseSample`,
  `WrongPerson`.
- **Where the request is named again from elsewhere** the page still says so; where it is named by this very save, it
  doesn't, because that is the answer, not news.
- **Order:** with the server that answers this way. Before it, the pages would say one thing and the server do another.
