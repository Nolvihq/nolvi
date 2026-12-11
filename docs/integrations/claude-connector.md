# Connect Claude to Nolvi

Nolvi runs an MCP server at `/mcp`. Claude can use it as a custom connector: it reads data of your organization and
prepares drafts for you. This guide covers how to connect it, what the OAuth part does, the tools Claude gets, and what
is still missing for a listing in the Claude connector directory.

## What it does

- An assistant reads proposals, projects, invoices, time entries and profitability, within the rights of the user who
  connects it.
- It can prepare drafts: proposals, time entries and invoices. It can also edit these drafts while they are still
  drafts.
- Issuing, sending, signing, deleting and transmitting a document to an e-invoicing platform stay in the Nolvi
  interface. No tool does them, and the tests of the repository fail if a tool name or description suggests it.

## Requirements

- A Nolvi instance reachable on a public HTTPS domain. Claude cannot reach an instance on `localhost`. See "Domain and
  HTTPS" in [the self-hosting guide](../self-hosting.md#domain-and-https).
- `BETTER_AUTH_URL` set to that public address: the OAuth addresses that Nolvi publishes are built from it.
- An owner of the organization must allow assistants. The switch is under Settings, "Connected assistants", "Allow AI
  assistants to connect". When it is off, every connection is refused, existing ones included.

## Add Nolvi as a custom connector

1. In Settings, "Connected assistants", copy the server address. It is `https://<your-domain>/mcp`.
2. In Claude, add a custom connector and paste the address. Claude finds the OAuth setup by itself: you do not enter a
   client id or a secret.
3. Sign in to Nolvi if you are not signed in. Nolvi shows a consent screen with the rights the assistant asks for.
4. Approve. The connection then appears in "Connected assistants", with the assistant name, the user and the rights.

The consent screen offers two levels:

| Scope | What it gives |
|-------|---------------|
| `nolvi:read` | Read access. A viewer, or an application that only asks to read, gets only this. |
| `nolvi:write` | Preparing and editing drafts, on top of reading. Never more than the rights of the user. |

A third scope, `offline_access`, lets the assistant renew its access without asking you to sign in again.

An assistant that generates a proposal with the Nolvi AI uses the AI quota of the user, and only when AI is enabled for
the organization.

## What Nolvi implements

This is what a Claude connector needs from the server. Each point is covered by a test of the repository
(`apps/api/src/mcp/oauth-flow.spec.ts` walks the whole path).

- A `401` answer on `/mcp` without a token, with a `WWW-Authenticate: Bearer resource_metadata="..."` header that
  points at the metadata of the protected resource.
- Protected resource metadata, at `/.well-known/oauth-protected-resource`.
- Authorization server metadata, at `/.well-known/oauth-authorization-server/api/auth`, which lists the registration
  endpoint, the token endpoint and the supported code challenge method.
- Dynamic client registration (DCR). Claude registers itself with the redirect address
  `https://claude.ai/api/mcp/auth_callback`. Other redirect addresses are refused unless they are on the allow list of
  the server.
- PKCE with the `S256` method on the authorization code flow.
- A token endpoint that accepts `application/x-www-form-urlencoded` requests.
- Refresh tokens, with rotation. Observed in the test: after a refresh token is exchanged once, the new access token is
  accepted by `/mcp`, and exchanging the original refresh token a second time answers `400` with `invalid_grant`. A
  stolen refresh token that was already used does not work.
- A check of the rights on every call: the consent given, the current role of the user in the organization and the
  organization switch described above. Revoking a connection stops it at once.

## Tools

The server exposes 17 tools. Each has a title, shown in the language of the organization, and the hints that say
whether it only reads. The list is fixed by a test: a new tool does not appear without a review.

Read tools:

| Tool | Title | What it returns |
|------|-------|-----------------|
| `list_projects` | List projects | Projects, newest first. |
| `get_project` | Read a project | Status, budget and payments of one project. |
| `list_proposals` | List proposals | Proposals, newest first. |
| `get_proposal` | Read a proposal | Body, lines, totals and VAT of one proposal. |
| `list_invoices` | List invoices | Invoices, with filters on project and overdue. |
| `get_invoice` | Read an invoice | Lines, totals, status, client and linked credit notes. |
| `list_billable_time` | List billable time | Approved, billable, not yet invoiced entries of a project. |
| `list_time_entries` | List time entries | Time entries of the connected user. An owner can read other members. |
| `get_profitability` | Read profitability | Budget, cost, time value, invoiced amount and margin per project. Owner only. |
| `list_deals` | List deals | Deals, newest first. |
| `list_pricing_items` | List pricing items | The pricing grid of the organization. |

Draft tools, available with the `nolvi:write` scope:

| Tool | Title | What it does |
|------|-------|--------------|
| `create_proposal_draft` | Create a proposal draft | Saves a draft proposal that the assistant wrote, for a deal. |
| `generate_proposal_draft` | Generate a proposal draft | Has the Nolvi AI write a draft proposal from a brief. |
| `update_proposal_draft` | Edit a proposal draft | Edits a proposal while it is a draft. |
| `log_time` | Log time | Records a time entry of the connected user on an active project. |
| `create_invoice_draft` | Create an invoice draft | Prepares a draft invoice, with the same rules as the interface. |
| `update_invoice_draft` | Edit an invoice draft | Edits an invoice while it is a draft. |

The same data is available to scripts through the [REST API](../api/README.md), with the same rules on roles.

## Revoking access

In Settings, "Connected assistants", the table lists the connections. An owner sees all of them, a member sees their
own. Choose "Revoke" on a row and confirm. The assistant is refused from the next call. An owner can also turn off the
organization switch to refuse every connection at once.

## Directory listing

The Claude connector directory is a separate step from the connection above. Nolvi does not have a listing, and this
release does not submit one. This section says what is in the way. It reflects the Claude documentation as read in
December 2026: check it again before anyone submits.

What Nolvi meets today:

- The OAuth path of the previous section: DCR, PKCE `S256`, the `401` with `resource_metadata`, form-encoded token
  requests, the `https://claude.ai/api/mcp/auth_callback` redirect, and refresh rotation.
- A `title` on each of the 17 tools, and the read-only or write hints on each of them. Reading and writing are separate
  tools.

What it does not meet, or cannot meet as a project:

- **One listing is one service address.** A self-hosted Nolvi has one address per instance, so no single address can be
  listed. The remaining shapes are a listing that describes an address pattern, or a listing for a hosted instance run
  by someone. Claude's documentation says that an address-pattern listing needs the Verified label, and no
  self-hosted precedent was found.
- **DCR registers a new client for each connection.** Claude supports DCR and Client ID Metadata Documents (CIMD), and
  recommends CIMD, or credentials held by Anthropic, for directory servers with a lot of traffic. Nolvi implements DCR
  only. This is a gap to weigh at submission, not a blocker for custom connectors.

The submission is an action of the project owner, with their own account. Nothing in this repository does it.
