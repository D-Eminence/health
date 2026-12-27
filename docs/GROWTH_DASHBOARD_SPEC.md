# Growth dashboard: what the backend must serve

Status: **proposed** (26 December 2026). The admin's new **Growth** page and the price proposals on **Pricing** are built
against the routes below. hid-system does not serve them yet. Until it does, each part of the page says "Not set up
yet" and shows no number, and nobody is offered a proposal form that cannot save. Nothing is estimated or made up.

Asked for by the marketing and growth lead, decided by the owner:

| Decision | Choice |
| --- | --- |
| Where | A new **Growth** area in the existing admin, for a new growth role |
| Pricing | The growth role **proposes** a price change; a founder (another administrator with `platform.pricing.manage`) approves it, which applies it, or rejects it |
| Tasks and performance tracking | Left out for now |
| Who builds the data side | The backend team, from this document |

All routes are platform admin routes under `/api/v1/admin/`, with the admin session, CSRF and problem+json errors as
every other admin route. Reads are audited like the overview's. Every write takes an `Idempotency-Key`, writes its
audit row in the same transaction, and takes `If-Match` with the item's version where it changes one.

## 0. The growth role

A new platform role, suggested code `growth_marketing`, holding only:

| Permission | Why |
| --- | --- |
| `platform.admin.access` | To sign in to the admin |
| `platform.growth.read` (new) | The Growth page's three reads (§1–§3) |
| `platform.pricing.read` | To see every product and price |
| `platform.pricing.propose` (new) | To propose a price change (§4) |
| `platform.demo.read` | To see demo requests |
| `platform.demo.manage` (optional, owner to confirm) | To mark a demo request contacted, qualified or closed |

It must **not** hold `platform.pricing.manage`, `platform.dashboard.read` (its activity answer carries shortened names
and emails), or any principal, facility, audit or security permission. None of the growth reads returns a person.

## 1. Platform figures

`GET /admin/growth/summary?days=7|30|90` (`platform.growth.read`). Any other `days` is 400.

```json
{
  "days": 30, "generatedAt": "2026-12-26T10:00:00Z",
  "patients": { "total": 135, "newInPeriod": 20, "prevNewInPeriod": 10 },
  "staff": { "activeMemberships": 41, "newInPeriod": 6 },
  "facilities": [
    { "product": "ehr", "onboarded": 3, "newInPeriod": 1, "prevNewInPeriod": 0 },
    { "product": "pharmacy", "onboarded": 1, "newInPeriod": 0, "prevNewInPeriod": 1 },
    { "product": "laboratory", "onboarded": 0, "newInPeriod": 0, "prevNewInPeriod": 0 },
    { "product": "migrate", "onboarded": 0, "newInPeriod": 0, "prevNewInPeriod": 0 }
  ]
}
```

