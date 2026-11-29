# README captures

The README has no screenshot yet. Its Screenshots section holds the marker
`<!-- README-CAPTURES: pending owner validation -->` and links to this file. This file lists the captures to
produce and the pipeline that turns them into published images. No capture is invented or generated from
nothing: each one is a real screen of a running instance.

## Pipeline

1. Start a local instance with `pnpm dev:setup` and `pnpm dev` (see CONTRIBUTING.md). The seed creates two demo
   organisations without users; create the account and the demo data listed for each capture by hand, with
   fictional names only. Never capture a real client, a real SIREN, a real email address or a real amount.
2. Use the English interface, a 1440 x 900 browser window, the light theme and no browser extension in view.
3. Produce and edit each capture in the motion-lab repository through its `routing-motion-lab` skill, which
   applies the visual style of the project.
4. Check every image with `node tools/controle_image.mjs` in the motion-lab repository. An image that fails the
   check is not used.
5. Show each image and its 690 px board to the owner. Only images the owner validates go further.
6. Commit the validated files under `docs/assets/` with the target names below, then replace the
   `README-CAPTURES` marker and its sentence in `README.md` with the images (Markdown image syntax with a short
   alt text). `tests/readme-releasing.spec.ts` fails if the README points to an image that is not in the
   repository.

## Captures

### Pipeline dashboard

- Id: `capture-01-pipeline`
- Screen: dashboard, CRM pipeline (kanban of deals).
- Shows: deals spread over the pipeline columns, one deal being dragged or highlighted.
- Demo data: one organisation "Studio Exemple", eight deals for four fictional clients, amounts between 2,000
  and 25,000 EUR.
- Size: 1440 x 900 PNG, displayed at 720 px wide.
- Target: `docs/assets/capture-01-pipeline.png`

### AI proposal from a brief

- Id: `capture-02-ai-proposal`
- Screen: proposal editor right after an AI generation from a brief.
- Shows: the brief on one side, the generated proposal and its priced quote lines on the other.
- Demo data: a short fictional brief (website redesign for a bakery), an AI provider configured on a model of
  the public validated list, three won proposals in the dataset.
- Size: 1440 x 900 PNG.
- Target: `docs/assets/capture-02-ai-proposal.png`

### Public proposal and e-signature

- Id: `capture-03-proposal-signature`
- Screen: public proposal page seen by the client, signature step.
- Shows: the proposal with its quote total and the signature form.
- Demo data: the proposal of capture 02, sent to a fictional client contact.
- Size: 1440 x 900 PNG.
- Target: `docs/assets/capture-03-proposal-signature.png`

### Invoice with Factur-X and the legal checklist

- Id: `capture-04-invoice-facturx`
- Screen: invoice detail before issue, with the legal checklist passed and the Factur-X download available after
  issue.
- Shows: invoice lines with VAT per rate, the checklist items in a passed state, the invoice number.
- Demo data: a budget invoice for the project born from capture 03, fictional SIREN and SIRET values that pass
  the format checks, a deposit already deducted.
- Size: 1440 x 900 PNG.
- Target: `docs/assets/capture-04-invoice-facturx.png`

### Client portal

- Id: `capture-05-client-portal`
- Screen: client portal home after a magic-link sign-in.
- Shows: the client's proposals, payments and project status, with the organisation's logo and colour.
- Demo data: the fictional client of captures 03 and 04, a branding logo made for the demo.
- Size: 1440 x 900 PNG.
- Target: `docs/assets/capture-05-client-portal.png`

### MCP connector in an assistant

- Id: `capture-06-mcp-assistant`
- Screen: an AI assistant connected to the Kessel MCP server, answering a question about the pipeline and
  preparing a draft.
- Shows: the assistant's answer built from Kessel data, and the draft it prepared (never an issued document).
- Demo data: the organisation of capture 01, a connector authorised through the OAuth consent screen.
- Size: 1440 x 900 PNG.
- Target: `docs/assets/capture-06-mcp-assistant.png`

### Short demo of the full loop

- Id: `capture-07-demo-loop`
- Screen: dashboard, from a deal to a signed proposal to an issued invoice.
- Shows: the loop in one short sequence, without sound, under 20 seconds.
- Demo data: the data of captures 01 to 04.
- Size: 1280 x 800 GIF or MP4, under 5 MB.
- Target: `docs/assets/capture-07-demo-loop.gif`
