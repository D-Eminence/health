# Frontend architecture

This document describes the code in this repository and the `hid-system`
gateway/API, first audited at commit `c4b5445` and most recently checked
against `main` at `6b49a06` on 2026-10-12 (with open D-Eminence/hid-system#47
at `1c18e91`). hid-system `main` has since moved to `bbc6e89` (hid-system#48 to
#53 and #55 to #62, merged on 2026-10-12, none released); where those change a
statement below, it says so. Those statements, and what the hid-system
alignment PR (Health-id #49, merged as `cf32087` after Health-id #48) does with these
changes, were checked against `bbc6e89` on 2026-10-13. It supersedes the
earlier plan based on the historical `hid-unified` Supabase functions.
`hid-1.0`, `Dashboard.zip` and `HID.html` informed visual and workflow coverage; their local fixtures do not
define API behavior. The [gap map](./HEALTH_ID_COMPLETE_FRONTEND_GAP_MAP.md)
records that baseline audit and should not be read as today's completion list.
The hid-system work this frontend depends on is in the
[backend hand-off](./BACKEND_OWNER_HANDOFF.md), cited by item id (A1, B1, C1,
D1, E1, F1 and so on) here and in [open questions](./OPEN-QUESTIONS.md).

## Deployment shape

```text
Public browser  → public-web origin → /api/v1 → hid-system gateway → services
Portal browser  → one portal origin → /api/v1 → hid-system gateway → services
```

`apps/public-web` is the Next.js public website. It owns the audience pages,
product descriptions, pricing and demo request flow. `apps/patient-web` is the
Vite authenticated portal. All signed-in workspaces share **one portal origin**:

| URL prefix | Workspace | Main implemented areas |
| --- | --- | --- |
| `/`, `/sign-in`, `/enroll`, `/recover` | Patient | Enrollment, session/recovery, profile and NIN re-verification, records, access, notifications, settings |
| `/provider/*`, `/provider/recover` | Provider | Session/facility selection, patient lookup and access, registration-case review, clinical work, laboratory, pharmacy, OCR, outreach, facility audit and recovery |
| `/admin/*`, `/admin/recover` | Platform | MFA sign-in and enrolment; overview (backend totals and waiting work); organization applications (verify, approve, reject); facilities (filters, paging and a linkable detail page); users and roles (with export, session review and two-person requests); approvals; identity reviews; audit (backend filters); my security (MFA, recovery codes, sessions); service health; integrations (settings, history, routes); platform controls; pricing; demo requests; and recovery |

Each area restores the shared backend cookie session and applies its own
permission checks. The backend remains the
authority for access control. Unsupported modules from the reference material
are not represented by local fixture data or simulated mutations. The public site's
`/provider/apply` page sends providers to the chosen product's own site's
`/provider/enroll` (the EHR site's when none is chosen; the local portal's in
local development), which uses the self-service provider-enrollment routes, and
`/provider/complete`
uses the completion routes. The public site has no organization application
form: the unused `ProviderApplicationForm` was removed, so no screen calls
`POST /api/v1/identity/organization-applications`, though the route stays
registered.

The public site can link to a separately hosted portal through
`NEXT_PUBLIC_HID_PORTAL_ORIGIN`. That variable names the one portal origin for
patients, providers and admins; it does not imply separate provider or admin
deployments. Production routing and hostnames still need to be configured and
verified. Local development uses ports 3100 and 3200 for the two apps, with
`/api/v1/*` forwarded to the local gateway on port 3000. Both apps use their own
origin as the browser API base URL. The Vite/Next development proxies do not
configure a production proxy.

## Request and contract path

```text
screen → area API module → registered browser client → @hid/http → /api/v1
```

`packages/contracts/src/registry.ts` records audited gateway routes and
methods. The browser client in `packages/api` rejects unknown routes and
backend-internal endpoints; app-scoped route checks apply the declared service
grants. `packages/api` also contains typed service modules for shared use.
`packages/http` owns URL construction, request timeout/cancellation, limited
read retries, no-store requests, CSRF/cookie handling, correlation IDs and
Problem Details error parsing. Neither route registration nor a frontend guard
grants permission: the backend checks the current principal, facility and
permission on every protected request.

The public pricing page reads `GET /api/v1/commercial/pricing`, and the demo form
submits to `POST /api/v1/commercial/demo-requests` with Turnstile and an
idempotency key. A `null` price is a quote, not an amount that the frontend can
invent; a catalogue row for a product the site does not present is left out,
and a malformed row refuses the whole catalogue. The demo form holds the
contact role to the 2 to 120 characters `CreateDemoRequestDto` accepts and
reuses one `Idempotency-Key` when a submission is retried. Patient, provider
and admin requests use the actual Identity, EHR, Access, Lab, Pharmacy, OCR,
Outreach and Admin endpoints registered for their routes. The laboratory
workspace covers work items, accession, specimen custody, analytical
execution, result revisions (with each revision's release time, sent since
hid-system#51), verification, release and history. The clinical workspace
creates EHR lab requests and hands active prescriptions to Pharmacy. In every
released hid-system build EHR sends a lab request to Lab only when it is
created active, and passes neither a later prescription or lab-request change
nor an encounter's status to Pharmacy or Lab (hand-off A1, A3). hid-system
`main` (`bbc6e89`, not released) changes part of this:

- Pharmacy accepts only the exact active prescription version EHR checked
  (`409 PHARMACY_PRESCRIPTION_NOT_ELIGIBLE`) and dispenses only while the
  prescription is still active at the version it accepted
  (`409 PHARMACY_PRESCRIPTION_NOT_DISPENSABLE`), by a database guard
  (hid-system#48, migration 0080). Pharmacy has always kept one work item per
  prescription, so a prescription changed after its handoff, a resumed hold
  included, cannot be sent again (`409 IDEMPOTENCY_CONFLICT`); with the guard
  its work can no longer be dispensed either, and stays listed as accepted
  (hand-off A1, E18).
- EHR sends a lab request to Lab after any change that leaves it active
  (activating a draft, resuming a held request), but only for an actor holding
  `lab.work-item.accept` (otherwise `labHandoff` is `not_sent`), and reports
  the outcome as `labHandoff`. `POST …/lab-requests/:requestId/lab-work-item`
  sends a saved active request again; it needs `ehr.lab-request.write` and
  `lab.work-item.accept` (hid-system#56). Lab keeps one work item per request,
  at the version it accepted: a later change comes back as `already_accepted`
  and is not in Lab, and holding, cancelling, completing or marking entered in
  error a request Lab accepted is not sent at all (hand-off A3). A create that
  Lab refused or did not confirm answers `409 LAB_HANDOFF_REFUSED` or
  `502 LAB_HANDOFF_UNCONFIRMED` after the request is saved and active
  (hand-off A25).
- Lab serves the released results of the work item accepted from an EHR lab
  request (`GET /lab/ehr-orders/:sourceEhrOrderId/released-results`, with
  `lab.result.released.read`) and audits each read (hid-system#51).

Since the hid-system alignment PR (Health-id #49) the portal uses these, and handles the
answers of a build without them. A role holding `lab.work-item.accept` may
create an active request, activate a draft ("Activate and send to Lab"),
resume a held request ("Resume and send to Lab") and send a saved active
request again (Send to Lab, one `Idempotency-Key` per attempt). Any other role
may create only drafts, and a note under each request says who can do more.
Each `labHandoff` state is said. A create answered with `LAB_HANDOFF_REFUSED`
or `LAB_HANDOFF_UNCONFIRMED` is treated as the saved request it is: the list is
read again, the form and its key clear, and focus moves to that request's Send
to Lab. An active or held request is offered no other change, and its note
says those changes do not reach Lab. Each request that may have reached Lab
(any but a draft) offers "View released results" to a reader with
`lab.result.released.read`, read only when opened. The status form of an
active or held prescription says that Pharmacy is not told, that the pharmacy
must be contacted if the prescription was sent, and that Pharmacy may refuse
to dispense it after the change, even once resumed: true with or without
migration 0080, which no response reveals. Pharmacy marks work "Not
dispensable" once a dispensing is refused with
`PHARMACY_PRESCRIPTION_NOT_DISPENSABLE`, until the page is reloaded. Since
hid-system#64 (migration 0084) a change of encounter status also closes the
encounter's records. Cancelling cancels its draft, active and on-hold
prescriptions and lab requests and changes nothing else. Since hid-system#74
(migration 0090) entered in error marks its notes, diagnoses and final vitals,
its draft, active, on-hold and completed prescriptions and lab requests, and
its initiated or uploaded documents entered in error. The encounter status form
says so, and says that Pharmacy and the Laboratory are not told. EHR answers
with the encounter and only the ids it closed, so after either change the
records list shown is read again. A close that would change a kind of record
the actor may not write is refused with `403 ENCOUNTER_RETRACTION_NOT_PERMITTED`
and nothing written (hid-system ENC-RETRACT-1); the form then says the role may
not make that change, that nothing changed and to ask a colleague whose role
may change all of the encounter's records, naming no kind of record, as EHR
does not. Since 0091 no role holds `ehr.lab-request.write` or
`ehr.document.write`, so an encounter that still holds a lab request, or (to be
marked entered in error) an initiated or uploaded document, cannot be closed by
anyone. Since hid-system#74 a vital carries `status`; one entered in error
(on its own or with its encounter) keeps its values, is marked "Entered in
error" in the Vitals tab and offers no correction, which EHR would refuse with
`409 VITAL_NOT_AMENDABLE`. A retraction, like a correction, raises the vital's
row version, which EHR checks first, so a correction sent at the version
loaded before either is refused with `412 VERSION_CONFLICT` (the 409 answers
only the version of a vital already entered in error). Either refusal reads the
vitals again, says whether they were marked entered in error or changed
otherwise, and moves focus to the vital. That wording is untrue against an
EHR without hid-system#74, so the portal is to be deployed with or after it.
The Lab and Pharmacy lists say when
they reach the backend's cap of the 200 oldest work items (A2), and Pharmacy
adds that work it can no longer dispense stays listed and counts toward the
200.

Against an EHR without hid-system#56, activating a draft leaves it active
without Lab receiving it (the page says Lab was not asked) and Send to Lab
answers 404, so the portal with these actions is to be deployed with or after
that EHR. Through hid-system's gateway as it stands, a service's 502, 503 or
504 reaches the browser as `503 UPSTREAM_UNAVAILABLE` without the service's
code (hand-off A8). A create answered `502 LAB_HANDOFF_UNCONFIRMED` then reads
as an outage: the form keeps its values and key, so pressing again unchanged
replays the same create and sends it to Lab again, while a changed form
creates a second active request (hand-off A25). See
[open questions](./OPEN-QUESTIONS.md) for these and the other contract limits
and backend defects.

Retry keys for OCR publications (one `Idempotency-Key` per publication request
and signed-in account, since OCR finds a publication by facility, requesting
account and key) and Outreach registration cases (the case's `localCommandId`
with its temporary patient ID) live in component memory only, never in browser
storage. A retry after a lost answer replays the same command; a reload loses
the key, and OCR offers no other way to resume (hand-off B5). Since the
hid-system alignment PR, OCR's `503 EHR_SERVICE_AUTH_UNAVAILABLE`,
`LAB_SERVICE_AUTH_UNAVAILABLE` or `PHARMACY_SERVICE_AUTH_UNAVAILABLE`
(hid-system#60: an owning service refused OCR's own workload identity, which a
publication stores as the retryable `OWNING_SERVICE_UNAVAILABLE`) reads as a
failed connection between Health ID services, to retry in about 15 seconds;
behind the gateway it also arrives as `503 UPSTREAM_UNAVAILABLE` (hand-off A8).
Outreach campaign management is
not offered: Identity refuses `outreach.campaign.write` until campaign
governance is decided (ADR-045; hand-off B10, E5), so the portal lists
campaigns and members read-only and says so. Since hid-system#65 the gateway
proxies only Identity and EHR at launch. Every Lab, Pharmacy, OCR and Outreach
route answers `404 API_ROUTE_NOT_FOUND` with no detail, while those modules'
read permissions stay seeded, so their workspaces still open. Each says that
the module is not in service on this deployment and that refreshing will not
help, instead of the client's generic "not found" (hand-off MOD-1). Since
hid-system#75 (migration 0091) no role holds any of those modules'
permissions, so the workspaces are hidden by permission; the dashboard's
Health ID Migrate card and `/provider/migrate`, which lead only to Document
OCR, are shown only with `ocr.job.read`, as the OCR workspace is.

Break-glass access is audited by Identity, and the portal offers it only to a
role holding every permission the grant and the summary need. EHR's dedicated
emergency summary route returns this facility's completed encounters and
signed notes (50 each) and its vitals, diagnoses, prescriptions, lab requests
and uploaded documents (100 each). The route requires only `ehr.encounter.read`
and `ehr.note.read`, so the portal shows each further section only to a role
holding its read permission, lists documents without opening them, and leaves
out vitals, which EHR sends without corrections. That hiding is display, not
access control: in every released hid-system build every section reaches the
browser (hand-off A11). hid-system#52 (`7856366`; merged into `main`, not
released) has EHR withhold each category the reader may not read and name it
in `withheld`, report per-section `limits` and `truncated`, list only
documents whose latest scan is clean, and audit the counts; vitals are still
sent as first recorded (A11(a)). Since the hid-system alignment PR the portal
reads these fields where EHR sends them: a section EHR withheld says it is not
included rather than that the facility has none, the "most recent only" notice
follows `truncated`, and the documents note says the listed documents passed
the virus scan. Each lab request in the summary that may have reached Lab
offers its released results, read with the emergency purpose, to a role with
`lab.result.released.read`. The ordinary
encounter and related clinical routes require `direct-care`, so an emergency
grant does not open the detailed chart; that policy gap is tracked in
[open questions](./OPEN-QUESTIONS.md) (hand-off B1, E1). On a database built
from hid-system's migrations no `emergency` purpose of use exists
(hid-system#58's migration 0082 seeds only `direct-care`), so Identity refuses
break-glass with `400 INVALID_CONSENT_COMMAND` while the `break_glass_enabled`
control is on, its default (hand-off B14); the portal then says emergency
access may not be enabled for the deployment.

The frontend does not call a database directly. `scripts/check-boundaries.mjs`
checks repository imports and forbidden dependencies, and ESLint restricts
direct network calls outside the transport layer. The public browser still
loads the approved Turnstile and optional Google identity scripts for those
flows; they are not gateway business APIs. A signed object-storage link from
EHR is used only after `assertSignedStorageUrl` (`@hid/http`) accepts it:
`https` with no user name or password, or `http` to this machine in the local
environment. The document upload's storage PUT and `window.open` for a download
both check it first.

### Facility-assisted registration (hid-system#85)

hid-system `main` `f9dbaf0` (D-Eminence/hid-system#85, migration 0094,
ADR-063; merged, not deployed, every flag off) lets a patient without a usable
registry phone prove at a participating facility that they hold their NIN. The
patient's own device shows a desk code; the staff and console screens are:

- **The staff in-person check** (`/provider/in-person-check`,
  `staff/routes/InPersonCheck.tsx`), offered to a facility role holding
  `identity.patient.assisted_registration` (doctor, clinician, nurse). It sends
  `POST /identity/assisted-verifications` through the staff client, so
  `X-Facility-ID`, the CSRF token and the session rules apply as for every
  staff command, with purpose `healthcare-operations` and an
  `Idempotency-Key`. The key is held in the page's memory for one submission
  and reused only while that submission's answer is unknown (a `5xx` or a lost
  connection) and its details are unchanged: Identity then replays the stored
  check without counting it again. What staff type is never stored, put in the
  address or logged, and the screen shows no NIN, record value, contact or
  Health ID: a mismatch is shown per field as `match`, `no_match` or
  `not_in_record`, from the problem's `fields` member, which `@hid/http` keeps
  as `HidApiError.fields` (field names to `match`, `no_match` or
  `not_in_record` only: any other value, even one shaped like a code such as
  a surname, is dropped; never in log summaries). A field without one of
  those three words is shown as "no result given". No answer of this route restores, ends or signs out the
  session. A date of birth the date control cannot report (partly typed, or
  impossible such as 31 February: its value is then empty and only
  `validity.badInput` says so) is refused at the field, so a check is never
  sent and counted without the date typed. `503 ASSISTED_REGISTRATION_DISABLED`
  is a final answer, not an unknown one: the key is dropped and nothing offers
  to check again.
- **The designation** ("Registration in person" on
  `/admin/facilities/:facilityId`, `admin/AssistedRegistration.tsx`). It reads
  `GET /admin/facilities/:facilityId/assisted-registration` and, with
  `platform.facility.manage`, sends the `POST` under step-up with a reason, an
  `Idempotency-Key` and `If-Match` with the version read. The first
  designation is version `0`, so `adminApi.command` accepts `0` for a command
  that `creates` its resource and sends it as `If-Match: "0"`; every other
  command still refuses a version below 1 before sending. A save or a
  `VERSION_CONFLICT` reads the designation again, and the new version replaces
  the form, so focus moves to the panel's heading. The panel clears its last
  answer on each press of Save, even one refused before sending, and shows
  each answer as a new element (a notice inside a status region that is always
  present), so the same words answering twice are announced twice. The page's
  Refresh, and a change of the facility's status, read the designation again.
  The panel gets the facility's status: Identity counts a designation only for
  a verified, active facility of an active organization, so an active one on a
  facility that is not verified says "Not in effect". An Identity without
  hid-system#85 answers the read with its default `404 NOT_FOUND`; any `404`
  but `ADMIN_FACILITY_NOT_FOUND` is shown as a quiet note that this Identity
  does not offer it yet, not as a failed read.

The patient's facility list, desk code and continuation after the check are
the patient sign-up screens (alignment list rows 2, 3, 6, 8 and 9).

Each protected submission sends a single-use token from a widget carrying the
action hid-system pins for its endpoint (sign-in's password and Google
submissions share its one `patient-login` check, using each token once), and a
page shows one check at a time. The enrollment NIN step offers the NIN start (`patient-enrollment`) and
Google sign-up (`patient-login`) as two paths: "Continue with Google" replaces
the NIN form and its check with Google's, so the two are never on screen
together. Cloudflare's script loads once for the whole portal through
`loadTurnstileScript` (`src/Turnstile.tsx`), shared by the patient, provider and
administration pages; a failed load is removed so the next page tries again. On the
patient pages and the staff sign-in, "Try again" under the check does so in place. The
public site's demo dialog renders its check only while it is open. Every
password field (nine, on eight screens) is a `@hid/ui` `PasswordInput`: a Show
toggle beside the field with `aria-pressed`, named "Show password" (where a
form has two, each toggle is named for its own field: "Show new password",
"Show confirmed password"). It changes only how the password is displayed, and
masks it again when its form is sent, the page is left, or the person switches
to another tab or app; the Google-link password, sent by Google's button rather
than a form, is masked again after each attempt. Edge's own reveal button is
hidden. PIN and NIN fields have no toggle (PINs and registration's NIN are
masked; the patient NIN fields are plain text).

## Authentication and patient data

`hid-system` issues HttpOnly, host-only, SameSite Strict access and refresh
cookies. The browser client sends `credentials: 'include'`, reads the separate
CSRF cookie and sends `X-CSRF-Token` on mutations. It does not put access tokens
in the browser's local storage or attach a bearer header for cookie sessions.
The client can call the refresh endpoint before treating a protected 401 as a
signed-out session. Session state is restored from the backend; the browser
cannot inspect the HttpOnly cookie to decide who is signed in.

The patient and provider portals share these cookies on one origin. On
`POST /auth/refresh` and `POST /auth/logout`, and on no other call, the cookie
client names its application in `X-HID-Client` (`patient-web` or `staff-web`,
the client's own `clientId`; a caller cannot change it). hid-system #39 then
refuses the other portal's sign-in with `403 SESSION_CLIENT_MISMATCH`, rotating
and ending nothing, and each portal ends only its own session.

Staff sign-in is two steps since hid-system#71 (ADR-054, migration 0088; on
hid-system `main` at `8f3eff1`, not deployed). `POST /auth/login` answers
`{ status: 'mfa_required' | 'mfa_enrollment_required', expiresAt }` and sets
only an httpOnly challenge cookie (`hid_access_mfa`, path `/api/v1/auth/mfa`).
The session comes from `POST /auth/mfa/verify` (an authenticator code or one
recovery code), or, on a first sign-in, from `/auth/mfa/enroll/activate` after
the emailed code (`/enroll/email-code`) and `/enroll/start`, with ten recovery
codes shown once. The registry grants those four routes to `staff-web` only.
`staffApi.login` reads the password step's answer as that second step or, from
an Identity before #71, as the session, so the portal and Identity can be
deployed in either order; any other answer opens nothing. The provider's
`login` changes no state; `completeSignIn` opens the workspace. The steps that
set the session cookies (an older Identity's password step, verify,
activation) wait for a sign-out or refresh in flight and take the Web Locks
turn, and activation tells the other tabs at once, since the browser holds the
session while its recovery codes are shown. The MFA steps carry no Turnstile
token and a 401 there is never refreshed; the staff API keeps no code, setup
secret or recovery code, and returns each only to the step that asked.
The second step's screens (`staff/routes/StaffMfaSteps.tsx`) follow Identity's
answer: the authenticator code or one recovery code; or, on a first sign-in,
an explanation and a code emailed to the account's address only when asked
(sends and setup starts count against 5 per 15 minutes), the setup (a QR code
drawn in the page from the `otpauth://` URI by `src/mfa/OtpauthQr.tsx`, inline
SVG with presentation attributes only, never a remote service; the grouped
setup key; an open-in-app link; the deadline), its first code, and the ten
recovery codes, shown once. The session opens only once the person says the
codes are stored, and the workspace keeps the session without them. Each
refusal is said: a wrong code at its field; 429, `503 MFA_UNAVAILABLE` and
`MFA_ENROLLMENT_CODE_UNDELIVERABLE` keep the step; `MFA_CHALLENGE_INVALID` and
`STAFF_MFA_FACTOR_UNPROVEN` (a two-person reset) go back to the password;
`MFA_ENROLLMENT_PROOF_REQUIRED` back to the email step,
`MFA_ENROLLMENT_PROOF_COMPLETE` on to setup with no code, and
`MFA_ENROLLMENT_PROOF_UNAVAILABLE` stops. Each step's heading takes focus. The
codes, the secret and the recovery codes live only in the steps' state.
Provider enrollment activation (`/provider/enroll`) continues into the same
steps on its own page: the activation is the enrolment's proof, so setup
starts with no emailed code; an account that already has an authenticator is
asked for its code; the page reloads into the workspace only after the
recovery codes, and a challenge that lapses sends the administrator to
`/provider/sign-in`. The page does not listen for the other tabs, so verify
and activation announce the new session on a channel opened for the message.
On a Novu build (novu-v1, facility self sign-up, P4) there is no authenticator
step: activation sets the password and signs the administrator in, and the page
says where staff sign in next time before opening the workspace. It asks
`GET /identity/provider-enrollments/availability` first and shows a closed
notice while sign-up is off, or a "temporarily unavailable" notice when
Identity answers that it could not tell (`reason: 'unavailable'`). Once the
email is confirmed it reads what the sign-up registers
(`GET /identity/provider-enrollments/profile`: the legal name, the CAC number,
the facility type and the administrator) and shows it, or the CAC number alone,
before the account is made. A start that answers `codeSent: false` is never
shown as a sent code: the page uses the code in force, or waits as Identity
says. When that start changed the facility type or administrator name, which
only a sent code carries, the page stays at the details: the changes wait for
the next code, or the code in force is entered with the details it carries.
When the administrator email already has an account, Identity closes the
sign-up (hid-system R15), and the page offers a new one with another email at
once. The console's "Open applications" view lists the sign-ups holding a CAC
number first, with the total, finds one CAC number's
(`POST /admin/self-service-applications/search`), lets support spare an
applicant the 7-day refusal when rejecting or releasing (`allowRetry`), and
lifts such a refusal (`POST /admin/self-service-applications/waive-refusal`).
On Novu since P4b, a self-signed-up facility's session carries
`facility.selfService` (`review`, `organizationType`). Until support's review
the administrator holds `org_admin_awaiting_review`; a banner says what stays
locked for the facility's type and that the review signs everyone out once.
The Staff page (`/provider/staff`, `workforce.manage`, listed only at such a
facility) records the administrator's own licence, invites staff (a role,
the regulator's licence for a clinical role, an attestation and the
administrator's password, with an `Idempotency-Key`), and resends, revokes,
removes and changes roles with the version read. An invitation opens on the
staff site of the invitee's role at `/provider/invitation` (Turnstile `staff-invitation`, the link's
`#<id>.<token>` taken out of the address at once), or, for existing staff,
signed in at `/provider/staff/join` on their own staff site: the workspace
takes the link out of the address before its sign-in gate, holds it in
memory for 30 minutes (the portal keeps nothing in browser storage), and a
sign-in returns to the join page. Identity opens no invitation for a browser
that holds a Health ID sign-in (409 `STAFF_INVITATION_REQUIRES_SIGN_OUT`; on a
product site that is the site's own staff sign-in), so the invitation page
then offers that join page with the link, or signing out first (a shared
computer). The console's review form chooses the
administrator's role and how support checked them, and its facility pages
show staff and licences on demand and find an invitation by its reference.
Laboratory and pharmacy pages of a stand-alone facility say where its work
comes from today, in one message per case (`staff/betweenFacilities.ts`),
which since P4c also says whether other facilities can send it orders.
On Novu since P4c, a clinician can send a lab request or prescription to a
laboratory or pharmacy at another facility (`staff/routes/OrderRoutes.tsx`):
a directory picker (`GET /identity/order-destinations`, 3 to 80 characters,
on demand) shows each facility's CAC registered office, the clinician ticks
the attestation Identity's EHR serves (`GET /ehr/order-route-attestation`,
filled with the names, its version sent back), and the send carries an
`Idempotency-Key`. The order's row then shows the route's state from the
order list's `orderRoute`, loads its details and what came back only when
asked, offers Withdraw while it waits, and hides this facility's own Lab and
Pharmacy hand-offs. Returned results are grouped by result: the value to
use first, each version a correction replaced marked as replaced, and a
version marked entered in error naming the value it voids. The Lab and
Pharmacy pages list incoming orders
(`GET /{lab|pharmacy}/order-routes?view=incoming`, refreshed every two
minutes and on focus), accept one only after the patient's Health ID or date
of birth is confirmed (a mismatch says the tries left from the problem's
`attemptsLeft`; with a date of birth, the order's reference read from the
patient's app, never filled from the card, names the order, and without it a
mismatch asks for the reference instead of counting down), decline with a
reason, and name the patient only on work
from another facility. Only a laboratory receives lab requests and only a
pharmacy prescriptions, though the receive permission comes with the role at
every facility: the pages go by the work list's `receives` when sent (item 4,
hid-system 0089, only to a member holding the receive permission), else the
session's facility type (`receivingHere` in `staff/orderRoutes.ts`), and by
the work list's `routesHere { waiting, held }` for orders already sent here
or held here, listed or not. Each answer that says so is remembered in memory
for 10 minutes per membership, facility and service, which spares the
Overview an audited Incoming read at a facility that does not receive. A
facility that receives reads Incoming at once and every two minutes; one that
can't now shows only orders still waiting, with Decline but no Accept, keeps
the paused notice for work it holds, and a stand-alone one is told, without a
reason, that clinicians at other facilities can't send it orders at the
moment. A checked stand-alone laboratory or pharmacy, or one the page saw
receive, still reads Incoming every two minutes while it can't (showing
nothing unless an order waits), and the page goes by the newer of the work
list's and Incoming's answers, so a facility support lists again is noticed
without a refresh; a governed hospital never reads it. A hospital or clinic that signed itself up reads and says nothing
about other facilities; without `receives`, a governed facility, whose type
the session does not carry, reads Incoming once its work list has answered and
says nothing until an order or routed work shows up. A Health ID typed to find a patient's orders goes in the body of
`POST /{lab|pharmacy}/order-routes/search`, never in an address, and is sent
only when asked, never by the timer. The patient portal lists the patient's sent orders on
Access and consent with the clinician's attestation as confirmed, and offers
Stop while one waits; an order marked entered in error stays listed by
reference, state and facilities only (`enteredInError`). The console finds an
order by its reference or Health ID (a Health ID in the body of
`POST /admin/order-routes/search`, once per Find; a row is found again by its
reference),
closes it (`If-Match`) while Health ID says Close would still act (the row's
`closable`, item 4; from an earlier Identity, while its access may still be
open), naming the day access ended (`accessEndsAt`), and shows and
changes a facility's listing on demand, in words that depend on what the
console knows of the facility's type and review (the summary's `destination`
when sent), offering the listing form only where listing can change whether
it is found. A 404 from any of these routes means the backend does not serve
them yet: the page shows nothing new, and a main-v1 build never asks.
Item 3 (hid-system 0088, built website first and dormant until that release)
lets a laboratory or pharmacy end an order it accepted for someone who was not
the patient: "This isn't the order's patient" on the Accepted panel, which now
leads with a check that the person at the counter is the patient named, and on
a routed work row while its route allows work and the work list's card carries
the route's `version` (`staff/routes/WrongPatient.tsx`). The form takes one of
four reasons, a note for Health ID support only and a confirmation, keeps one
`Idempotency-Key` per identical report, and reads the route again on 412
(`GET /{lab|pharmacy}/order-routes/:routeId`); the message that follows stays
until closed and says to phone the ordering facility, which Health ID does not
alert. A row whose card says how it ended (`endedKind`) says who ended it, and
hides only the writes the services would refuse as closed, never Open
accession. The ordering clinician reads what the receiver reports, a red
notice that the order can't be sent again, and each withdrawn result as
"another person's result", its value hidden until asked for; the change
screen asks for the receiver to end it first while it may still be worked.
The Overview of a member holding `ehr.order-route.send` lists such orders of
the last 30 days (`GET /ehr/order-routes/wrong-patient`): in full only those
the member sent, the rest as a count and references, never a patient's name.
The patient reads the new ending and its own inbox title; support's console
lists the reports (`GET /admin/wrong-patient-reports`, flagged first), marks
one reviewed (`If-Match`, one or more actions, optionally removing the
reporter's note), and counts them on the Overview and a facility's page. Each
new read answers 404 on today's backend and then shows nothing; the console's
page says it is not available yet. The website stays dormant until the
backend says it serves the report (`wrongPatientServed.ts`): a work list's card
carrying the route's numeric `version`, `wrongPatientReports: true` on the
EHR's lab-request and prescription pages and on support's order lookup, or an
answer from one of the new reads. Until then the Accepted panel asks only for
the check, with no button and no "end this order now"; the change warning and
support's Close form keep their earlier words, so nobody is sent to a
laboratory or pharmacy that cannot end the order, nor away from the
clinician's change or support's Close; and the console stops listing the
reports page once a read answers 404.
D17, the late correction (hid-system 0090, owner decisions D17-1 to D17-13,
built website first and dormant until that release), lets the laboratory or
pharmacy withdraw what it recorded on an order it accepted for the wrong
person after the order has ended, until the date each answer carries
(`correctableUntil`, 180 days after acceptance; no other screen writes the
number, only support's rule of thumb). "Correct an order that has ended" sits,
collapsed, right after the Laboratory and Pharmacy work lists' toolbar, for a
member holding the receive permission (`staff/routes/LateWrongPatient.tsx`):
it finds an order by its exact reference only when Find is pressed
(`POST /{lab|pharmacy}/order-routes/correctable`, the reference in the body;
`items: []` when none was accepted here), shows that facility's own facts
about it and never the patient, opens item 3's own form for an order still
open after reading it (`GET …/order-routes/:routeId`, which names the
patient), and withdraws an ended one with a form of its own
(`POST …/:routeId/wrong-patient-correction`: how and when the facility found
out, item 3's reasons, a note for support and an attestation that it checked
its own records; one `Idempotency-Key` per identical request; on 412 it finds
the order again and keeps the form open; with no answer it keeps the form and
its key, so the same request answers `replayed` if it went through; a refusal
whose new lookup closes the form is said again in the order's row, with focus
there). The limit refusal says from when
more are possible, from the problem's `retryAfter` member (`HidApiError.retryAt`).
The ordering clinician reads item 3's red warning, the values hidden, for a
report made after the order had ended another way (`wrongPatient.late`),
with how long after it came back and that what they recorded from it still
shows until they amend it; an order something came back on says whom to
phone with the reference and until when (the day and time), or, past that
time or once the laboratory or pharmacy was released from Health ID
(`receivingDeadlineOf`), to record it in the notes without the value; the
change warning names the date instead of
asking for the order to be ended first; the Overview card says when each late
report came. The patient reads the late report after the ending's words, the
sentences that name no content on an order also marked entered in error, the
"haven't been" line with the reference and the date, and the new inbox title.
Support's list flags late reports, says how the order had ended and how and
when the facility found out, and requires what Identity says a late report
requires (`requiredActions`; `400 WRONG_PATIENT_REVIEW_REFERRAL_REQUIRED`
names what is missing in the problem's `required` member); Find says until
when the facility can still withdraw it, or, past that date or once it was
released (`correction: receiver_released`), the stop-gap if someone reports
the wrong person, only where something came back, and Close no longer says
closing stops it. Every new field is optional and read
only when its type is right. The website learns that D17 is served from the
backend's answers (`lateCorrectionServed.ts`): `lateCorrection: true` on the
work lists, the EHR's order lists, the Overview read, support's Find or its
reports list, a `correctableUntil` key on any route, or any answer from the
new lookup; until then every screen keeps its earlier words. It is switched
off only by rolling the four services back together.
D18, "We can't complete this order" (hid-system 0091 (staging-novu-ci-20261005),
owner decisions D18-1 to D18-15, built website first and dormant until that
release), lets a laboratory or pharmacy end an order it accepted and can't
finish (`staff/routes/CannotComplete.tsx`): on a routed work row whose route is
accepted, below "This isn't the order's patient", and in "Correct an order
that has ended" for an order found still open and accepted (after its own read
of the order, `GET …/order-routes/:routeId`, for the patient and the request's
priority), `POST /{lab|pharmacy}/order-routes/:routeId/cannot-complete` with
`Idempotency-Key` and `{ expectedVersion, reason, confirmedPatient: true,
criticalValueTold? }`. One form is open per row; once D18 is served both
buttons name the order they act on. The form takes one of the kind's fixed
reasons (nine for a laboratory, eight for a pharmacy, the registry's
`ORDER_ROUTE_CANNOT_COMPLETE_REASONS`; no free text), the statement that the
person was the order's patient, "We will phone {ordering} about this now" for
an urgent, asap or stat lab request and the must-phone reasons, and, after the
Lab's `ORDER_ROUTE_CRITICAL_VALUE_NOT_TOLD`, that it has phoned about the
possibly critical value (sent as `criticalValueTold: true`, Lab only). One key
per identical request; no answer keeps the form and the key; 412 reads the
list again and keeps the form. A refusal whose new list no longer offers the
form keeps its words in the row, with focus there, or above the list when the
row is gone; item 3's row form keeps its words the same way. Each ending is
said in its own neutral entry above the work list until closed; the row then
says this facility couldn't complete it, and leaves the list when its reads
end (at once unless a laboratory had opened an accession; then 7 days later,
or when the order's 30 days end if that is sooner, which the form says); the
Accepted panel
of an order ended from its row closes. The accession of routed work whose
order no longer lets the laboratory record (`routeClosedForWork`, also an
order cancelled after it changed) is shown to be read: no specimen step,
execution or result write is offered, as the services refuse them, and a
write refused 404 for writing on routed work (`LAB_*_NOT_FOUND`) is said as
the order having closed. The ordering clinician reads a short
badge with both days and a neutral paragraph with the reason, the next step
and whether a sample was taken or a result recorded there (the summary's
`notCompleted`, dropped once a wrong-patient report exists); the change
warning says a change changes nothing there. The patient reads that the
facility couldn't complete it (never why), to contact the clinic, and the new
inbox title (`ORDER_ROUTE_NOT_COMPLETED`). Support's Find names the ending, a
facility's panel shows its endings of the last 30 days as counts
(`notCompleted` in the facility summary), a later wrong-patient report names
the earlier ending, and Close says the facility can end an accepted order
itself and, for a laboratory's order, to ask it about results first (closing
ends its reading at once and tells the clinic nothing of a result; the Lab's
limit refusal says the same, and a possibly critical value is asked about
before the limit). Every new field is optional and read only when its type is right. The
website learns that D18 is served only from `cannotComplete: true` on the work
lists, support's Find or the facility summary (`cannotCompleteServed.ts`);
until then no screen offers or mentions it, and every page reads as before.
The words keyed on `receiving_unable`, `notCompleted`, the counts and the
inbox title need no gate: only a backend that serves D18 sends them.
A staff sign-in on a product host lands on the Overview, not the host's own
page, when the working facility cannot use that page (`staff/navigation.ts`).
The platform console refuses the platform enrolment of an
account with a staff membership as Identity does
(`409 MFA_ENROLLMENT_STAFF_SIGN_IN_REQUIRED`) and says to set the
authenticator up at staff sign-in first. Identity refuses a staff sign-in made without an authenticator (every
one before #71, or one whose authenticator was reset) with
`403 STAFF_MFA_REQUIRED` on every guarded route, and its refresh ends that
sign-in. The provider portal takes it as the end of the session
(`endsStaffSession`): it asks the server as for a 401, and the session-ended
screen and the sign-in page say Health ID now asks for an authenticator code.
The staff client notes the session that heard the refusal, because the refresh
that answers it clears the cookies and later answers no longer say why. A 503
is never taken for that end. The portal offers no staff Google sign-in, which
Identity refuses (`403 GOOGLE_STAFF_SIGN_IN_DISABLED`). The platform console's
setup-key grouping, six-digit code rules and recovery-code step are shared
from `src/mfa/`, and file saving from `src/download.ts`.

Clinician self sign-up (hid-system ADR-066, built against the unmerged backend
branch `claude/clinician-self-signup` at `fa58e2b`, re-checked at `9e981e4`,
and at `1d6ff6f` for the facility search's limit) has two public pages, `/provider/join` and `/provider/join/status`, routed
before `/provider/*` and
outside the provider workspace, as `/provider/enroll` is. They never ask
`GET /auth/session`, hold no staff session and open none. Identity keeps the
applicant's state in an httpOnly capability cookie (`hid_clinician_application`,
path `/api/v1/identity/clinician-applications`), which the page sends and never
reads. `staff/clinicianApplicationApi.ts` uses a client of its own, registered
as `staff-web`, that restores nothing on a 401 and reports nothing to the
workspace: a 401 means only that the application page or its authenticator
step ended. The applicant's authenticator steps
(`staff/clinician/ClinicianAuthenticator.tsx`) run Identity's 0088 challenge
with no session and reuse `src/mfa/` (QR code, setup key, six-digit codes,
recovery codes); staff sign-in's `StaffMfaSteps` is unchanged. Form values,
security-check tokens, the password, the setup key, recovery codes and the
applications live only in component state; the Idempotency-Key of a submission
is kept in memory and reused only for that submission. The pages' security
checks (`clinician-application`, `clinician-application-status`) are not
accepted anywhere on the Novu backend yet; like every other staff page, the
clinician pages open on each product site itself, and from the production
patient portal or an admin site on the EHR site (`clinicianPageHref` in
`productHostname.ts`). Provider sign-in and provider
enrollment offer the way in only while `GET .../availability` answers
`{ open: true }`.

Each patient tab is bound to the patient it shows. Both portals announce sign-in
and sign-out on one `BroadcastChannel`, `hid-session-change`
(`src/sessionChange.ts`), and both listen on it. A patient tab asks
`GET /auth/session` at once on an announcement, on a return to view after 60
seconds or more hidden or after an announcement heard while away, and once on a
back/forward-cache restore; a 401 there is restored once through refresh, in
its Web Locks turn, before the answer is judged. The tab stays signed in only
for a patient session with its own subject: another account's session signs it
out, an outage changes nothing, and a provider's session found in the shared
cookies means signed out, not an error. Since hid-system#74 (EHR) and #76
(Identity) every patient-only route refuses any other session with
`403 PATIENT_SESSION_REQUIRED`; a patient request refused so asks the same
question, as an announcement would, and returns its refusal only once it is
answered, so a page whose patient has left the browser goes to sign-in instead
of showing an error. The 403 alone signs nothing out, and a question the
server cannot answer changes nothing. `refreshSession` restores only the
patient shown. Session questions judge their own 401
(`RequestSpec.reportUnauthorized: false` in `@hid/http`) instead of passing it
to the client's global sign-out.

The patient records page names only the sections EHR released: hid-system#52
releases completed encounters and signed notes to a patient session and names
the other five sections in `withheld`. Since the hid-system alignment PR a
withheld section says it is not yet shared with patients in Health ID, rather
than that there are none, and a section EHR reports as `truncated` says only
the most recent are shown; an EHR before hid-system#52 is shown as before.
Enrollment and password recovery follow hid-system `main`'s limits. Since hid-system#50 every
sign-in, refresh and sign-out in the browser expires the enrollment cookie
(`hid_enrollment`), after which each enrollment step answers
`404 ENROLLMENT_NOT_FOUND`: the page returns to the NIN step, and the same NIN,
sent again with the start key the page kept, restores the enrollment. Since
hid-system#84 (`main` `f9dbaf0`) a `404` also follows a later proof of the same
NIN elsewhere, a deletion after `409 NIN_ALREADY_REGISTERED` and the 24-hour
expiry, and the page says so. A start with a new key, after a reload for
example, is a new registration and a new paid NIN lookup; it is never refused
as `409 NIN_ALREADY_REGISTERED`, which Identity now says only after the NIN
holder is proved. hid-system#55 and hid-system#61 give recovery codes one
failure budget per account and enrollment codes one per contact: by default the
fifth wrong code within 15 minutes makes every code refused, a correct one too,
for 15 minutes, with the same answer as a wrong code, so after a refused code
the pages say what a spent budget does (hand-off E19). A recovery start for the
same identifier within `resendAfterSeconds` answers the same challenge and
sends no code, so "Start again for a new code" appears only once that wait has
passed; "Use a different email or Health ID" (provider and platform: "work
email") is offered at once. A start with the same account's other identifier
within that wait gets a challenge for which no code is sent (hand-off section
11, A13 residuals).

Whether a new enrollment may start comes from hid-system#68's
`GET /identity/patient-enrollments/availability` (FE-4, read at hid-system
`main` `8f3eff1`), read with the enrollment check. The NIN step and Google
sign-up are offered only on `200 { open: true }`, and only then does a NIN step
ask to reconnect the Google account an ended enrollment required. Any other
body is not open: the page says, in Identity's own words for the start's 503,
that new Health ID registration is not open yet, links to sign-in and password
recovery, and loads no security check. Since hid-system#84 the answer is
`{ open, online, facility }`: `open` stays the only gate, and the NIN step says
how the NIN will be proved, by a code texted to the phone on the NIN record or
at a participating facility, or that either is not available; an Identity
before #84 sends `{ open }` only and neither route is described. A failed read,
a 503 included, says the check failed and offers Try again; it is never taken
for a sign-out. Only a
start is refused while registration is closed, a resume with the same key
included, so an enrollment in progress continues, an activated one still shows
its HID within its 15 minutes, and one that a sign-in or sign-out ended here is
told to enter its NIN again only once a read finds registration open. While the
read has failed, Try again stands in for the NIN step and takes focus when a
step ends that way. The read predicts only the checks a start makes before it
reads a NIN, so the start's own refusals (rate limits, the lookup quota,
`503 ENROLLMENT_RECONCILIATION_REQUIRED`) are shown as before; a start answered
`503 PATIENT_REGISTRATION_NOT_OPEN` (no holder route on) shows the closed notice,
and a NIN lookup that could not be completed, or any other outage, says
Identity's "We could not check your NIN now. Try again later." with the step
kept. With every flag at its default, staging and production answer every start
that way until an operator opens a holder route. The sign-in page's "Get your
Health ID" link and the public site's sign-up entry do not read availability;
they lead to this notice.

The NIN holder step (hid-system#84, ADR-062; #85, ADR-063; read at `main`
`f9dbaf0`). Every start answers `verify_holder`, with `online` and `facility`,
and the page asks the patient to prove the NIN is theirs before a contact or a
password; nothing is said to be verified until Identity says so. Online:
`POST .../holder` texts a code to the phone on the NIN record (no body), and
`POST .../holder/verify` checks it; a correct code continues at the contact step
with `requiredProfileFields`, which the password step asks for (ADR-061). The
resend wait comes from `Retry-After` when a gateway sends one, otherwise from
`GET .../current`'s `online.resendAfterSeconds`. Where the online route cannot
help (`NIN_HOLDER_ROUTE_UNAVAILABLE`, `NIN_HOLDER_ROUTE_LIMITED`) the choice says
why and offers the facility. Facility: the stage says an in-person check of one
original photo ID must come first, lists what to bring and the participating
facilities (`GET .../participating-facilities`, also the public page
`/enroll/facilities`), and shows the desk code (`POST .../facility-code`) only
when asked; `GET .../current` shows the same code after a reload, and a new one
is asked for only if staff ask. "I have been checked" reads `GET .../current`:
`verify_contact` continues, with a confirmation in the page's status region
that also describes the contact field focus moves to, and `verify_holder` says
the check is not recorded yet. A `404` at the facility stage follows the staff
member's direction (account recovery, sign-in or start again; P31) and also
names a sign-in or sign-out in this browser. It keeps the start key, as every
other stage does: such a sign-in or sign-out expires only the cookie, so the
NIN entered before a reload resumes the registration with its check and no new
lookup, and one that is gone starts afresh with either key. A `404` found by
Check again just after the sign-out note goes to the NIN step, as the note says.
`409 NIN_HOLDER_PROOF_CONFLICT` after a correct code means another registration
of the NIN was already checked in person (0094); the page stays at the choice,
says to finish that registration on the phone used at the facility, and keeps
the facility as the fallback, with no desk code for this one. `409
NIN_ALREADY_REGISTERED`, after a correct code or at activation, leads to
account recovery, sign-in and Health ID support with the problem's
`correlationId`; `409 ENROLLMENT_HOLDER_PROOF_REQUIRED` at activation starts
again at the NIN step with a new key. The start's `409 IDEMPOTENCY_KEY_REUSED`
can only mean that the registration this page's key started was activated
(`resume` answers it for another NIN or an active row, and the key is bound to
the NIN), so the page says the registration was completed and offers sign-in
and account recovery, not a new start. The desk code, the
challenge and the route state are page state only. The signed-in "Verify NIN"
card is hidden until the owner decides P27: hid-system answers it
`503 QOREID_PATIENT_NIN_BINDING_DISABLED` by default and production refuses the
flag.

hid-system#68 also bounds activation in time (N2(b), N2(c)). An activation
whose contact was proved more than 30 minutes earlier answers
`409 ENROLLMENT_CONTACT_REVERIFY_REQUIRED`, and Identity has already sent the
enrollment back to the contact step, so the page goes there too: the contact
typed on the page is kept, the code and password are cleared, and an alert says
why. When that 409 never reached the page (it was lost, or answered another
tab's activation), the next try is refused as not at the password step
(`409 ENROLLMENT_STAGE_INVALID`): the page then reads `GET .../current` and
goes to the step Identity has, the code step when another tab already sent a
new code, with the same alert. If Identity still has the password step, or the
read fails, the refusal or the failure is shown there and the next try reads
again. Any other activation refusal stays at the password step. The activation
response expires the enrollment cookie, and `GET .../current` shows the HID
only if that response was lost and only for 15 minutes after activation, so
the completion screen asks the patient to save the HID. Until hid-system sends
it to the verified contact (N2(a)), a patient with only a verified phone signs
in and resets the password with it.

The platform console's workspace is bound to the administrator who opened it,
held in memory only. A refresh or session read that answers for another
administrator ends the workspace with a notice and is refused as a 401, so no
request is repeated as them. Admin tabs announce on their own channel,
`hid-admin-session-change`, because platform cookies are separate, and re-check
`GET /admin/session` on an announcement, a return after 60 seconds or more, or a
back/forward-cache restore; sign-out first asks whose session the cookies carry
(see [Phase 4 Stage 2B](./PHASE_4_STAGE_2B_FRONTEND_SECURITY.md)).

Staff requests include `X-Facility-ID` and `X-Purpose-Of-Use` with the selected
facility context; patient self-service requests carry neither. The selected
facility must belong to the authenticated session; the backend checks the
header on each request. Admin routes use their
own platform permissions and are platform-scoped: the admin client never sends
`X-Facility-ID`, and the backend binds no facility to them even if one is sent.
`apps/patient-web/src/admin` is the authoritative Platform Admin UI. Since
Stage 3, one navigation map (`navigation.ts`) drives the sidebar, the overview
and the route guard, so an area and its sub-pages render, and request data,
only for the permissions that list it. The `apps/admin` app in hid-system is
legacy: it uses staff sign-in, which the Stage 2A admin endpoints no longer
accept, yet hid-system still builds it and routes `admin.healthidentitydirectory.com`
to it in Cloudflare (see
[Phase 4 Stage 3](./PHASE_4_STAGE_3_ADMIN_CONSOLIDATION.md)). UI permission gates
hide unavailable actions and render access errors, but do not replace server
authorization. Since Stage 2B the admin UI signs in to the separate MFA-verified
platform session (`/auth/admin/*`, `hid_access_admin*` cookies) and answers the
backend's `STEP_UP_REQUIRED` with an authenticator confirmation before repeating
the same command once; see
[Phase 4 Stage 2B](./PHASE_4_STAGE_2B_FRONTEND_SECURITY.md). Since the launch
alignment with hid-system `main` `8f3eff1` the user search and the principal
export send their terms, and the export its audited reason, in a JSON body
(`POST /admin/principals/search` and `POST /admin/principals/export`,
hid-system#76, A24), with the platform CSRF token like every platform cookie
`POST`. The registry holds no `GET` form of either, so no name, email address
or reason goes into a URL that browser history or an access log keeps. Being
`POST`s, neither is repeated automatically; the export keeps its download
transport and row headers. An Identity without hid-system#76 answers both
`404`, so the console is deployed with or after it.

The console's clinician verification queue (`/admin/clinicians`,
`admin/ClinicianApplications.tsx`; hid-system ADR-066, built against the
unmerged branch `claude/clinician-self-signup` at `fa58e2b`, re-checked at
`9e981e4`) is shown for
`platform.workforce.manage` and links an application by its ID only. It uses
the console's own pieces: the state filter in the address, the backend's
cursor per state, `useGovernedSubmit` (one Idempotency-Key per submission,
repeated only by the step-up), `If-Match` with the version shown, and a
reason on every command. The server's caller hints choose which panel shows
(step 1, step 2, reject); the commands decide. Step 2 is never offered to the
administrator who recorded step 1, whatever a hint says. Step 1 sends a live
code the applicant reads from their own authenticator, from a field with
`autocomplete="off"`, so the browser never offers the reviewer's one-time
code there. Every outcome reloads the application; a changed application
(`VERSION_CONFLICT`, or a step no longer open) is reloaded and said to have
changed, and a lost answer is reloaded and said to be unconfirmed; a step-1
refusal Identity makes before it checks the applicant's code keeps the form and
says the code was not checked. The words a
rejection shows the applicant come from the status page's own copy
(`decisionCopy` in `staff/clinician/copy.ts`), so the console and the
applicant read the same sentence.

The clinician pages make every change to the application details to the
current value (a state updater), so an answer that arrives late, such as a
facility search, never puts back what was changed while it ran. The status
page says an application page "closed" only once it has held a capability
(an email code was checked or the applications were read); a 401 before that
just shows the email form. A closed intake is answered before the capability
(hid-system `9e981e4`), so it does not show that the page is still open: the
status page reads the applications again after one. A capability's 30
facility searches never come back (`429 CLINICIAN_APPLICATION_SEARCH_LIMITED`,
no `Retry-After`; hid-system `7cd8038`), so once they are spent the search is
turned off and the page says how to get new ones: sign-up offers "Confirm
email again" (the details stay), and the status page says to close the page
and enter the email for a new code. A refusal that keeps a
form moves focus to the control that can deal with it, since the one pressed
was disabled while the request ran.

Clinical responses use `cache: 'no-store'`; screens show loading, empty and
error states for backend reads. `@hid/observability` handles redaction for
diagnostics. Public variables are checked for secret-like names and values at
build time: the portal's `vite.config.ts` runs `assertPublicEnvironment` over
the resolved `VITE_HID_` variables and refuses to build or serve, and the public
site checks when `RootLayout` calls `getEnvironment()` during `next build`. The
portal reads each public variable by name, never the env object whole, so only
the variables it names reach the bundle: most through
`apps/patient-web/src/publicEnvironment.ts`, and `VITE_HID_GOOGLE_CLIENT_ID`
directly in the Google controls. Clinical request/response bodies are not
intended for logs, public URLs or browser persistence. Provider facility
selection is held in portal memory and sent as `X-Facility-ID` on scoped calls.
Choosing a facility in the list only proposes it; Switch facility confirms it.
The portal keeps nothing about the facility in browser storage, except the
outreach group a tab chose, kept in that tab's sessionStorage so a login that
works at a hospital and at an outreach group lands back on the group after a
reload, while it is still one of the account's (`tabMemory.ts`, below). With
hid-system's per-sign-in facility contract (D-Eminence/hid-system#47: ADR-046;
open, not merged or deployed; hand-off C1; its migration 0080 must be
renumbered to 0085, since hid-system `main` gave 0080 to hid-system#48, 0081 to
hid-system#55, 0082 to hid-system#58, 0083 to hid-system#63 and 0084 to
hid-system#64), Identity keeps the facility a
sign-in chose and reports `facilitySelection` on staff sign-in, session reads and refresh, so a reload
shows the facility chosen. While it is unresolved (`reselect`: the chosen
facility is no longer available; `default` for someone with more than one
facility; or a value the portal does not know) the portal opens no page, shows
no sidebar, and asks where the person is working, with nothing preselected. An
Identity without that contract reports no field (`null` counts the same): the
portal then uses the facility `/auth/session` resolves (the primary one, else
the first by name) at load and sign-in, as before. So the chooser, merged into
`main`, works with hid-system `main` today and needs nothing from hid-system#47
to run. Either way, a tab keeps its in-memory facility across a refresh or
session check only while it is still among `actor.facilities`. When it is gone,
the tab closes the open page and patient and asks again; it never adopts the
facility the answer reports. The staff transport cancels any protected request
whose `X-Facility-ID` is no longer one of the session's facilities
(`setStaffSessionFacilities` and `assertStaffSessionFacility` in
`staff/session.ts`).

The browser keeps nothing about a person beyond the portal hint (`@hid/auth`):
no localStorage, sessionStorage, IndexedDB or Cache API, and no service worker
or push subscription except the one a patient turns on for phone and computer
notifications (B6, below). ESLint enforces each where it is used plainly,
through a property or by destructuring (`eslint.config.js`:
`NO_BROWSER_STORAGE`, `NO_INDEXED_DB`, `NO_SERVICE_WORKER`, `NO_CACHE_STORAGE`);
computed or aliased access is left to review. `NO_SERVICE_WORKER` is lifted for
exactly three files, `apps/patient-web/src/pushDevice.ts`,
`apps/patient-web/src/outreachShell.ts` and `apps/patient-web/public/sw.js`;
every other rule stays on in each. `NO_INDEXED_DB` is lifted
for exactly one file, `apps/patient-web/src/ehr-blue/departments/outreach/offlineQueue.ts`
(open sign-up on outreach., plan PR-5): at an outreach group, and at a
hospital's outreach team for a membership that may register people (owner, 14
December 2026: "outreach ... suppose to work 100% offline"; the hospital keeps
its own registration form and its Health ID linking), every new
registration is kept there before it is first sent, so a reload or a closed tab
while it is saving loses nothing, and one that could not be sent (no network, a
timeout, or Health ID briefly unavailable) stays; each is kept in IndexedDB with its command, keyed by its `localCommandId` (also its
Idempotency-Key, so sending it again registers the person once), for the account
and facility that saved it, and sent again, oldest first: when the page opens, when
the network is back, when the page is shown again, after a registration Health ID
took, and every 30 seconds while any waits and the page is shown (or, after a
session ended, once the person signs in again). One that Health ID can't take just
now (a server fault) waits without holding up the others, and is tried after them
next time; too many requests, or Health ID unavailable twice in a row, ends the
round, so a struggling Health ID is not sent every waiting registration every 30
seconds. No connection, a timeout, a send stopped as the session ended, or a
sign-in needed also ends the round, and none of these marks it refused. One
registration is sent by one sender at a time: the form, "Send now" and the retries
in a tab, and the tabs of a browser, each claim it first (Web Locks, or where a
browser has none a lock in localStorage holding only its random command id, a
random tab id and an expiry of 60 seconds). A registration the list already holds
is shown once, as its row. It is taken off the device when Health ID answers the
form with a refusal the person corrects there. It is deleted as soon as Health
ID takes it, when the person removes a refused one, when the account that saved
it signs out on that browser, and after 14 days: as a session starts, whatever
page is open, the staff app first sends what this account kept that is past its
14 days, then clears what is left past them, and only opens the database where
one already exists (`sweepOutreachQueue`). This account's own that can still be
sent is cleared only once Health ID has answered about it past those 14 days, so
nothing is cleared for want of signal; another account's past its 14 days is cleared, never sent.
A date the device's clock got wrong is not taken as an age (`waitedLimit`): what
is dated from a time the clock was behind what it had read before (`noteClock`),
from before anything could be kept, or ahead of now has 14 days from when it was
first looked at with the clock right. Nothing is cleared by a device's clock that is
more than a day from the time at Health ID as last heard (`noteHeard`, from the
`Date` of every staff answer). While an answer shows it to be so far off
(`clockKnownWrong`), the 14 days are counted by Health ID's time instead, from the
first look that finds an answer heard since the entry was there (`waitedAtHealthId`): never
sooner than 14 days after it was saved, and later on a device seldom opened. A
device opened again after longer without signal clears nothing until it hears from
Health ID again. What someone kept for an outreach group they no longer work at can't be sent, and is cleared past its 14 days once two answers at
least an hour apart did not show the group, or 14 days have passed since one that
did not and none since has shown it (`accessSurelyEnded`; both by the time at Health
ID). While the device's clock is more than a day wrong it goes 14 days after that first
answer (`accessEndedLongAgo`).
On the sign-in page nothing is sent, and only that is cleared. What was cleared is said to its
owner on the Outreach page until they have read it (a count of registrations and
people by account id in localStorage, `noteCleared` in `tabMemory.ts`). A paused
outreach group, or Outreach switched off for a time (423), is never a refusal:
everything waits and goes once it is back on.
Health readings are kept too, under the same rules (owner, 14 December 2026:
"outreach. suppose to work 100% offline"): at an outreach group and at a
hospital's outreach team, health
checks saved with no signal (no network or a timeout), or answered "can't take
it just now" (a server fault, 408 or 429, as a registration waits for), for a
registration Health ID holds or one
still waiting on the device, are kept in IndexedDB, in a database of their own
(`hid-outreach-offline-checks`, never beside the registrations, so a tab running
an older build never sends them as a registration and no version upgrade is
needed), one entry per account, facility and registration, keyed by a random
entry id. Each holds the exact body to send, its Idempotency-Key and the version
it was typed on, and is sent in the same rounds and by the same rules as the
registrations: a registration's checks straight after Health ID takes it (they
are rewritten to name the case it made before the registration is taken off the
device), then the rest, oldest first, each claimed first under a lock named only
`hc:` and its random id. Checks typed with no read, or after a send whose answer
was lost, are read against Health ID first (a screening equal to what they were
typed on is taken as their base, so the volunteer's own earlier save is never
mistaken for someone else's). Checks someone else saved first are put on top
of theirs group by group (`rebaseInput` in `screening.ts`; the owner, 17
December 2026: several people save the same registration at once or in turn,
and no save is lost or blocked): each group of fields this device changed since
it typed them (a blood pressure's two numbers, a blood sugar's reading, unit,
timing and meter limit, and so on) goes on top of what Health ID holds whole,
every other field stays theirs, medicines are merged, and they are sent once more
on the version read with a new key. Where one side's changes to a group hold the
other's (their "referred" yes, this device's yes with where to; their reading with
fasting, this device's same reading with no timing), the fuller one is taken and
nothing needs checking. Only when someone else changed a field of the same group
to something else, or each changed a different part of it, do they wait, "Needs
checking", for the volunteer. Checks whose
registration is not on the device (Health ID refused it, or it was removed) are
judged so only from a list of registrations actually read, from the same kind
of store, and wait again once their registration is found; they can be shown
read only, to write down, and moved to the person's new registration on the
device, to be sent after it as a first save with a new key. The registration
form's own send does what a round does: taken, its checks are rewritten to the
case before it is removed; refused, it is removed and its checks stay. They are
deleted once sent, when the account that saved them signs out on that browser
(the sign-out question lists them, and names those that couldn't be sent), with
their registration when it is removed (its button says so, and asks first), and
after 14 days from when they were first kept, as the registrations are; nothing about them is logged but fixed codes
(`OUTREACH_CHECKS_STORE_UNAVAILABLE`, `_READ_FAILED`, `_REMOVE_FAILED`,
`_SWEEP_FAILED`), and no reading is ever put in an address, a log or
telemetry. A case's checks last read are kept in the page's memory only (never
storage) to show when it is opened again with no signal, and are forgotten on
sign-out. Readings are more sensitive than registration details: this change
needs the DPO's review as well as the owner's sign-off before release.

The health checks outreach-api 0170 added (owner, 17 December 2026; the
clinical lead's review of that day, "approve with changes": breathing rate,
oxygen level, haemoglobin or PCV, urine protein and glucose, total cholesterol,
and a meter's LO or HI for haemoglobin, cholesterol and blood sugar) are
ordinary health checks: kept on the device and exported like the rest, but drawn
and sent only where Outreach names them in the screening read's `offers.fields`
(kept for "No signal" mode as `screeningOffers`, field names only), so an older
Outreach is never sent a key it refuses and a save that leaves one out leaves
Outreach's value as it is. The page's two prompts, FLAG (a clinician sees them
before they leave) and REFER TODAY, are worked out from the registration's age
and sex and never saved; every line is in
`apps/patient-web/src/ehr-blue/departments/outreach/clinicalLines.ts`. The
clinical lead's sign-off (17 December 2026) confirmed the breathing rate line at
6 to 11 years, and on the same day the meter LO and HI advice: a blood sugar
meter's LO is a REFER TODAY with emergency advice (sugar by mouth now if awake
and able to swallow, recheck in 15 minutes, hospital now; drowsy or unable to
swallow is an emergency), its HI a REFER TODAY (hospital today, sooner if
vomiting, drowsy or breathing fast); a haemoglobin meter's LO is a REFER TODAY
and its HI a FLAG (usually an error: repeat it); a cholesterol meter's HI is a
FLAG (see a clinician) and its LO no prompt.

The clinical lead's final check of health#399 (17 December 2026, "release after
these small website fixes"), in `clinicalLines.ts`: a typed blood sugar under
3.0 mmol/L (54 mg/dL) gets the meter LO's REFER TODAY advice and 20.0 mmol/L
(360 mg/dL) or more the meter HI's, in her words; at age 0 (whole years can't
tell 6 to 11 months from under 6 months) the haemoglobin meter's LO, a
haemoglobin under 7.0 g/dL or a PCV under 24 % is REFER TODAY and any other
haemoglobin or PCV reading gets her FLAG ("Under 1 year: haemoglobin and PCV
aren't judged automatically. A clinician should look at this reading before
they leave."); and her "can follow" items: a breathing rate of 8 or under is
REFER TODAY at any age, with a FLAG under 20 at 1 to 5 years and under 25 under
1 year beside the fast-breathing lines, and children's PCV lines (WHO: 6 to 59
months under 33 %, 5 to 11 years under 34 %, 12 to 14 years under 36 %).

Nothing left empty stops a health checks save (the owner, 17 December 2026:
"Just make sure no field is required not to be able to summit. Cause multiple
people can be imputing things on the same simultaneously or after the other.
They should be able to save at any point"). A blood sugar reading or a meter's
LO or HI saves without fasting or random (the timing then not known; outreach-api
0170 relaxes 0118's glucose check to match), "referred" yes saves without where
to (0170 relaxes 0118's referral check the same way), and a cholesterol's unit
is preselected (mmol/L) with no "Not recorded" choice, so a reading never lacks
one (no mg/dL cholesterol falls in the mmol/L range). A blood sugar's unit is
never preselected and starts at "Not recorded" (the clinical lead's blocker,
hid-system#258, 17 Dec 2026): a mg/dL meter's severe low (20 to 40 mg/dL) falls
inside the mmol/L range (1.0 to 40.0), so a preselected mmol/L read it as very
high blood sugar and saved it so: a blood sugar typed without its unit gets no
advice. A part that means nothing alone (one blood pressure number, a blood
sugar without its unit) or a value Outreach can't take is still marked, and the
rest saves without it, as before. A save that meets someone else's (412
`VERSION_CONFLICT`, 409 `OUTREACH_SCREENING_EXISTS`, 428) reads theirs again at
once, puts this volunteer's changes on top (by groups of fields saved together,
as on the device: a group this volunteer changed is taken whole, never mixed, so
a reading never goes with the other station's unit or a top number with their
bottom one; a unit, timing, clinician's name or "referred to" with nothing it
belongs to counts as unchanged; medicines merged) and sends that with a new
Idempotency-Key, saying "Someone else saved health checks for this person too.
Your changes are saved on top of theirs." and, for a group both changed
differently, that this volunteer's replaced theirs (one both changed to the same
value is not named); only after two more clashes, or with no signal to
read theirs, does "Show their checks" stay for the volunteer. No label on the
Outreach screens says "optional": a field with no mark is one.

A Health ID at outreach (`CreateHealthId.tsx`; outreach-api 0119 and 0120) is made
by a code sent to the person's email, or with no email, when the answer carries a
claim code, once, for the slip. Under 18 (owner, 30 December 2026) it is always
made with no email and has no claim code: the parent or guardian agreed at the
registration, so nothing more is asked, and the sign-up QR code is not offered.
Whether someone is under 18 is judged by the age as saved now, which can be
corrected; whether a claim code was ever given, by the registration's
`healthIdStatus` ("made" for none, "unclaimed" for one). At a hospital, where
Outreach makes no Health IDs, and while an Outreach answers 422
`OUTREACH_HEALTH_ID_UNDER_18`, the card says that none can be made here yet for
them, the QR code is there for the parent or guardian, and the slip says where they
can get one later.

Sensitive tests (outreach-api 0171: the HIV, hepatitis B, C and A and syphilis
rapid tests, a urine pregnancy test, and genotype, the owner's "give genotype
its own protected field") have their own section (`SensitiveTests.tsx`), their
own route and their own place on the device. On Health ID Outreach's own site
(outreach. hosts: the outreach group's phones) a save with no signal, or one Health
ID can't take just now, is kept on the phone automatically and sent when signal
returns (owner, 17 December 2026: "the save on the device should be auto"; the
DPO had approved "On the phone, they are kept only until sent, like the other
checks"). They follow the health checks' queue design (`sensitiveQueue.ts`,
sent by `offlineQueue.ts`'s rounds): IndexedDB, for the account and facility
that saved them only, at most 14 days (each result from the day it was typed, or
last changed: one typed later for the same person has 14 days of its own),
removed once sent and on sign-out (the sign-out question counts those waiting
and those that need checking), sent with an Idempotency-Key and If-Match, on the
version they were typed on only where this version of the site wrote it for that
very body (else Health ID is read first), checked test by test against someone
else's save, and "Waiting to send" while they wait. They are kept in a database of
their own (`hid-outreach-offline-sensitive`; ESLint lifts `NO_INDEXED_DB` for
`sensitiveQueue.ts` alone for it), never mixed into the health checks' or the
registrations'. Beside a person's name (their card, a registration waiting on
the phone) the page says only "More results waiting to send", with no count (the
clinical lead's final check of health#399: a count beside a name says they had
an HIV or pregnancy test); the counted line "Sensitive results waiting to send:
N" is only in the queue panel's list, which names nobody, and in the sign-out
question; never which tests or their results. Kept results are checked test by
test against someone else's save, by one rule for the page and the phone's own
sending (`judgeResult`): only a test someone else recorded with another result
since needs checking, and it stops alone. The same result recorded by two people
is one result: both people's follow-up ticks are kept, two places they were
referred to are joined, and the names typed here go on it only where they were
typed here. A save is written on the phone before it is sent, so closing the app
or the session ending during it loses nothing. With no signal, a registration
Health ID holds says that its earlier results can't be shown, never "Not
recorded". Results are shown only
when a registration is opened, and only the account that typed them sees
results kept on the phone again, on that registration. A registration still waiting on the phone can have results
too: they are sent after it, and results saved again for it after this page sent
it go to the case Health ID made for it; results left under a registration that
is no longer on the phone (sent from another page, or deleted) are said "not
sent", never "waiting to send", until they are deleted. The tests offered (codes only, never a result) are
kept with "No signal" mode's facts on that site only, for an account that may
record them. On the hospital EHR's site (ehr. hosts: shared desktops, the
clinical lead's safeguard) they stay online only: with no signal the section
says "Needs signal. Record this result on paper for now." No sensitive result
goes to sessionStorage, localStorage, this tab's drafts, the page's memory of
what was last read, telemetry or error reports (fixed codes only); only the
codes of the tests offered are kept with "No signal" mode's facts on outreach
hosts. Results are left out of exports, the slip, the readings, the totals and
every note.

Every test is on for every outreach group and hospital or clinic, existing and
newly signed up, with no switch-on step (owner, 17 December 2026, DPO signed:
"Auto Switching a test on for all groups signup, no separate switch on should
ne required"). This supersedes the earlier per-facility switch-on conditions
(both approvals, a named trained HIV testing counsellor and the referral
clinics recorded first). The clinical lead signed off on 17 December 2026 ("yes,
with one blocking condition"), asking that every HIV, syphilis, hepatitis B and
C result name who tested and counselled with a tick that they are trained. The
owner decided the same day that trained-tester status is not enforced in the
app, because the organisation verifies its testers itself ("Remember "trained
tester" rule should not be enforce. Not trained tester required cause they are
all with our own verification methods"): there is no "trained" tick, and
"Tested and counselled by" (`counsellorName`, 1 to 100 characters, may be the
tester) is an answer like any other; `testerTrained` is never sent. The owner
then widened it: nothing a person leaves empty stops a save ("They should be
able to save at any point"): the tester, HIV pre-test counselling, a reactive
or positive result's follow-up (given in person, post-test counselling, where
referred), who agreed and the guardian's name are all answers, and the page
still shows each prompt and all the advice. And: "Remove the consent tick, the
age tick box at the registration covers it": the agreement given at
registration covers the sensitive tests, replacing the agreement a test the DPO
had approved (the DPO is being told). There is no tick a test; "Who agreed"
stays as an answer, and a result is sent as agreed to (`consented`, with the
notice's version) when it is answered. The registration notice now says, in one
plain sentence, that today's checks can include tests such as HIV, hepatitis,
syphilis, pregnancy and genotype, and their results are written down too
(version `outreach-notice-2026-12-30`; Outreach takes any version of its shape,
so no backend change). Only a value Outreach can't take (a name over 100
characters) is marked. A save that meets someone else's (412, 409
`OUTREACH_SENSITIVE_TESTS_EXIST`, 428, or the key used) reads theirs and sends
only the tests this volunteer changed on top, with a new key; a test both
recorded differently keeps this volunteer's result, and the page names it.
Under 18 (confirmed) a parent or legal guardian agrees, never a caregiver who
isn't one, with no "mature minor" exception: "Who agreed" offers only them; with
no parent or legal guardian there, the page says to refer them to an
adolescent-friendly testing service. The sensitive-test notice is version
`outreach-sensitive-notice-2026-12-17c`: the clinical lead's final check of
health#399 gave its words "Only your outreach team and the nurses and
clinicians caring for them can see these results." and, where results can be
kept on the tester's phone (Health ID Outreach's own site), "With no signal,
they are kept on the tester's phone until they are sent, at most 14 days." A
pregnancy test is offered at ages 10 to 55 unless the registration says male (a
registration's sex defaults to not known and can't change, so a female-only
rule left women out; outreach-api 0171 refuses one only for a male). The
final check's other advice: a reactive syphilis result in a pregnant woman
leads with "She is pregnant: treat today or refer to antenatal care today.
Don't wait for a confirmation test." with no confirmation line, and a woman
with no pregnancy result gets "If she is pregnant or says she is: ..." the same;
a reactive HIV result under 2 years says it can be the mother's antibodies and
to refer today for early infant diagnosis (an HIV PCR test), and elsewhere that
"a trained HTS provider confirms it" (advice only, never a requirement). The
export leaves out a "Genotype: X." written at the start of "Outcome or advice"
before 0171. A
genotype always says it is a screening result (SS and SC confirmed at the
clinic, AS and AC by electrophoresis or HPLC), CC says to see a clinician
(haemoglobin C disease), and at age 0 that under 6 months a result can mislead;
a hepatitis A IgM result says "See a clinician today (recent hepatitis A
infection)", never that it needs a confirmation test. The
database owner keeps an emergency off list per facility
(`outreach.sensitive_test_settings`): Outreach offers a facility's tests in the
screening read's `offers.sensitiveTests`, and refuses a result for a test
switched off there (`OUTREACH_SENSITIVE_TEST_OFF`, said in fixed words). The
section is drawn only for a membership holding `outreach.sensitive-test.read`
(`.write` to record). The clinical lead advised limiting who reads these
results to the tester or counsellor and the clinicians caring for the person,
and the owner chose all outreach group members (17 December 2026, relaying the
DPO: "let any outreach groups can now with no tester expilicity requires as we
already have system examining all outreachs that will be running on our
platfrom"). outreach-api 0171 grants both permissions to clinicians and nurses
at hospitals and clinics and to every outreach group member, organisers and
volunteers (`outreach_volunteer`) alike, with no tester role required. Open
hid-system#351 (its 0174 pins the volunteer's permissions to 0115's three
codes) must accept these two codes as well before it lands; its author is
changing it.
Receptionists, admins and organisation admins do not hold them. The website no
longer writes a genotype into "Outcome or advice"; a genotype typed there before
this release stays there as the text it is (blood group stays at the start of
"Outcome or advice" as before), and the free-text fields say not to write test
results like HIV, hepatitis or genotype in them.
At a hospital's outreach team this works while the EHR workspace is open: a
save that can't reach Health ID, or that Health ID can't take just now, is kept
and sent by the open page. The open workspace's session check still locks it
when it gets no answer, as before; what is kept stays on the device meanwhile
and is sent once the workspace opens again. Since the owner's decision of 14
December 2026 ("yes make hospital EHR open offline too"), the hospital EHR site
also starts without signal for a hospital outreach team member, and for nobody
else: when the session can't be read for want of a connection, and the last
session confirmed on that browser, under 24 hours old, was this account's at a
hospital where it may register people (`outreach.registration.write`), the EHR
opens Outreach alone in "No signal" mode (below), from whatever EHR page was
opened. Only no connection at all opens it there (the browser offline, or no
network: a fetch that failed): a slow session read waits as before, and a read
that timed out (the HTTP client's 15 seconds per attempt, retried) or Health ID
unavailable (408, 429, 5xx) says "Session unavailable" with Try again, so the
EHR with any signal behaves as before. In "No signal" mode the same holds for
its own signal check: a timed-out read there is signal, and the start-up then
says "Session unavailable" (Outreach's own site is unchanged: there a timed-out
read or Health ID unavailable keeps or opens "No signal" mode). Every department, patient record and
other page of the EHR needs signal and says so; nothing clinical opens or is
kept. Once Health ID answers, the session is read again and the EHR goes online
on its Outreach page, which sends what waits, when this account kept something on
the device there; otherwise on the page that was opened. Anyone else opening the EHR with no signal gets the start-up as
before ("Session unavailable", or the browser's own offline page where no
offline app shell runs). A hospital membership that only reads registrations
opens nothing on the device. The Outreach page says so to hospital staff (the
"Saved on this device" panel: sent while the EHR is open with signal; once the
facts are kept on that browser and the offline app shell runs, that with no
signal the EHR opens Outreach only for 24 hours after the session was last
checked there, and otherwise, as before, that it can't open again with no
signal; and a locked workspace keeps what is saved until Try again), and
its numbers count what waits here only while any does.
Hospital exposure, beyond an outreach group's: before this change a hospital
kept nothing in the browser. Now, for every hospital membership that registers
people, each registration is kept in IndexedDB before it is first sent and one
that fails stays, with its health readings and up to 2000 characters of free-text
notes (a hospital's form has no outreach group's "no health results in notes"
rule). Hospital workstations are often shared. A session that ends without a
sign-out on that browser (an idle 401 and the session-ended screen, a locked
workspace left, a staff member walking away, or a sign-out from the staff
invitation page, which signs out without the sign-out question) leaves what is
kept in that browser profile for up to 14 days; it is scoped to the account and
facility that saved it (nobody else's session lists or sends it), but it is on
the disk. Sign-in lands hospital staff in the EHR, not on Outreach, and only the
Outreach page and the sign-out question say anything waits, so an unsent hospital
registration can be cleared after 14 days without anyone having seen it (its owner is told
the next time they open Outreach on that browser). The
hospital extension therefore needs the DPO's sign-off, as well as the owner's,
before release, as the readings do. `NO_BROWSER_STORAGE` is lifted for exactly one more file,
`apps/patient-web/src/ehr-blue/departments/outreach/tabMemory.ts` (the owner's
"no hassle" rule for field work, 14 November 2026): at an outreach page, what this
tab must keep across a reload goes in sessionStorage (kept through a reload of the
tab, gone when the tab closes), keyed by account, and signing out removes it all:
health checks typed and not saved yet on one registration (until saved; never in
localStorage), a New registration half typed at an outreach group, by account and
facility (what was typed, the language and how the person agreed; until it is
saved, kept on this device or sent, or cancelled, and for an hour at most after it
was last changed), a Health ID being made with an email code (that a code was sent and
when, the email typed and the Idempotency-Key in use, never the code), a claim code
just made with no email or phone, for 15 minutes, so the slip can still print it
after an accidental reload (the screen does not show it again), the outreach group
this tab last chose, and the tab's own random id. Its only localStorage values are
the send lock above and, until its owner has read it, how many registrations and
people's results were cleared past their 14 days (counts by account id, nothing of a person), what this device's
clock read (`noteClock`: times and random ids), the time at Health ID as last heard (`noteHeard`),
and, while something unsent of theirs is kept, whose access to which outreach group has ended and since when
(`noteAccessEnded`: account and facility ids). This is a reviewed exception for field work with patchy
networks; it needs the owner's sign-off before release.
Outreach with no signal (owner, 13 November 2026): on Health ID
Outreach's own site, for an outreach group's members, and (owner, 14 December
2026) on the hospital EHR's site, for a hospital outreach team member who may
register people there (`offlineStartFor`), and nowhere else, `NO_BROWSER_STORAGE`
is also lifted for exactly one more file,
`apps/patient-web/src/ehr-blue/departments/outreach/offlineStart.ts`, which
keeps in localStorage (one copy for every tab; an older per-tab copy in
sessionStorage is deleted when seen) the last confirmed session's few facts that
open Outreach in "No signal" mode when the session can't be read for want of a
connection: the account id and display name, the outreach group's or hospital's
id and name, whether Outreach takes the health check fields, and the running or
coming registration campaigns the volunteer is in, with their dates. Never a
token, a cookie, an email address, a permission or role list, or anyone
registered. They are deleted after 24 hours from the session last confirmed, on
a deliberate sign-out (as soon as the sign-out is decided, before Health ID is
asked, so a sign-out made with no connection, or from a locked workspace whose
session can't be confirmed, still deletes them though the sign-out itself fails
and says so), on "Sign out of this device" in "No signal" mode (below), when
Health ID answers that the session ended, when another account's session is
confirmed on that browser, and when the confirmed session no longer includes
that outreach group or, on the EHR's site, no longer may register people at
that hospital (`offlineStartFacilityIds`, on any full read of the session).
"No signal" mode sends nothing: new registrations and health checks go to the
queues above, and are sent once the session is read again for that same
account. This is a reviewed exception for field work with patchy
networks; it needs the owner's sign-off before release.

"Follow-up needed" (hid-system#447, `OutreachFollowUps.tsx`; the contract's 48.8.1): nothing left empty stops a
save, so this list is what keeps a reactive or positive result from being forgotten. It shows the people whose
result is saved with its follow-up not recorded yet (the result given in person, post-test counselling, where they
were referred), longest first, to a membership holding `outreach.sensitive-test.read`. It never says which test,
the result or how many, and it says whom it can show (the campaigns this membership is in, and people in no
campaign). It is read only when a person opens it or presses Refresh, stays in the page's memory while it is on
screen, and is let go when it is left. While the phone holds sensitive results that were not sent, or its storage
can't be read (`keepsSensitiveHere`), it never says that no one is waiting. Its button goes for ten minutes once Outreach has answered 404 (`outreachServed.ts`).

A person opened from it has a page of their own (`FollowUpTests.tsx`), online only: it reads
`/outreach/registration-cases/{id}/sensitive-tests`, shows the result and takes the follow-up, and saves straight to
Health ID. Nothing of it is written to the phone, and none of it goes through the queue above; a save that fails or
gets no answer leaves what was typed on the page, says so, and is asked about before the page is left. A save
replaces a whole result, so `followUpSave.ts` lays only what this person typed over what Health ID holds by then:
what a colleague cleared or corrected since stays as they left it, a change to the very thing typed here is shown and
asked about once, a result changed or withdrawn meanwhile is never put back, and after a save with no answer what
Health ID holds is read before anything is said or sent again. Where that is what such a save sent, a colleague may
have recorded the same, and nothing Health ID answers tells which: the page asks then too, without saying whose it is.
Nor does it say so where this person may have saved from elsewhere: before the site was opened, in another tab, or from
the phone's own queue (`followUpOwn.ts`). While a save with no answer may still get there and change what is recorded
now, the page says that, and asks before it is left.

On the hospital EHR's site, where workstations are often shared, the facts (an
account id and display name, the hospital's and its campaigns' names) stay in
that browser profile for up to 24 hours after the session was last confirmed
when nobody signs out, and whoever opens the EHR in that browser profile with
no connection gets that account's "No signal" Outreach. What it shows, and
opens, is that account's registrations waiting on the device: each person's
personal details as typed (name, sex and age, and where taken a phone number,
area and notes) and their health-check readings and notes. The person at the computer can
discard them, and can add registrations and health checks that are kept as that
account's and are sent as that account once that account's session is read
again in that browser (by a reload with signal while its session still holds,
or by that account signing in again). A locked EHR workspace does not prevent
this: the lock hides the open page, but a reload with no connection opens "No
signal" mode from the facts. Nothing from Health ID opens (no record, list or
department). The facts go: on a deliberate sign-out, even with no connection
(above); on "Sign out of this device", which "No signal" mode offers on the EHR's
site (it asks first, as the sign-out question does, while something of that
account's waits on the device, without "Send now" as nothing can be sent: "Stay
signed in" keeps everything and stays in "No signal" mode, "Sign out and delete
them" deletes what it listed, as the sign-out question does); 24 hours after the
session was last confirmed; when Health ID answers that the session ended; when
another account's session is confirmed there; and when the membership no longer
may register people at that hospital. With no connection, "Sign out of this
device" cannot reach Health ID: the browser then keeps only that account's id
(`hid-outreach-signed-out-offline`, offlineStart.ts) until a session read
answers, and the next start-up or session check that finds that account's
session in the browser with signal ends it on Health ID before anything opens,
without asking anything (another person may be at the computer; anything of that
account's still on the device stays scoped to it, as after any sign-out). Any
other answer (no session, another account's, a sign-in) deletes that id. After
"Sign out of this device" the tab says "Signed out of this device" and that the
session ends with Health ID the next time the EHR opens there with signal, with
"Sign in again" (which, with signal, ends that session and opens the sign-in).
The sign-out reaches the browser's other tabs too, at once (on the channel
between tabs, and from the storage change itself where a browser has no
channel): another tab in "No signal" mode whose facts are gone (after "Sign out
of this device", or a sign-out with signal, a session end or another account's
sign-in there) closes, so it no longer lists that account's waiting
registrations or lets anyone add to them, and runs the start-up again, which
with no connection ends on the same "Signed out of this device" screen. A tab
whose workspace was open for that account since before the outage closes too:
with signal its session is ended on Health ID and the sign-in opens; with no
signal, or no answer, it closes as signed out on this device, never left open or
merely locked. The same code serves Health ID Outreach's own site, where a
sign-out in one tab closes "No signal" mode in its other tabs. This
extension needs the DPO's sign-off as well as the owner's before release. The portal's pages keep each read's last answer
in memory for the patient signed in (`apps/patient-web/src/resourceCache.ts`),
so a page opened again shows it at once while it reads again; it goes as that
patient signs out or another account signs in, and is never written to browser
storage. The portal can be
added to a home screen: a web app manifest
(`apps/patient-web/public/health-id.webmanifest`, named Health ID, standalone,
theme colour the tokens' brand, `start_url` `/` so that each product and admin
host opens its own workspace) and the public site's icons
(`apps/public-web/app/icon.png` and `apple-icon.png`, copied to
`apps/patient-web/public/icons/`), linked from the shell for the tab and the
home screen, and 192, 512 and maskable 512 icons for installing it as an app
(B6; made once from the 180 px mark). Its `id` is `/`, which deliberately
continues the identity of an earlier HID app installed on the same host.
The Notifications page offers "Install the Health ID app" where the browser has offered
installing (`beforeinstallprompt`, held in memory), and the Home Screen steps on
iPhone and iPad. Nothing is available offline, except Outreach on Health ID
Outreach's own site and on the hospital EHR's: an installed app that cannot
reach the network shows the browser's own offline page. On Outreach's site
(outreach. in production and staging), the page registers `/sw.js` as it starts
(`outreachShell.ts`, a chunk of its own), and the worker adds `/sw-outreach.js`,
the offline app shell (a worker that can't load it is never put in place there:
the one before stays, and the next opening tries again): a page opened is the network's own answer whenever it
comes within 4 seconds (8 while a new release waits), else the app's page last
kept; the build's
content-hashed `/assets/` files are kept as they load and served from that copy.
On the hospital EHR's site (ehr. in production and staging; owner, 14 December
2026) the same worker and shell run, but the page registers them only from the
Outreach page once it has kept the offline facts for a hospital outreach team
member. Nobody else's visit registers it, but once registered it stays in that
browser profile for everyone who uses it afterwards (after sign-out, after the
facts are deleted, after the membership ends: nothing unregisters it, as the
same `/sw.js` is the push worker's registration), keeping only the build files;
with no connection at all such a profile then shows the app's start ("Session
unavailable" without facts) instead of the browser's offline page. There, a page opened is
always the network's own answer, however slow, and the app's page last kept
(`/provider/clinical`'s) is used only when there is no connection at all, so the
EHR with any signal is exactly the release the network serves. Either way it
keeps nothing else, never an `/api/` answer (no patient data, no clinical
answer), another site's page or anything typed, in one versioned cache whose
older versions are deleted as a new worker starts; a new release's page
waits beside the one kept and takes its place once Outreach has opened in it with
every file it loaded kept (the page says so), and the files only the old one used
are then deleted. Until then the old one still opens with no signal. On the
EHR's site this holds only where Outreach was opened in the last 14 days;
elsewhere the newest release is kept as soon as the files its page names are. A
device too full for both keeps the old one alone, with the files it is known to
use (listed on it once Outreach has opened with it), and all the rest is given back.
The launch build check (`inspectOutreachShell`) refuses a shell that does more. Each app also serves
`/service-worker.js`, which no
Health ID page registers: when the browser checks a worker that hid-system's
earlier apps registered on a host (scope `/`, caches named `hid-…`) for an
update, this script replaces it, deletes those caches and unregisters itself.
It serves and stores nothing and reloads no page itself, but it takes over at
once, so an open page of hid-system's EHR, which reloads when its worker
changes, reloads once, as on any EHR release.

Phone and computer notifications (B6; hid-system 0097, contract
b6-contract.md) are payload-free Web Push. A patient turns on "Notifications on
this device" on the Notifications page; only that click asks for notification permission (a
permission another app left on the host is not consent). `pushDevice.ts`, a
chunk of its own loaded only then and at sign-out, registers `/sw.js` at scope
`/` and subscribes with Identity's VAPID public key; the subscription goes to
Identity (`PUT /identity/me/web-push/subscription`), which stores the endpoint
encrypted and binds it to that sign-in. A push carries nothing: `/sw.js`
listens for `push` and `notificationclick` only, shows the fixed "Health ID /
You have a new notification." (no item text, unlike hid-1.0) and opens
`/notifications`. It has no fetch handler and uses no Cache API, storage,
IndexedDB or network, so nothing about a patient is kept on the device; the
launch build check (`scripts/check-launch-build.mjs`, `inspectServiceWorker`)
refuses a build whose worker does more, or any other worker. Signing out turns
notifications off on that device (Identity is told, at most 2 seconds, and the
browser unsubscribes), and the server pushes only to a live sign-in. While
Identity's push is not configured, or on a backend before 0097, its routes
answer 404 and the Notifications page shows no device section. The browser vendors' push services learn
only that an empty message was sent to a browser, and when.

Papers from the pharmacy's counter: after a sale, Sell shows the receipt and a Medicine list (each medicine with its
strength, how many, the directions typed for it, the sale's date, the pharmacy and, for what needed a prescription, the
prescriber; no price, no customer's name and no Health ID), to print or to share (`pharmacy/printOrShare.tsx`). Both are
slips, printed through `print/printPaper.ts` as every paper is, one at a time. Share (`print/sharePaper.ts`) makes a PDF of the same paper on the
device (`print/paperPdf.ts`) and hands it to the device's own share list; where a browser can't share a file, the PDF is
saved on the device. The PDF is never uploaded, its file name holds the bill's or the receipt's number and nothing of a
person, and Health ID doesn't learn to whom, or whether, it was sent. The directions are in the page's memory only, never
in browser storage: the page says that the Medicine list is their only copy, and asks before the next sale and before it is
left while the list was neither printed, shared nor saved (Sign out doesn't ask).
A walk-in's laboratory result is given out through the server (`laboratory/GiveResult.tsx`), on paper or as a file shared the same
way, after two checks of the person. The server writes down who takes it, and the paper (`laboratory/handOverPaper.tsx`) is drawn from
its answer alone. A file is made only where both the server's `giveOut` and this page's own list (`onPaperOnly`, `laboratory/asFile.ts`) allow it.

Every button that prints a paper says so when it wasn't printed, on the page, in the same words (`print/notPrinted.tsx`:
`useNotPrinted`; prescriptions and letters take the words from there, and the counter keeps its own, as it also shares). The
line is a live region that is always there, and the next press takes it away. A paper left behind, its page closed while the
PDF was being made, never prints the page that is open now.

The Health ID card has no Print of its own: the browser prints the page it is on. It prints in its own colours in either
theme (`print.css`), and the person's allergies stand whole under it, as paper opens no list.

## Production requirements

Because the session cookies are host-only and SameSite Strict, the portal's
production origin must forward its own `/api/v1/*` requests to the gateway.
That forwarding must preserve cookies, CSRF and request headers. A direct
cross-origin call to the gateway is not an equivalent session deployment. The
public site also needs a production `/api/v1/*` route for pricing and demo
requests; its Next.js rewrite is development-only (hand-off D1). Since
hid-system#65 the gateway in staging and production also refuses, with
`403 CLIENT_ADDRESS_REQUIRED`, any request whose edge did not set `X-Real-IP`
to the client's address, so that forwarding must set it as hid-system's
Workers do.

Installing the portal and retiring an earlier worker need each host to serve
the built files as files, never the single-page fallback:
`/health-id.webmanifest` as `application/manifest+json`, `/icons/*.png`, and
`/service-worker.js` as JavaScript with `Cache-Control: no-cache`.
hid-system's frontend worker sets no-cache for a path ending
`/service-worker.js` from the asset response's URL, a branch its tests do not
reach. The script must answer `200` at the URL the earlier worker was
registered with, query included, with no redirect: a redirect or `index.html`
makes the earlier worker's update fail, so it keeps the host. Retiring needs no
CSP allowance (no Health ID page registers a worker); a CSP must allow
`manifest-src 'self'` (hand-off D1, D6). A HID worker on the apex,
`healthidentitydirectory.com`, outside Health ID's hosts, was observed on 2026-10-13 by Health-id's PWA audit with a read-only request to `https://healthidentitydirectory.com/service-worker.js`: 200 JavaScript, cache `hid-static-v2026-04-29-1`, served by Vercel, with `www` redirecting there; its scope was not seen.
hid-system's apex redirect would answer that path with a 308, so the apex must
instead answer `/service-worker.js` itself with this script, for months after
the switch (hand-off D1).

The portal build publishes no source maps (`build.sourcemap: false`, guarded by
`apps/patient-web/src/__tests__/buildConfig.test.ts`): hid-system's frontend
worker serves every asset unfiltered, so a map would be public.

This portal is not deployed. hid-system's Cloudflare configuration
(`infra/cloudflare/workers/*/wrangler.json` at `522fb2e`) serves `www` and
`staging` with hid-system's own `apps/web`, and each product host with its own
hid-system app. The provider recovery links on product hosts point to
`/provider/recover` on www. hid-system's own `apps/web` has the same fixed route
since D-Eminence/hid-system#41 (merged into hid-system `main` at `63201b1`, not
yet released), so the links work with today's hosting once a release carries
it, or once this portal serves www. On the `ehr`, `lab`, `pharmacy`,
`migrate`, `outreach` and `admin` hosts, in production and under `.staging.`,
exactly as hid-system's `infra/cloudflare/src/frontend-worker.mjs` names them,
`/` opens that product's workspace (`STAFF_PRODUCT_HOSTNAMES`,
`isPlatformAdminHostname` in `productHostname.ts`); only listed hosts match, and
the `ocr` hosts, hid-system's legacy redirects to `migrate`, are not mapped. The
Vite dev and preview servers answer the same hosts.

Since 2026-11-01 (owner: every product is its own site, with its own landing
page) the edge answers the `/` (and `/index.html`) of each product host and of
the patient portal itself, before the portal's own build sees it, and what it
answers depends on whether the browser holds a sign-in there. It only looks for a non-empty `hid_access_csrf` cookie, the
readable cookie Identity's sign-in sets for the whole sign-in (hid-system
`services/identity-api/src/auth/session-cookies.ts`, `AUTH_COOKIE_NAME`
`hid_access`); it never reads or checks it, and the app does the real check.

- On `ehr`, `lab`, `pharmacy`, `migrate` and `outreach`, someone signed in is
  sent (302) to `/provider`, the workspace's entrance. Anyone else sees that
  product's page from the public site (`/products/<slug>`), fetched from the
  public site's Worker through the `PUBLIC_SITE` service binding, with its
  links rewritten for the product site (its sign-in opens `/provider`, which
  asks for a sign-in itself), its canonical address set to the product site's
  `/`, and the public site's own static files it loads (`/_next/static/`,
  `/brand/`, `/icon.png`, `/apple-icon.png`) served through the same binding
  wherever the product site has no file of its own. The public site answers
  `/products/<slug>` for those five with a 308 to the product site, and its own
  product links point there (`PRODUCT_SITE_SUBDOMAINS` in
  `apps/public-web/content/site.ts`).
- On the patient portal (`app`, and `staging`), someone signed in gets the
  portal at `/`, as before. Anyone else sees the public site's `/patients` page
  (the Health ID Identity landing page), served the same way, with its
  canonical address left as `https://healthidentitydirectory.com/patients`,
  which the public site keeps and does not redirect. Its "Sign in" opens
  `/sign-in` and "Get your Health ID" `/enroll`; a link to the portal's `/` on
  it opens `/sign-in`, since `/` would show a stranger the same page again.
  A link to a section of the landing page itself ("How it works",
  `/patients#steps`; on a product site, `/products/<slug>#...`) stays on the
  page as `#steps`. The page's script follows it there itself and passes the
  click on already prevented, since the page's own router still holds
  `/patients#steps`, which on the portal is another page.
- Identity's cookies are SameSite Strict, so a browser that arrives from
  another site (a link in webmail, a chat app or a search result, or one
  another app opens in the installed app) sends none of them, and the edge
  answers the landing page even to someone signed in there. So the page, and
  the "not available" page below, first looks for a non-empty
  `hid_access_csrf` in `document.cookie` by the edge's own rule
  (`carriesCookie`, copied into the page) and, if it is there, asks for the
  same address again with `location.replace`, leaving out any fragment
  (`signInRecheck`). That request starts from the site itself, so the browser
  sends the cookie and the edge answers as for anyone signed in. Like the edge,
  the page never reads the cookie's value. A tab asks at most once in 10
  seconds (noted in `sessionStorage`; where that cannot be read or written, it
  does not ask), so a browser that shows scripts the cookie but does not send
  it shows the landing page instead of loading it again and again.
- Every answer at those front pages is `Cache-Control: private, no-store` with
  `Vary: Cookie`, so no browser or shared cache can hand one person's answer to
  another. Cloudflare does not cache a Worker's own answers (the Worker runs
  first on every request), and the portal's push worker (`sw.js`) and the
  public site's retiring `/service-worker.js` have no fetch handler, so neither
  can answer `/` from a cache either.

The gate above still sends a `/` the portal itself navigates to (in the
browser) to the workspace; every `/provider` address, the API route and the
admin site's `/` are unchanged. Without its binding, a site's `/` is, for
someone not signed in, a plain page saying it is not available right now, with
a sign-in link (`/provider`, or `/sign-in` on the portal).

The backend's current Turnstile service permits all three general login
actions (`patient-login`, `staff-login`, `admin-login`) together, and
enrollment and patient and staff recovery, only on
`www.healthidentitydirectory.com` or `staging.healthidentitydirectory.com`.
Each staff product host accepts only its own login action (`lab-login`,
`pharmacy-login`, `ocr-login` on `migrate`, `outreach-login`); `ehr` accepts
`ehr-login` and `staff-login`. Staff sign-in sends the current host's action,
and `staff-login` on `ehr` and elsewhere (`staffLoginAction` in
`apps/patient-web/src/productHostname.ts`). The `admin` host accepts
`admin-login` and `admin-reset`. Each product is its own site (owner,
2026-11-01): hid-system accepts `staff-reset`, `provider-enrollment` and
`staff-invitation` on every product site besides its own sign-in, so each
product site's sign-in links its own "Forgot password?", "Register" and
"Accept invitation" (`staffRecoveryHref`, `providerEnrollmentHref` and
`staffInvitationHref` in `productHostname.ts`). Sign-up, sign-in, password
reset and invitations are each product site's own, individually (owner,
2026-11-02). Facility sign-up on each product site offers that site's own kind
of facility only (`facilitySignUpScope`): `lab` a laboratory for Health ID
Laboratory, `pharmacy` a pharmacy for Health ID Pharmacy, `ehr` a hospital,
clinic or other provider for Health ID EHR, `migrate` the same facilities for
Health ID Migrate, and `outreach` the same facilities for Health ID EHR
(Outreach has no product of its own to sign up for); a plain line under the
facility type links the other kinds to their own site's sign-up, and "Your
account may already be ready" links the facility's own site's sign-in
(`facilitySignInHref`). Staging's portal and local builds still offer every
kind. Each product site's staff sign-in also points a patient to the patient
portal's own sign-in (`patientSignInHref`).

The production patient portal (`app`) serves patients only: its own pages are
`/sign-in`, `/enroll`, patient recovery and the signed-in patient portal. The
admin sites serve platform administrators only (`staffPagesOrigin`). No staff
page is served on either: every `/provider` page there opens the same page on
the product site it belongs on, at once, before any staff code loads or asks
for a session, in the app (`App.tsx`, `staffSignIn.tsx`, `staffPageElsewhere`)
and, for a full load of `app`, at the edge (a 302 with no cache lifetime that
keeps the path and query; writes are never redirected). The address picks the
site only where it names a product (`staffAddressProduct`, and `staffSiteOf` in
`frontend-worker.mjs`): a product's workspace (`/provider/laboratory` and so
on), facility sign-up for a laboratory or a pharmacy (`?type=`) or for one
product (`?product=`), or the staff sign-in returning to a product's workspace;
everything else opens on the EHR site. No product site sends any staff page
elsewhere, password recovery included. Staging's portal keeps its own staff
pages. The public site links staff sign-in and facility sign-up to the EHR
site, and "Setup Your Facility" for a chosen product to that product's own
site's sign-up (`APP_ENTRY`, `productSignUpHref`); only local development, with
no product sites, links the local portal's. The admin approval message sends a
new administrator to the recovery page of the staff site of the organization's
type. Every address is a fixed value and carries no return address.
Hosting patient sign-in, enrollment or patient and staff recovery on another
hostname requires a backend Turnstile allowlist/configuration change. No staging environment exists yet, and no live
end-to-end acceptance has been run. Backend defects and deployment decisions
are listed in [open questions](./OPEN-QUESTIONS.md).

## Shared interface contract

`packages/ui` holds the design tokens (`tokens.css`) and the shared
components. A `Field` gives its error, otherwise its hint, to the one `Input`,
`Select` or `Textarea` inside it as `aria-describedby`, joined with the
caller's own ids, and an error sets `aria-invalid` and the critical border.
That context is why these controls live in the `'use client'` module
`Field.tsx`: the public site's server components cannot use a React context,
and any `@hid/ui` module using a client-only React API must say `'use client'`
(`FieldDescription.test.tsx`). Form-control boundaries use
`--color-line-control` (3:1 on every light surface), status text the
`--color-positive-ink` and `--color-caution-ink` tokens (4.5:1 alone, or on
their own tint over white, `surface-sunk`, `surface-tint` or `brand-tint`), and
small text `--color-faint`; cards and dividers keep
`--color-line-strong`, and icons and fills the bright status colours. Shared
controls show focus with an outline, brand or critical. The ratios are computed
from the token values (`ColourContrast.test.tsx` in both apps). Focus after
actions and page changes is shared by both portals (`src/pageFocus.ts`), and
provider forms tie each refused value to its field
(`staff/useFieldProblems.tsx`).

## Repository and verification

| Path | Role |
| --- | --- |
| `apps/public-web` | Public website and commercial API flow |
| `apps/patient-web` | Unified authenticated portal with patient, provider and admin route groups |
| `packages/config` | Public environment parsing and validation |
| `packages/contracts` | Audited route registry, permissions and app boundaries |
| `packages/http` | Gateway transport and uploads |
| `packages/api` | Service clients and browser route guards |
| `packages/auth` | Principal and access models |
| `packages/observability` | Redacted diagnostics |
| `packages/ui` | Shared tokens and components; `Field`, `Input`, `Select` and `Textarea` in the `'use client'` module `Field.tsx` |

The root scripts provide `typecheck`, `lint`, `test`, `audit:boundaries`,
`build:public-web`, `build:patient-web` and `audit:launch-build`, which runs
hid-system's staging refusals for the portal build
(`infra/cloudflare/scripts/health-id-artifact.mjs`) over
`apps/patient-web/dist`. These are local code checks. A
successful build or mocked test does not establish that the backend routes,
cookies, Turnstile actions or real credentials work in a deployed environment.