- `patients.total`: patient accounts that are not deleted (the overview's `registeredPatients`).
- `staff.activeMemberships`: active staff memberships, as the overview counts them; `newInPeriod`: those created in the period.
- `facilities[]`: one row per product a facility can be onboarded to, in this order. **Onboarded** = the facility's
  application for that product was approved and the facility is verified and not suspended. A facility on two products
  counts once in each. `newInPeriod` = onboarded in the period; `prevNewInPeriod` = in the same length of time before it.
- Any count the backend cannot measure yet is `null`, never `0`. The page then says "Not measured yet".

## 2. The funnel

`GET /admin/growth/funnel?days=7|30|90&audience=facility|patient` (`platform.growth.read`).

```json
{ "days": 30, "generatedAt": "…", "audience": "facility",
  "steps": [ { "key": "visits", "count": 1000 }, { "key": "started", "count": 80 }, { "key": "submitted", "count": 40 },
             { "key": "verified", "count": 30 }, { "key": "approved", "count": 20 }, { "key": "activated", "count": 4 } ] }
```

A cohort: everyone who **started** in the period, and how far each has got by now. `visits` is the website's visits in
the period (Cloudflare Web Analytics, as the overview reads them; `null` if not connected).

| Audience | Step keys, in order | Meaning |
| --- | --- | --- |
| `facility` | `visits` | Website visits in the period |
| | `started` | A facility sign-up was opened (the first step saved) or a demo was requested |
| | `submitted` | The application was sent |
| | `verified` | Email and CAC were both verified |
| | `approved` | Approved by support (or released, on Novu's self-service path) |
| | `activated` | The facility registered its first patient |
| `patient` | `visits` | Website visits in the period |
| | `started` | Creating a Health ID was started |
| | `created` | The Health ID was created |
| | `verified` | Identity verified |
| | `activated` | Records were shared with a facility for the first time |

Send every key, in this order; `count` is `null` where it cannot be measured yet.

## 3. Where people came from

`GET /admin/growth/sources?days=7|30|90&audience=facility|patient` (`platform.growth.read`).

```json
{ "days": 30, "generatedAt": "…", "audience": "facility",
  "sources": [ { "source": "linkedin", "medium": "social", "campaign": "wrapped-26", "visits": 300, "started": 30, "activated": 3 },
               { "source": "direct", "medium": null, "campaign": null, "visits": null, "started": 50, "activated": 10 } ] }
```

- First touch, for the same cohort as §2: `started` and `activated` use the funnel's meanings.
- `source`: the `utm_source` the person arrived with; else the referring site's host (`google.com`); else `direct`.
  `medium` and `campaign`: `utm_medium` and `utm_campaign`, or `null`. Lowercased, at most 100 characters each.
- `visits`: website visits from that source, where the analytics can say; else `null`.
- No person, email, IP address or full referring URL is stored or returned for this.

**What this needs recorded (backend and website).** When a facility sign-up or a demo request starts, and when a
patient starts creating a Health ID, the request carries an optional `attribution` object, stored once with that
sign-up and never changed:

```json
{ "attribution": { "source": "linkedin", "medium": "social", "campaign": "wrapped-26", "referrerHost": "linkedin.com", "landingPath": "/providers" } }
```

The public website reads `utm_source`, `utm_medium` and `utm_campaign` from the address the visitor landed on, and the
referring site's host, and passes them to the sign-up and demo forms. It keeps them only in the page and in the links
to the sign-up (never in browser storage, never with a Health ID). That website change will be made once the backend
accepts the field.

## 4. Price proposals

The growth role proposes; someone else approves. Founders with `platform.pricing.manage` can still change a price
directly, as today.

`GET /admin/pricing/proposals?status=pending` (`platform.pricing.read`): `{ "items": [PriceProposal] }`, oldest first.

```json
{ "id": "…", "version": 1, "productSlug": "ehr", "context": "core", "currency": "NGN", "billingPeriod": null, "unit": null,
  "priceVersion": 5,
  "current":  { "visibility": "contact_sales", "amountMinor": null,    "active": true },
  "proposed": { "visibility": "fixed",         "amountMinor": 1250000, "active": true },
  "reason": "Launch price for January",
  "proposedBy": { "accountId": "…", "name": "Hikmah O." }, "proposedAt": "…",
  "status": "pending", "decidedBy": null, "decidedAt": null, "decisionNote": null }
```

| Route | Who | Body | Rules |
| --- | --- | --- | --- |
| `POST /admin/pricing/proposals` | `platform.pricing.propose` | `productSlug, context, priceVersion, visibility, amountMinor, active, reason` | `reason` 8–500 characters. `amountMinor` a whole number ≥ 0, required for `fixed` and `starting_from`, `null` otherwise (as the price command). 409 if `priceVersion` is not the price's current version. One pending proposal per price: a new one supersedes the older. |
| `POST /admin/pricing/proposals/:id/approve` | `platform.pricing.manage`, **not the proposer** (403 `SAME_PERSON`) | `note` (optional, ≤500) | `If-Match` the proposal's version; step-up as the price command. Applies the proposed terms to the price in the same transaction, as the price command would, with the proposal's reason. 409 and status `superseded` if the price changed since `priceVersion`. |
| `POST /admin/pricing/proposals/:id/reject` | `platform.pricing.manage`, not the proposer | `note` (8–500, required) | `If-Match`. The price is not changed. |
| `POST /admin/pricing/proposals/:id/withdraw` | the proposer | none | `If-Match`. Only while pending. |

Each write is audited with the actor, the proposal and the price.

## Later (not asked for yet)

- Tasks, targets and performance tracking for the growth role (left out by the owner for now).
- Revenue figures once billing (`BILLING_SPEC.md`) is served.
