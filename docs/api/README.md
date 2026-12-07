# Nolvi public REST API

This guide is for people who connect a tool to a Nolvi instance with an API key: an automation platform, a script, a
webhook consumer. The machine-readable reference is the OpenAPI document. This guide covers what the document cannot
say well: authentication, roles, limits, and how to verify a webhook signature.

## Overview

- Base path: `/api/v1`, on the public address of your instance (for example `https://nolvi.example.com/api/v1`).
- Create an API key in the dashboard, under Settings, "API and webhooks". Keys look like `nolvi_live_...`.
- Send the key on every request as a Bearer token:

```bash
curl -H "Authorization: Bearer nolvi_live_XXXXXXXX" https://nolvi.example.com/api/v1/deals
```

- A key acts for one organization. It only ever sees the data of that organization.
- A key also remembers who created it. On every route, the current role of that user in the organization decides what
  the key may do. See [Roles](#roles).
- A missing, malformed or revoked key answers `401` with the message `Unauthorized`, whatever the cause.

## Reference

- The OpenAPI 3.1 document is served without a key at `GET /api/v1/openapi.json`. The same file is in this
  repository: [openapi.v1.json](openapi.v1.json). The served copy names your instance as its server (the public address in `BETTER_AUTH_URL`); the file in the repository keeps the placeholder `https://nolvi.example.com`.
- It describes every operation, its parameters and bounds, its response shapes and its error cases. A test fails when a
  route exists without an entry in the document, or when an entry has no route.
- Use it to generate a client or to build nodes for an automation platform. The prose of this guide is the place to
  look for behavior that spans several routes.

## Responses

Every answer is JSON. Except for the webhook routes (see [Webhooks](#webhooks)), the envelope is:

```json
{ "success": true, "data": {}, "meta": { "total": 42, "page": 1, "limit": 20 } }
```

`meta` is present on lists only. An error answer has no `data`:

```json
{ "success": false, "error": { "code": "not_found", "message": "Not Found" } }
```

Pagination uses two query parameters on every list: `page` (from 1, default 1) and `limit` (from 1 to 100, default
20). A larger `limit` or a `page` below 1 is refused with `400`.

| HTTP status | `error.code` | Meaning |
|-------------|--------------|---------|
| 400 | `bad_request` | A parameter or a body field is invalid. Invalid input always answers 400. |
| 401 | `unauthorized` | The API key is missing, malformed or revoked. |
| 403 | `forbidden` | The key is valid but its creator may not do this. The message gives the reason. |
| 404 | `not_found` | The resource does not exist in your organization. An id of another organization answers the same 404. |
| 429 | `rate_limited` | The rate limit of the key is reached. See `Retry-After`. |
| 422 | `validation_error` | Reserved. No route of this API returns it today. |

The `error.code` of a 403 is always `forbidden`. The reason is in the translated `message` and is listed per route in
the OpenAPI document (`api.v1.creator_not_member`, `api.v1.viewer_creator`, `api.v1.legacy_key_no_user`).

## Roles

Every route except `GET /openapi.json` depends on the role of the user who created the key. The role is read again
from the member list on every request, so demoting a user or removing them from the organization changes what their
keys can do at once, and nothing is cached in the key. A refused request answers `403` before anything is read or
written.

| Route | Owner | Member | Viewer | Former member | Key without creator |
|-------|-------|--------|--------|---------------|---------------------|
| Every `GET` route, except `GET /time-entries` | read | read | read | 403 | read |
| `GET /time-entries` | read | read | read | 403 | empty page |
| Every write: `POST /contacts`, `POST /deals`, `PATCH /deals/{id}`, `POST /proposals`, `POST /time-entries`, `POST /webhooks`, `PATCH /webhooks/{id}`, `DELETE /webhooks/{id}`, `POST /webhooks/deliveries/{id}/replay` | write | write | 403 | 403 | 403 |

"Key without creator" is a key created before keys were linked to users. It still reads, but it can no longer write:
create a new key to write. This is a change from earlier versions, where a key without creator and a viewer's key could
still create contacts, deals and proposals and manage webhooks. The rules follow the MCP tools of the same data,
described in [the Claude connector guide](../integrations/claude-connector.md).

## Rate limit

- The default is 100 requests per minute. The operator of the instance sets it with `API_RATE_LIMIT_PER_MIN`.
- The counter is kept per key and per route, not shared across routes: 100 calls to `GET /deals` do not use up
  `GET /invoices`. A second key has its own counters.
- Past the limit, the answer is `429` with the code `rate_limited` and a `Retry-After` header in seconds.
- The webhook routes have their own fixed limit of 20 requests per minute and per key. It does not follow
  `API_RATE_LIMIT_PER_MIN`. Manage webhook endpoints with a script that backs off on 429.

## Routes

Every route below is under `/api/v1`. Bodies are JSON. The OpenAPI document has the full schemas.

### Contacts

| Operation | Notes |
|-----------|-------|
| `GET /contacts` | Newest first. `q` searches the name and the email, case-insensitive, up to 200 characters. `%` and `_` in `q` match literally, they are not wildcards. |
| `GET /contacts/{id}` | One contact. |
| `POST /contacts` | Creates a contact from `name` and `email`. When the email already exists in the organization, the existing contact is returned with `created: false` and status 200. |

### Deals

| Operation | Notes |
|-----------|-------|
| `GET /deals`, `GET /deals/{id}` | Read. |
| `POST /deals` | Needs `title`, `contactId` and `status`. A deal created through the API emits no webhook event. |
| `PATCH /deals/{id}` | Changes `title`, `status` (`LEAD`, `PROPOSAL_SENT`, `WON`, `LOST`) and `amount`. Send at least one. Any other field is ignored. Moving a deal to `LOST` records the lost outcome of its pending proposal, as the web application does. Moving it to `WON` records nothing more. |

### Projects and proposals

| Operation | Notes |
|-----------|-------|
| `GET /projects`, `GET /projects/{id}` | Read. |
| `GET /proposals`, `GET /proposals/{id}` | Read. |
| `POST /proposals` | Creates a proposal in `DRAFT` status for a deal. Only `dealId`, `title` and `bodyJson` are applied. The API never sends or signs a proposal. |

### Invoices

| Operation | Notes |
|-----------|-------|
| `GET /invoices` | Invoices and credit notes, paginated. Filters: `projectId`, `overdueOnly` (`true` or `false`, any other value is a 400). |
| `GET /invoices/{id}` | One invoice with its lines and totals. |

Invoices are read only. There is no route to issue, send, sign, delete or transmit an invoice. The fields are those of
the `list_invoices` and `get_invoice` MCP tools: the transmission status to the e-invoicing platform is not published.

### Time entries

| Operation | Notes |
|-----------|-------|
| `GET /time-entries` | The entries of the user who created the key, newest first. Filters: `projectId`, `status`, and `from` with `to` (`YYYY-MM-DD`, together, at most 12 months apart). Only an owner key may read another member with `userId`; any other key gets 404 for it. |
| `POST /time-entries` | Logs time on an active project in the name of the key creator, as a `DRAFT` entry. Body: `projectId`, `date`, `durationMinutes` (1 to 1440) and an optional `description`. A project that is not active answers 400 and a project of another organization answers 404. |

- Time entries never include the hourly rate, in lists or in the entry that `POST` returns.
- The list is capped at 1000 entries before pagination, so `meta.total` never exceeds 1000. Narrow the period or the
  project when you need to read more.
- The `date` of an entry is returned as midnight UTC, for example `2026-04-06T00:00:00.000Z`. The body of `POST` takes a
  plain date.

### Webhook endpoints

See the next section.

## Webhooks

A webhook endpoint is a URL of yours that receives an event as a signed `POST`. Use HTTPS: the body carries business
data, and the signature protects the body but not the secrecy of the channel.

The URL must use `https` and resolve to a public address. A URL that points to the instance itself, a private network
(for example `10.0.0.0/8` or `192.168.0.0/16`), a link-local address such as the cloud metadata service
`169.254.169.254`, or another reserved range answers 400 when you register it. The address is checked again when each
delivery connects, so a name that later resolves to a private address gets a `FAILED` delivery and no request. A
self-hosted instance that delivers to a receiver on its own network, such as n8n, sets
`WEBHOOK_ALLOW_PRIVATE_TARGETS=true`: `http` and private addresses are then accepted.

Events:

| Event | Sent when |
|-------|-----------|
| `deal.created` | A deal is created in the web application. |
| `proposal.signed` | A client signs a proposal. |
| `project.created` | A project is created after a signature. |
| `payment.received` | A payment moves to paid. |

### Manage endpoints

These routes keep their original raw answers: there is no `{ success, data }` envelope. Error answers use the envelope.

| Operation | Raw answer |
|-----------|------------|
| `POST /webhooks` with `{ "url": "https://example.com/hook", "events": ["deal.created"] }` | `201` and `{ "id", "url", "events", "active", "secret" }`. The `secret` is shown here once and never again. Store it. |
| `GET /webhooks` | `200` and a bare array of `{ "id", "url", "events", "active", "createdAt", "updatedAt" }`. The secret is never listed. |
| `PATCH /webhooks/{id}` with `{ "active": false }` | `200` with an empty body, also when no endpoint of the organization has this id. |
| `DELETE /webhooks/{id}` | `200` and `{ "success": true }`. An unknown id, or an id of another organization, answers 404. |
| `GET /webhooks/deliveries` | `200` and a bare array of the 50 most recent deliveries, newest first, without pagination. Each has `id`, `webhookEndpointId`, `event`, `status` (`PENDING`, `DELIVERED`, `FAILED`), `responseCode`, `attemptCount`, `deliveredAt` and `createdAt`. |
| `POST /webhooks/deliveries/{id}/replay` | `200` and `{ "success": true }`. The stored event is sent again. An unknown id answers 404. |

### How a delivery is sent

- Each delivery is one `POST` with a JSON body: the fields of the event, nothing else. The request has a 10 second
  timeout.
- There is one attempt and no automatic retry. Any 2xx answer marks the delivery `DELIVERED`. Any other answer, a
  timeout or a network error marks it `FAILED`. Redirects are not followed: a 3xx answer marks it `FAILED`. Retry a failed delivery with the replay route.
- A replay signs again with a new timestamp, so the replayed request passes the 5 minute check of the verifier below.
  The original delivery keeps its row and its `attemptCount` goes up; the replay is recorded as a new delivery.
- Headers:

| Header | Value |
|--------|-------|
| `Content-Type` | `application/json` |
| `X-Nolvi-Event` | The event name, for example `deal.created`. |
| `X-Nolvi-Timestamp` | The time of the delivery as Unix time in **milliseconds**. |
| `X-Nolvi-Signature-V2` | `sha256=` and the hex HMAC-SHA256 of `<timestamp>.<event>.<raw body>`. Verify this one. |
| `X-Nolvi-Signature` | `sha256=` and the hex HMAC-SHA256 of the raw body alone. Deprecated, see [Deprecation](#deprecation). |

## Verifying signatures

The signed message is the value of `X-Nolvi-Timestamp`, a dot, the value of `X-Nolvi-Event`, a dot, then the exact bytes
of the request body:

```
X-Nolvi-Signature-V2 = "sha256=" + hex(HMAC-SHA256(secret, X-Nolvi-Timestamp + "." + X-Nolvi-Event + "." + raw body))
```

The event is signed, so a request cannot be relabelled: route on the `X-Nolvi-Event` header only after the signature
has been verified with that same value. The legacy `X-Nolvi-Signature` does not cover the event.

**`X-Nolvi-Timestamp` is in milliseconds, not seconds.** Compare it with `Date.now()` or `time.time() * 1000`. A check
written for a timestamp in seconds, as some other providers use, rejects every delivery.

Rules for a correct receiver:

1. Use the raw body, as received, before any JSON parsing. Parsing and serializing again can change the bytes, and the
   signature no longer matches.
2. Pass the `X-Nolvi-Event` header exactly as received. Do not trim it or change its case.
3. Use the secret as the literal string returned when the endpoint was created. It is already text (64 hex
   characters): do not decode it as hex.
4. Reject a timestamp more than 5 minutes away from your clock. This stops a captured delivery from being replayed
   later. A replay from Nolvi carries a new timestamp.
5. Compare the signatures in constant time, after checking that the lengths are equal. A plain `===` leaks timing.

Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_MS = 5 * 60 * 1000;

export function verifyNolviSignatureV2(rawBody, timestamp, event, signature, secret, nowMs = Date.now()) {
  if (!timestamp || !event || !signature) return false;
  const sentMs = Number(timestamp);
  if (!Number.isFinite(sentMs) || Math.abs(nowMs - sentMs) > TOLERANCE_MS) return false;

  const expected =
    "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${event}.`).update(rawBody).digest("hex");
  const received = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (received.length !== wanted.length) return false;
  return timingSafeEqual(received, wanted);
}

// Express: keep the body raw on this route.
// app.post("/hooks/nolvi", express.raw({ type: "application/json" }), (req, res) => {
//   const ok = verifyNolviSignatureV2(
//     req.body,
//     req.get("X-Nolvi-Timestamp"),
//     req.get("X-Nolvi-Event"),
//     req.get("X-Nolvi-Signature-V2"),
//     process.env.NOLVI_WEBHOOK_SECRET,
//   );
//   if (!ok) return res.sendStatus(401);
//   const event = JSON.parse(req.body.toString("utf8"));
//   res.sendStatus(200);
// });
```

Python:

```python
import hashlib
import hmac
import time

TOLERANCE_MS = 5 * 60 * 1000


def verify_nolvi_signature_v2(raw_body: bytes, timestamp: str, event: str, signature: str, secret: str, now_ms: int | None = None) -> bool:
    if not timestamp or not event or not signature:
        return False
    try:
        sent_ms = int(timestamp)
    except ValueError:
        return False
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    if abs(now_ms - sent_ms) > TOLERANCE_MS:
        return False

    signed = f"{timestamp}.{event}.".encode() + raw_body
    expected = "sha256=" + hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature.encode(), expected.encode())
```

## Test vector

Use these values to check your implementation before you deploy it. The body is a test input, not a complete delivery.
A test in this repository recomputes both signatures from the secret, the timestamp, the event and the body, so the published values cannot drift.

- Secret: `nolvi_test_secret`
- Timestamp: `1733568000000`
- Event: `deal.created`
- Body: `{"event":"deal.created"}`
- X-Nolvi-Signature: `sha256=d6e2d43b9067465e5d03575bff07c636685721513c12666b8749a8d66deefb69`
- X-Nolvi-Signature-V2: `sha256=786413c677038c42551d865e53c43e79674299460f5ff9aadc982e7109253495`

With this timestamp your verifier accepts the pair only when the current time passed as `nowMs` is within 5 minutes of
`1733568000000`.

## Deprecation

`X-Nolvi-Signature` signs the body alone. A captured delivery can therefore be replayed at any time, and relabelled with
another `X-Nolvi-Event`, so `X-Nolvi-Signature-V2` was added: it covers the timestamp, the event and the body.

- `X-Nolvi-Signature` is deprecated. It is still sent, with exactly the value it always had, so existing receivers keep
  working.
- It stays until at least v2.0. No removal happens before then.
- New receivers should verify `X-Nolvi-Signature-V2` only. Move existing receivers when you can.
