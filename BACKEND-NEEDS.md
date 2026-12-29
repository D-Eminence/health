# Backend needs from the UI/UX redesign

The redesign changes the frontend only. Where a screen needs something the backend doesn't serve yet, it's
listed here instead. The UI calls the proposed endpoint and says plainly when it isn't served.

## 1. Patient-added records: text (hid-system 0181), photos and files (0183)

**Where this stands (28 Dec 2026).** hid-system 0181 (PR #380, not merged) serves the records as
text only: the Save, the list (its first page in the records answer, the pages after it from
`GET /api/v1/ehr/me/patient-entries?before=`), the removal, both chats (source kind `patient_entry`, and `patient_entry_document` for a file on one, #381; origin `patient`)
and the staff chart's read-only list (`GET /api/v1/ehr/patients/:patientId/patient-entries`). The owner switched it
on after legal approval: on by default, `PATIENT_ENTRIES_ENABLED=false` for ehr-api switches it off, and then every
route answers `404 NOT_FOUND` and the records answer has exactly its old keys, which the website reads as "not served".
There is no website switch. hid-system main does not serve it yet. Photos and files (steps 2 to 4 below) are served by
0183 (PR #381, not merged) while `PATIENT_ENTRY_FILES_ENABLED` is not `false`; 0181 answers a Save that lists files
`422 PATIENT_ENTRY_FILES_NOT_READY`, and the website shows no photo step until a records answer says they are taken
(`patientEntryFiles: true`, "Served or not" below), which 0181 alone never does. Where their contract
(`docs/INTERFACE_CONTRACT.md` sections 58 and 59 there) and this section differ, theirs holds; the differences are marked
"0181" or "0183" below.

Patients record their own care: a visit, test result, medicine, diagnosis or vaccine from any hospital, clinic, lab
or pharmacy, with photos or PDFs of the paper. The entry is saved first, with no file bytes in it. Then each file goes
up under it in turn, in the three steps staff uploads take: ask for an upload link, PUT the exact bytes, confirm. A
file's bytes never pass through the API, so production's edge limit on a request body (8000 bytes) never applies to
them. Every route takes a patient session only, with no facility. A 404 on a served route carries its own code, never
`NOT_FOUND`.

**Limits (the owner's).** JPG, PNG or PDF (`image/jpeg`, `image/png`, `application/pdf`), each 1 byte to 10 MB
(10485760 bytes), at most 5 files per entry, and at most 10 files per patient per Lagos calendar day (step 2). The UI
checks the type, size and 5 per entry before anything is sent. It also reads each file's first 8 bytes as it is picked,
and they must be its type's: JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, PDF `25 50 44 46 2D` (`%PDF-`). A file
whose bytes aren't (a program renamed `scan.png`, say) is refused in the browser ("This file isn't a JPEG, PNG or
PDF."), never listed and never sent. Only the server can count the day, so it enforces the 10 a day (step 2), and
enforces the type (step 4), size and 5 per entry again.

**Patients only: staff uploads have no daily limit.** The 10 a day and the 5 per entry are for a patient's own uploads
in Add a record only. Staff document uploads have no daily limit: EHR encounter documents, Lab and Pharmacy work-item
documents, and Migrate / Document OCR, including the bulk migration of a facility's history. None of them counts toward
a patient's 10 a day, and none is ever refused for it.

**1. Save the entry.** `POST /api/v1/ehr/me/patient-entries`, with an `Idempotency-Key` header, one per Save and
reused when that Save is retried. The body is at most 8000 bytes of JSON:

```json
{
  "kind": "visit | test | imaging | medicine | diagnosis | vaccination | other",
  "title": "Malaria test",
  "facilityName": "Lagos General Hospital",
  "occurredOn": "2026-10-20",
  "notes": "Positive, given ACT"
}
```

`imaging` is "Scan or X-ray" on screen; 0181 takes it as it takes the other six.

`title` 2–160 characters, two of them ones that show (0181: white space and what fonts leave blank, a zero-width space
say, don't count); `facilityName` up to 160 characters or null, free text that gives that facility no access;
`occurredOn` from 1900-01-01 to today in Lagos; `notes` ("Anything else to note?") up to 1000 characters or null
(0181: CRLF, CR, U+2028 and U+2029 read as a newline, trimmed, the newline the only control character; the upper limits
count UTF-16 units, the title's two characters count code points). The website sends what the backend reads: a pasted tab
or other control character, and U+2028 or U+2029 in a title or place, as a space, each field trimmed, and checks every limit as the backend counts it before sending.
Answers `201 { entry, replayed: false }`; the same key with the same values answers `200 { entry, replayed: true }`
(0181; without a key, the same values within 60 seconds too). That record may have been removed since, so the website says
"This record was already saved. Your list shows what is in your records now." and reads the list again. 0181's other
refusals: `400 VALIDATION_FAILED` with `errors[{ field, messages }]` (the website says, under each field it names,
its own words), `400 PATIENT_ENTRY_INVALID`, `409 IDEMPOTENCY_KEY_REUSED` (the website makes a new key for the next
Save), `422 PATIENT_ENTRY_FILES_NOT_READY` and `429 PATIENT_ENTRY_LIMITED` (30 in the last 24
hours, removed ones included).

**2. Ask for an upload link.** `POST /api/v1/ehr/me/patient-entries/:entryId/documents/upload-intents`, with an
`Idempotency-Key` header, one per file. Body `{ fileName, mediaType, sizeBytes, sha256Hex }`: `mediaType` is
`application/pdf`, `image/jpeg` or `image/png`; `sizeBytes` 1 to 10485760; at most 5 files per entry. The server
sets the patient, the classification and the retention; the browser sends none of them. Answers
`201 { document: { id, status: 'initiated', scanStatus: 'pending' }, upload: { method: 'PUT', url, requiredHeaders, expiresInSeconds } }`,
the staff shape. The UI's Try again sends the same key with the same body for a file that didn't upload: before that
file is confirmed, it answers `201` again for the same document, with a link that is still valid (the first may have
expired). The same key asked again once that file is confirmed (a confirm that went through though its answer
was lost) answers `409 PATIENT_DOCUMENT_ALREADY_UPLOADED` with `document: { id, status, scanStatus }`: the UI counts
that file as uploaded and sends no PUT and no confirm for it. The UI goes by the 409 and its `code` alone and does not
read `document`. Any other 409 (but `409 PATIENT_DOCUMENT_TYPE_MISMATCH`, step 4, and the refusals below), or that code with
another status, is a failed upload.

*Refusals the same file would get again (0183).* `VALIDATION_FAILED`, `PATIENT_DOCUMENT_INVALID`,
`PATIENT_DOCUMENT_ENTRY_LIMIT` (5 files opened on that entry, whatever became of them), `PATIENT_ENTRY_NOT_FOUND`,
`PATIENT_DOCUMENT_NOT_FOUND` (step 4) and a plain `NOT_FOUND`: the UI says "Can't be added" beside the file and offers no
Try again for it. It goes by the code, as the storage a file is PUT to has 400s and 404s of its own.

*The day's limit.* At most 10 files per patient per calendar day in Lagos (`Africa/Lagos`), across all the patient's
entries. What counts: each new upload-intent key answered `201` counts once, whether or not its file is then confirmed,
and a removed entry's files still count. An upload intent with a new key, once 10 have been counted that day, answers
`429` with `code: 'PATIENT_DOCUMENT_DAILY_LIMIT'` (the usual problem shape) and opens no document. A replayed key is
never refused for the limit: it answers its `201` or `409` as above. The server sends `Retry-After` with the seconds
until the next Lagos midnight; the UI does not depend on it. The UI reads the status and `code` alone: it says "You can
add up to 10 photos or files a day. Your record is saved. You can add the rest tomorrow in a new record.", sends nothing more for that file and
offers no Try again for it, and closing the drawer keeps the saved entry without it. It still asks for each of that
Save's other files, and goes by each answer. A `429` with any other code (the edge's rate limit, for one) is an
ordinary failed upload, which Try again may send again with the same key.
Only these patient upload intents are counted and limited: a staff document upload (an EHR encounter document, a Lab or
Pharmacy work-item document, Migrate / Document OCR, a facility's bulk migration of its history included) has no daily
limit, never counts toward the patient's 10 and is never answered `429 PATIENT_DOCUMENT_DAILY_LIMIT`.

*Photos arrive without their metadata.* Before a JPEG or PNG is hashed, the browser takes out its metadata without
re-encoding it (`apps/patient-web/src/photoMetadata.ts`), so the picture's own bytes are unchanged. From a JPEG it
drops APP1 (EXIF, with the GPS position, the camera's make and model and the EXIF thumbnail; XMP), APP13 (IPTC), COM,
every other APPn (the APP2 MPF index among them) and everything after the primary image's end of image (the further
pictures phones append, each with its own EXIF and GPS); it keeps APP0 JFIF (without a thumbnail), APP2
`ICC_PROFILE`, APP14 Adobe (its 12 bytes, nothing after them), the tables, the one frame and each scan byte for byte.
From a PNG it keeps the critical chunks (IHDR, PLTE, IDAT, IEND) and the ancillary chunks display needs (tRNS; cHRM,
gAMA, iCCP, sBIT, sRGB, cICP, mDCV, cLLI; bKGD, hIST, pHYs; APNG's acTL, fcTL, fdAT), each byte for byte, and drops
every other chunk: eXIf (and its earlier spellings exIf and zxIf), tEXt, zTXt, iTXt, tIME, C2PA's caBX (which can
carry the place), private chunks (Apple's iDOT among them), and anything after IEND. Of the EXIF, orientation alone is
kept, so a photo a phone took upright doesn't show on its side: when the first APP1 EXIF before the first scan (or a
PNG's first eXIf before IDAT) says an Orientation (tag 0x0112) other than 1, the browser writes a new APP1 (or eXIf,
with its CRC) holding only that: a TIFF header in the original's byte order and an IFD0 with that one entry, no other
tag, no next IFD (so no thumbnail), no EXIF, GPS or interoperability IFD pointer and no MakerNote. The APP1 goes
straight after the start of image, or after APP0 JFIF; the eXIf where the original was, before IDAT. Orientation 1, no
Orientation, or an EXIF that can't be read with certainty (a bad TIFF header, an offset outside it, a second
Orientation, one that isn't a single SHORT of 1 to 8) leaves none, and the photo is still sent. `sizeBytes`,
`sha256Hex` and the PUT body are all of the stripped bytes, and the same file always strips to the same bytes (the
orientation's included), so Try again sends the same body. A photo that can't be walked cleanly is refused in the browser and never sent: among others, a JPEG table,
frame or scan header whose length says more than its fields, a second frame, a PNG chunk whose CRC is wrong, and a
critical chunk other than IHDR, PLTE, IDAT and IEND (or a second IHDR). PDFs are sent as they are, once their first
bytes are `%PDF-` (above): a photo or a phone's video under a PDF's name, which would go up with its metadata, is
refused, as is anything else that isn't a PDF. The server must not rely on any of this (an older page or another client
may send a photo as taken): it may strip again, after the confirm has checked the stored object against `sizeBytes`,
`sha256Hex` and `mediaType`.

**3. PUT the file** to `upload.url` with `requiredHeaders`: the exact bytes that were hashed (for a photo, its stripped
bytes), no cookies. The document bucket's CORS must allow this PUT from the patient host (app.) and its staging and
development hosts.

**4. Confirm.** `POST /api/v1/ehr/me/patient-entries/:entryId/documents/:documentId/complete`, no body; only the
account that asked for the link may confirm. The server checks the stored object's size and SHA-256 against `sizeBytes`
and `sha256Hex`, and its leading bytes against `mediaType` (JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, PDF
`%PDF-`), not the request's `Content-Type`. Answers `200 { document: { id, status, scanStatus } }`. A missing object,
or one whose size or SHA-256 doesn't match, answers `409 PATIENT_DOCUMENT_UPLOAD_INCOMPLETE`: the UI counts it as a
failed upload, which Try again sends again. One whose leading bytes aren't `mediaType`'s answers
`409 PATIENT_DOCUMENT_TYPE_MISMATCH`: the UI says "This file isn't a JPEG, PNG or PDF." beside it and offers no Try
again for it, since the same bytes would be refused again.

**List.** The records answer the Records page already reads, `GET /api/v1/ehr/me/records`, carries the first page
`patientEntries: [{ id, source: 'patient', kind, title, facilityName, occurredOn, notes, createdAt, documents: [{ id, fileName, mediaType, sizeBytes, status, scanStatus, createdAt }] }]`,
newest `occurredOn` first, at most 50 (0181 alone: `documents` is always `[]`), with `patientEntriesMore` and
`patientEntriesNextBefore`. The pages after it come from `GET /api/v1/ehr/me/patient-entries?before=<cursor>`,
answering `{ items, nextBefore }`; the website offers "Show older", moves focus to the first record it added and says
how many, and reads the list again from the start on `400 INVALID_CURSOR` ("Your list changed, so it was loaded again
from the start."). Each new records answer (after a Save, a removal or a reload) starts again from its first page. Only
confirmed documents are listed, and removed entries are left out. The UI lists these as "Added by you" on the Records
page from that answer, and reads the records again after a Save or a removal. An entry or file missing what it needs is left out, and a status the UI does not know never reads as clean. Each file shows its name,
type, size and virus check ("Checking for viruses" while `scanStatus` is `pending`; "This file couldn't be added" when
rejected, with no word of a virus); no file can be opened there yet, since this contract has no patient download.

**Remove.** `POST /api/v1/ehr/me/patient-entries/:entryId/withdraw`, no body, answers
`200 { entry: { id, status: 'withdrawn', withdrawnAt } }`, and a replay answers the same. From then on the entry and
its files are gone from `patientEntries`, the patient chat and every staff read. Nothing is erased, so the UI says "Removed
from your records", never "deleted". An id that is not one of the patient's entries answers `404 PATIENT_ENTRY_NOT_FOUND`:
the UI says "This record has already been removed." and reads the records again.

**What the UI says of a refusal.** Its own fixed words, chosen by the status and `code` alone. It never shows the
server's `detail`, `title` or any other text from an answer to any of these routes. The Save: `404 NOT_FOUND`,
"Adding your own records isn't available yet. What you entered is still here."; `429 PATIENT_ENTRY_LIMITED`, "You've
added a lot of records in the last 24 hours. Try again later."; `422 PATIENT_ENTRY_FILES_NOT_READY`, "Photos can't be added yet.
Save the record without them."; `409 IDEMPOTENCY_KEY_REUSED`, "Your record wasn't saved. Please save it again.";
`400 PATIENT_ENTRY_INVALID` (and a `400 VALIDATION_FAILED` naming no field it has), "Check the record's details and
try again."; `400 VALIDATION_FAILED` naming fields, "Check the details marked below, then save again." with its own
words under each (each of these ends "What you entered is still here."); `413`, or the UI's own
`PATIENT_ENTRY_TOO_LARGE` (a body over 8000 bytes, refused before it is sent), "It's too long to send. Shorten the
notes, then save again. What you entered is still here."; anything else, "Your record couldn't be saved. Please try
again." A file's upload link, PUT and confirm: `429 PATIENT_DOCUMENT_DAILY_LIMIT`,
`409 PATIENT_DOCUMENT_ALREADY_UPLOADED`, `409 PATIENT_DOCUMENT_TYPE_MISMATCH`,
`409 PATIENT_DOCUMENT_UPLOAD_INCOMPLETE` and the refusals the same file would get again as above; anything else is a file that didn't upload (counted in "2 of your
photos or files didn't upload."), which Try again sends again. Remove: `404 PATIENT_ENTRY_NOT_FOUND` as above; anything
else, "This record couldn't be removed. Please try again."

**The staff chart (0181).** `GET /api/v1/ehr/patients/:patientId/patient-entries?before=` (`ehr.note.read`,
`X-Facility-ID`, `X-Purpose-Of-Use: direct-care`, the patient's read access there) answers `{ items, more, nextBefore }`.
The classic chart and the blue EHR's consultation sections list them read-only under "Added by the patient", labelled
"Added by the patient. Not checked by a health worker.", with Show older; nothing is shown on `404` (main, or switched
off) or `403`, and any other failure says "The records the patient added could not be loaded." with Retry.

Under each record, "Files the patient added" lists its `documents` by name, with the same label: Open for a `scanStatus` of
`clean`, "Not available yet. Its safety check hasn't finished." for `pending`, and "This file did not pass its safety check
and can't be opened." for `rejected`. Open asks `GET .../patient-entries/:entryId/documents/:documentId/download`
(`ehr.note.read` and `ehr.document.read`, the same headers) for `{ url, expiresInSeconds: 60 }` at the click and keeps
nothing. Without `ehr.document.read`, or after a `403`, the names show without Open.

**Who reads.** The patient, always. Staff who can open the patient's records, as they read the imported history: at a
facility whose own membership holds an active grant for the patient (a share at any level, an approved access request, the
desk PIN, or own-facility access, 0131), and for direct care only; a deny overrides it, and revoking or expiry ends it. So
the drawer says "Marked “added by you”, so a clinician knows it came from you. Health workers who can open your records can
see it.", not that a record is seen only when it is shared. The facility name the patient types
gives that facility nothing. Every staff read is logged and raises "Your records were opened". Nobody but the patient
writes, at any share level.

**The patient chat** reads each live, confirmed, scan-clean patient document as it reads other documents, labelled
"Patient provided file; machine extracted, not clinician verified", and each entry's kind, title, place, date and notes
as patient-reported.

**Served or not.** Two separate signals, both kept in memory only, for the page's life
(`apps/patient-web/src/patientEntriesServed.ts`); nothing is kept in the browser.

*Entries.* The records answer carrying `patientEntries` (a list, empty or not), or a Save answering 201, means
served. A records answer without the key (today's), or a Save's 404 `NOT_FOUND` (an unrouted path), means not served,
but only while nothing has said otherwise; a `patientEntries` that is not a list is left out and says neither. Once
served, it stays served. Served turns on "Added by you" on the Records page and the "Add a record" drawer with its text
fields (kind, name, place, date, notes). Without the key the Records page sends exactly today's requests and looks
exactly as today. Until served, the drawer's Save gets that 404 and says "Adding your own records isn't available yet.
What you entered is still here."

*Photos and files* (the coordinator's decision, 4 Nov 2026). Uploads are offered only once a records answer
(`GET /api/v1/ehr/me/records`) has carried the top-level key `patientEntryFiles` with the value `true`, exactly. Any
other value (`false`, `"true"`, `1`) or no key says nothing; nothing turns it off again for the page's life, and a
Save's 201 says nothing of it. So:

- `patientEntries` with no `patientEntryFiles: true`: text entries work and are listed. The drawer shows no "Take a
  photo" or "Upload a file", no file can be picked, and Save sends the entry alone: no upload link is asked for, no PUT
  and no confirm are sent.
- `patientEntries` and `patientEntryFiles: true`: the drawer also offers the photo and file pickers, and each picked
  file goes up after the Save as steps 2 to 4 describe.
- `patientEntryFiles: true` without `patientEntries`: the flag is remembered, but nothing is offered, since the drawer
  only opens once entries are served.

No file leaves the device until the Save and that file's upload link have both been answered.

*Switched off.* While patient entries are off (0181: `PATIENT_ENTRIES_ENABLED=false`; or a backend before it), the
records answer leaves out `patientEntries`, and every patient-entry route answers exactly as if it were not built
(`404 NOT_FOUND`). While patient uploads are off (before NDPA sign-off), the records answer leaves out
`patientEntryFiles` (or sends `false`), and the upload-link and confirm routes (steps 2 and 4) answer `404 NOT_FOUND`;
the Save, the list and the removal may already be served. Off must look the same as not built, never a code of its own
(a `404 PATIENT_ENTRIES_DISABLED`, say, would only read "Your record couldn't be saved. Please try again."). The backend
must not send `patientEntryFiles: true` until uploads are cleared under the NDPA. It may send `patientEntries` before
then: that turns on text entries only.

Registered in `packages/contracts/src/registry.ts` as `ehr.myPatientEntries` (GET for the list's later pages, POST
for the Save), `ehr.myPatientEntryWithdraw` and `ehr.patientEntries` (the staff read), each `proposed` with a note that
hid-system 0181 serves it and main does not; and `ehr.myPatientEntryUploadIntent`,
`ehr.myPatientEntryDocumentComplete` and `ehr.patientEntryFile` (`proposed`, 0183). The first page is part of `ehr.myRecords`.

## 2. Send my card by email, opened with a one-time code (step 8, hid-system 0182, PR #375; proposed)

**Status:** the website is built and switched on (`VITE_HID_CARD_SHARES`, true in `config/staging.json` and
`config/production.json` since legal approved it and the owner said so, 4 Nov 2026), and every page waits for the backend: a
plain `404 NOT_FOUND` (as if unrouted), from a backend without it or with `CARD_LINKS_ENABLED=false` (identity-api, ehr-api
and notification-api; on unless it is exactly that), shows nothing of it.
Design: Akos step 8 design and critique (4 Nov 2026), with the owner's answers to all 13 questions (the recommended
options) and every critique fix. The backend is hid-system PR #375 (migration 0182, not merged; its
`docs/INTERFACE_CONTRACT.md` §59 is the full contract, and this section follows it as of `dd263d74`). This replaces the old
open link (`GET /identity/shared-cards/:token`, registered as `identity.sharedCard`), which carried the secret in its path
and is retired.

**What the website does.** The patient sends their card to any email address from Access and sharing ("Send my card"):
the address, an optional private label (only the patient sees it), **Card only** (chosen first) or **Card and records**, and
**24 hours** or **7 days** (no 30 days in v1). The check step is the consent record; it says what is shared, that records can
include sensitive things, or that allergies show exactly as written, that records
added while the link is open are included, that the person can keep a copy of what they see, that anyone who can read
that inbox can open it, and that an earlier link to the same address ends once the new email is sent. Email only: the website never shows a link to
copy. The person who receives it opens `/card#<token>`, presses **Email me a code**, enters the 6 digits and sees the card
(and the records, if allowed), read only.

### Patient routes (identity-api, patient session, CSRF)

| Route | Body and answer |
|---|---|
| `GET /api/v1/identity/me/card-shares` | 200 `{ items: CardShare[], createdToday, dailyLimit, liveCount, liveLimit }`: live links and those ended in the last 30 days. Also the website's check that the feature is served. |
| `POST /api/v1/identity/me/card-shares` | `Idempotency-Key` required; recent sign-in. Body `{ email, label?, scope: 'card' \| 'card_and_records', duration: '24h' \| '7d' }` and **no other field**: the backend refuses unknown fields (400), and records the check step's version itself. The website's `CARD_SHARE_CONSENT_VERSION` is now `card-share-v2` (new wording, 28 Dec 2026); it is never sent, so **the backend's constant has to go up with it** (`card-share-v1` at `dd263d74`). 201 `{ share, delivery, replacedId, replayed: false }`; 200 with `replayed: true` for the same key and body (that link can be pending still, or have ended since: the website says which). A live link to the same address ends (`replaced`, named in `replacedId`) only once the new link's email is accepted: `not_sent` leaves it as it was, and with `pending` both may work until the new one is first used, so the website then says the link sent before still works. The website makes a new key for each send (kept only to retry one that failed). |
| `POST /api/v1/identity/me/card-shares/:id/end` | No body. 200 `{ share }`, the same when it had already ended. The person it was sent to is not told. |

`CardShare = { id, reference, recipientEmail (null once ended), label (null once ended), recipientHint, scope, duration,
createdAt, expiresAt, status: 'active' | 'locked' | 'ended' | 'expired', endedAt, endedReason, lockedUntil, delivery:
'sent' | 'not_sent' | 'pending', openCount, lastOpenedAt }`. `endedReason` is one of `patient_ended`, `replaced`,
`expired`, `account_deleted`, `patient_inactive`, `address_blocked`, `too_many_wrong_codes`, `not_sent`.

Refusals the website words: 400 `CARD_SHARE_EMAIL_INVALID`, `CARD_SHARE_OWN_EMAIL`, `CARD_SHARE_DESTINATION_NOT_ALLOWED`
(demo and QA test accounts only); 403 `PATIENT_RECENT_AUTH_REQUIRED`, `PATIENT_RECENT_RECOVERY_HOLD`;
409 `IDEMPOTENCY_KEY_REUSED`, `CARD_SHARE_LIVE_LIMIT` (20 live); 429 `CARD_SHARE_CREATE_LIMITED` (5 a day),
`CARD_SHARE_ADDRESS_LIMITED` (2 a day to one address, owner answer 10); 404 `CARD_SHARE_NOT_FOUND` on end.

- **Limits per address across all patients** are a high cap with an ops alert, not a silent refusal, so a clinic inbox
  is never blocked (critique 14). A blocked address, a capped one and an email refused for good all answer
  `delivery: 'not_sent'` alike (critique 15), with the link ended at once (`endedReason: 'not_sent'`); the list says "We
  couldn't email this one, so nobody can open it." `pending`: "We don't know yet if the email arrived."
- **Email the patient on every new link** (E8, owner answer 9): a security notice with no health data, to a verified
  address only. A patient without one gets none, so the done step doesn't promise it: it says every card link sent is in
  their shared links and in Activity.

### Receiver routes: one gateway prefix, `/api/v1/card-share/` (critique fix 2)

All public, `Cache-Control: no-store`, **never 401** (a patient's session in the same browser is never read, refreshed
or ended), and the token only ever in a POST body. Cookies are scoped `Path=/api/v1/card-share`. The website calls
them with its own client outside the patient session, sends no `X-CSRF-Token`, and never retries.

| Route | Body and answer |
|---|---|
| `GET availability` | 204 while on. 404 keeps the page dormant. |
| `POST code` | `{ token (43 chars, base64url), turnstileToken }`, Turnstile action **`card-share-code`**. 202 `{ sentTo, expiresInSeconds: 600, resendAfterSeconds: 60 }`, plus an HttpOnly session cookie binding the code to this browser (critique 6). |
| `POST verify` | `{ token, code }`. 200 `CardView` and the view cookie (HttpOnly, Secure, SameSite=Strict, **no Max-Age**: a session cookie; the server ends the view after 30 minutes). |
| `GET view` | `X-Card-View: <viewId>`. 200 `CardView`. The page asks every 30 seconds while the card is shown (critique 4). |
| `GET records` (ehr-api) | `X-Card-View`. 200, every key present (below). |
| `POST end-view` | `X-Card-View`, no body. 204 and the cookie cleared; 204 too when already ended. |
| `POST stop` | `{ stopToken }`: the separate stop token from E5 and E6's `/card/stop#<stopToken>` (the link's id, a dot, 43 base64url characters), never the card's token. No security check. 204 for any well-formed token, known or not; a genuine one blocks card emails to the address, ends its live links and tells the patient (`SHARED_CARD_STOPPED`). 400 `CARD_SHARE_LINK_INVALID` for a malformed one. The website's `/card/stop` sends it only when the person presses **Stop these emails**; the card page itself has no stop button (it holds only the card's token) and points to the link in the email. |

`CardView = { viewId, card: { fullName, healthId, ninVerified }, scope, sharedByFirstName, recipientHint, reference,
expiresAt, viewExpiresAt }`. **No photo** is shared: the website promises none, and the receiver's card face and the
patient's preview show initials. One live view per link. **`viewId` is not a secret**: every later read names it in `X-Card-View`, and
each view has a cookie of its own (`hid_cv_<viewId without dashes>`), so two links opened in one browser can never show one
patient's records under another's card (critique 1). A view that is over, whatever the cause (its link ended, its 30 minutes are
up, it was closed or opened again elsewhere), answers one **410 `CARD_SHARE_VIEW_ENDED`**: the website says "This card has
closed", with how to open it again if it is still shared. It takes a 404 on the 30-second check as the end too, and clears the
page at `viewExpiresAt` by itself, with no answer needed.

Records answer: `{ encounters, encountersMore, notes, notesMore, importedRecords, importedRecordsMore, importedHealthProfile,
healthProfile: { bloodGroup, genotype, allergies, chronicConditions, medications, notes } | null, patientEntries (active),
patientEntriesMore, diagnoses: [], prescriptions: [], labRequests: [], vitals: [], documents: [], limit: 50 }`. For a
**card-only** link every list is empty and `healthProfile` holds blood group, genotype and allergies only. Each list holds the
newest 50, and the website says so where its `…More` is true. An encounter with `importedPaperRecords: true` reads "Imported paper
records", with the day it was added, and no status. An older record's files carry `id`, `fileName` and `mediaType` only: no
download. Older records the website can't read are said ("We couldn't show older records."). `medications` and `notes` are ehr-api's names for the profile's `currentMedications` and
`medicalNotes`; the website reads either, and shows "Not available" (not "Not stated") for a field the answer leaves out.

Refusals the website words: 400 `CARD_SHARE_LINK_INVALID`, `TURNSTILE_*`, `CARD_SHARE_CODE_WRONG` (with `attemptsLeft`);
410 `CARD_SHARE_ENDED` (unknown, ended or expired alike: one constant answer), `CARD_SHARE_CODE_EXPIRED`,
`CARD_SHARE_VIEW_ENDED`; 429
`CARD_SHARE_LOCKED { retryAfterSeconds }`, `CARD_SHARE_CODE_LIMITED { retryAfterSeconds }`, and the gateway's own 429. The
backend names the wait in the problem body only; the website reads a `Retry-After` header first and the body's
`retryAfterSeconds` otherwise. A right code entered in a browser other than the one that asked for it counts as
**wrong** (`CARD_SHARE_CODE_WRONG`, a try used), so the website's words for a wrong code say to enter it in the browser
where it was asked for. After the last try (`attemptsLeft: 0`) and for `CARD_SHARE_CODE_EXPIRED` it offers a new code at once.
A wait for a new code of more than 90 minutes is the day's limit, and reads "Try again tomorrow". The website never shows a
server's own words.

### Inbox and Activity

- Inbox codes, resource type `card-share`, metadata `{ recipientHint, reference }`: `SHARED_CARD_OPENED` ("Someone
  opened your card using the link sent to a•••"), `SHARED_CARD_LOCKED` (the first lock), **`SHARED_CARD_ENDED`** with
  `reason: 'too_many_wrong_codes'`, sent once when the second 1-hour lock ends the link (owner answer 11), and
  **`SHARED_CARD_STOPPED`** when the address asked to stop card emails.
- Activity (0093's access log): actions `card_opened` (actor kind `card_recipient`), `card_shared`, `card_ended` (actor
  `patient` or `system`), each with **`recipientHint`** on the event. The website reads "Opened your shared card using the link
  sent to a•••", "Sent your card to a•••" and "Ended the card link sent to a•••", with why from `reason`, in the words of the
  patient's own list. An older website drops unknown kinds.

### Emails, retention and the receiver's notice

- E5 (link) and E6 (code) are plain text and carry nothing but the link, the code, the reference, the address that stops the
  emails ("To stop getting these emails, go to: `<patient host>/card/stop#<stopToken>`", its own token) and the privacy
  notice's (`<patient host>/card/privacy`). The website's preview of E5 and its words for stopping follow that text. Click and open
  tracking off (owner answer 13). E6 says who asked and that the code must never be given to anyone.
- Hosts: production `https://app.healthidentitydirectory.com/card`; staging `https://staging.healthidentitydirectory.com/card`
  (the `web` host in `config/staging.json`).
- Retention (owner answer 13): network data, from each code asked for and each opening, 30 days; hint and address hash 12
  months after the link ends, then null; a stopped address, scrambled, for as long as the stop lasts (it is lifted for whoever
  asks from that mailbox with the reference from one of the emails, as the page after stopping says); card-share rows anonymised when an account deletion completes. Processors named: Amazon SES,
  Brevo, Cloudflare Turnstile, Sentry. The website's notice at `/card/privacy` says exactly this.

### Not in the website (backend or later)

- The 30-day choice and its day-7 reminder (not offered in v1). The E8 email itself. The ops alerts.
- `docs/email/share-card.html` still shows the old card-face email; replacing it with E5 is W0's.

## 3. Patient ID review: medical history in Health information (proposed)

The review of 28 Nov 2026 asks patients to record their surgery history, family medical history, immunisation history,
past medical history and current illness or diagnosis. They are five more free texts on the patient's health profile,
like `allergies`: each `string | null`, trimmed, at most 1000 characters, null for empty.

- `GET` and `PUT /api/v1/ehr/me/health-profile` carry `currentCondition`, `pastMedicalHistory`, `surgicalHistory`,
  `familyHistory` and `immunizations` beside the six fields there today, under the same `rowVersion` /
  `expectedVersion`. The whole body still stays under the 8000-byte edge limit (the UI checks this before sending).
- `GET /api/v1/ehr/patients/:id/reported-health-profile` carries the same five for a clinician with access, shown under
  "Reported by the patient".

**How the UI knows it is served.** The portal shows the "Medical history" fields only when the GET answer has all five
keys (null or text). Until then nothing is shown and nothing is sent, so today's backend is unaffected.

## 4. Patient ID review: NHIA number and home address (proposed)

`GET` and `PUT /api/v1/identity/me/profile-details` carry two more optional fields beside `hospitalCurrentlyUsing` and
`hmoName`, under the same `rowVersion`:

- `nhiaNumber`: `string | null`, at most 30 characters, letters, digits, spaces, `/` and `-`
  (`^[A-Za-z0-9][A-Za-z0-9 /-]{3,29}$`). Validated again by the server (422 with a field error).
- `residentialAddress`: `string | null`, at most 300 characters. **Sensitive.** It is not on the card, not in shared
  emails, not in search results and not in the reported-health answer. A clinician sees it only on the emergency
  summary (break-glass, which is audited and the patient told), or under an approved access grant. It is listed in the
  audit log's "what was viewed".

**How the UI knows it is served.** Each field shows in "Address, insurance & hospital" only when the GET answer has its
key. Until then it is neither shown nor sent.

## 5. Patient ID review: longer PIN access for in-patients (decision and backend)

Today an Access PIN gives a facility 24 hours each time it is used. The review points out that this fits out-patients
only: a patient on admission is seen and tested every day, so 24 hours runs out mid-stay. Proposal for the backend to
decide and build:

- A PIN access can be opened as **in-patient**, by a clinician who records the admission, and lasts until discharge
  is recorded (or a maximum, e.g. 30 days, renewable), instead of 24 hours.
- The patient is told when an in-patient access starts, sees it under "Who has access" with "On admission", and can
  end it at any time as today.
- Until this is decided, the portal keeps saying 24 hours, which is what the backend does.

## 6. Patient ID review: changing the Access PIN after a while

The review asks that patients can change their PIN whenever they like. The backend's rule stays (a recent sign-in,
`PATIENT_RECENT_AUTH_REQUIRED`), but the portal no longer sends them away: it asks for their password in place
("Confirm it's you") and signs in again with `POST auth/patient/login` (or Google), then saves the PIN. No new
endpoint is needed. If the backend later adds a lighter "confirm password" endpoint that refreshes the sign-in time
without a new session, the sheet can call that instead.

## Lab and pharmacy queues need the patient's name and date of birth for sample matching

The Laboratory and Pharmacy queues show who each piece of work is for, so staff can match a sample or a medicine to
the person in front of them. Today `GET …/lab/work-items` and `GET …/pharmacy/work-items` send the patient's
`fullName`, `dateOfBirth`, `sex` and `healthIdLast4` (`patient`) **only on work another facility sent here**. This
facility's own work carries just `patientId`, so the queue can only show a masked reference ("Patient ••••000001"),
which no one can match to a sample tube or a person at the counter.

**What the backend needs to do**

1. Send `patient: { fullName, dateOfBirth, sex, healthIdLast4 }` on every lab and pharmacy work item the member may read
   (`lab.work-item.read`, `pharmacy.work-item.read`), not only routed ones. The UI already shows it when present
   (`departments/parts/WorkQueue.tsx` `QueuePatient`), and uses it in the "confirm the patient" sheet before an
   accession, a result or a dispensing is saved.
2. Pharmacy work items: also send the prescription's `priority` (as lab work items do), so urgent and stat prescriptions
   can be sorted first and badged. The lab queue already does this.

Until then the queue shows the masked reference, and the confirm sheet says "Health ID not shown" ("Health ID not sent"
only on work another facility sent without it).

## Pharmacy items need an optional drug image/cover URL, and the fields a fast pick needs

The Pharmacy queue is now a set of large cards that lead with the drug, and opening one gives a picking view (checklist,
label in plain words, one Dispense button). `GET /api/v1/pharmacy/work-items` (`PharmacyWorkItem`) sends only
`medication.display`, `doseQuantity`, `doseUnit`, `routeCode`, `frequency` and `instructions`, so the UI has to work out
the rest from text. What it needs, all optional and additive:

1. **`medication.imageUrl`** (or `coverUrl`): a picture of the pack or product, from the formulary. Until it exists the
   card draws a plain tile for the form (tablet, capsule, liquid, injection, cream, inhaler, drops), guessed from the
   name, unit and route (`departments/pharmacy/drugForm.ts`).
2. **`medication.strength`** and **`medication.doseForm`** as fields: today the strength is split out of the display
   name ("Amoxicillin 500 mg capsules") and the form guessed from words. A coded form also makes the tile exact.
3. **`duration`** (for example `{ value: 7, unit: 'day' }`) and **`quantityToDispense`** with its unit: the prescriber's
   total. Today the card shows only dose and how often; the duration is only there if the prescriber typed it into the
   instructions, and the dispenser works out and types the quantity themselves.
4. **`priority`** (already asked above under "Lab and pharmacy queues need…"): the queue sorts oldest first because it
   can't put urgent prescriptions first.
5. A dispensing's **`Idempotency-Key` per attempt is generated in `staff/api.ts`**; a key kept per prescription across
   retries (as Outreach does with `localCommandId`) would make a resend after a lost answer safe. Frontend-side change,
   noted here so it isn't lost.

## Outreach: what the registration screens can't do yet

The Outreach screens now show registrations as cards with a next step, a three-step "New registration" form, and a case
view that ends in a done state. These are not in the API (`/api/v1/outreach/registration-cases…`), so the UI says
"not available yet" or leaves them out:

1. **Follow-up visits** for a registration: no endpoint records a visit, a referral or a follow-up date. The case view
   shows a "Follow-up visits: not available yet" card. Needed: `POST/GET …/registration-cases/:caseId/visits`.
2. **Phone and notes back on the case**: `createOutreachCase` sends `phone` and `operationalNotes`, but `OutreachCase`
   doesn't return them, so the team can't see how to reach the person after saving. Send them (masked phone is fine).
3. **Link by Health ID, not by internal patient ID**: `link-existing` takes `canonicalPatientId`, which field staff don't
   have. Accept a Health ID (HID-…) and answer with the matched patient's name and date of birth so the confirm step can
   show who is being linked.
4. **Who registered the case** (`createdBy` name) and **where** (campaign site) on each case, for the team list.
5. **Campaign writes**: the contract lists `POST …/campaigns`, `…/campaigns/:id/status` and `…/campaigns/:id/members`,
   but `staff/api.ts` has no calls for them and campaign governance isn't decided, so campaigns stay read only.
6. **Member names**: `GET …/campaigns/:id/members` returns membership IDs only; the campaign view can only show
   "Membership abc12345". Send the member's display name.

## Find a patient: telling "no such patient" apart (Q100: decided B, backend built, not live yet)

The owner chose option B on 18 Nov 2026: a Health ID no patient has answers "No such patient" distinctly. The
backend change is built in hid-system (branch `claude/ecstatic-ramanujan-q4i1eo-akos-w1b`, no migration) and is not
live until that backend is released:

- `POST /api/v1/identity/patient-lookup` answers **404 `PATIENT_NOT_FOUND`**, "No patient has this Health ID.", only
  when no patient record of any status has the Health ID.
- A patient that exists but is not available here keeps today's answer (404 `NOT_FOUND`, or 403).
- 30 lookups that open no patient in 10 minutes answer **429 `PATIENT_LOOKUP_LIMITED`** for 10 minutes ("Too many
  Health IDs could not be opened. Wait 10 minutes, then try again.").

The page shows "No patient has the Health ID ..." with Register a new patient (for roles that register) on
`PATIENT_NOT_FOUND`, and keeps showing any other 404 as a refused lookup with the ways in. Until the backend is
released, live answers stay 404 `NOT_FOUND` and the page behaves as before.

The mock gateway answers `HID-NEWPATNT` with 404 `PATIENT_NOT_FOUND` and `HID-FARAWAY` with 404 `NOT_FOUND` (a
patient this facility can't see).

A 429 shows the site's usual plain "too many tries" words (`plainErrorText`). Access requests, the Access PIN and
emergency access by Health ID keep their answers.

## Growth dashboard and price proposals (proposed, 26 Dec 2026)

The admin's new Growth page (platform figures, the facility and patient funnels, where people came from) and the
price proposals on Pricing need a growth role, three reads and four proposal routes. Full shapes and rules:
[docs/GROWTH_DASHBOARD_SPEC.md](docs/GROWTH_DASHBOARD_SPEC.md). Until they are served, each part says "Not set up yet"
and shows no number, and no proposal form is offered.

## Lab results discussed with the patient, and joined records: what the screens wait for (28 Dec 2026)

"Discussed with the patient" (hid-system 0180, PR #404) and the one-person laboratory check (hid-system 0179) are on the
screens, each shown only where the backend serves it. Two things are not built yet:

1. **A result sent back by another laboratory has no "Discussed with the patient" control.** It is read on the order's own
   page from the route (`OrderPage.tsx`, `RouteCard`), not with this hospital's released results, where the control is. A
   sensitive or critical one therefore stays out of the patient's chat until the page offers the mark there too.
2. **Rows that come from a joined record are not marked.** Once two records of one person can be joined (hid-system ID-8b, off
   today), the chart summary answers `mergedRecords: { included, count }` and each row that came from the other record, lab
   results included, `fromMergedRecord: true`. The chart then has to say "Includes records from a merged record" and mark each
   of those rows, and offer on them only the corrections the backend still takes. **This is needed before joining records is
   switched on.** Today the website reads neither field.
