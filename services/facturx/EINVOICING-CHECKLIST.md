# E-invoicing checklist before the first real transmission

## Purpose

This is the gate before Kessel sends a first real invoice to an approved platform (PA). It backs
success criterion 5 of phase 6 (decision D-14): the deposit, final and credit documents Kessel
transmits must pass a PDF/A-3b validator and the EN 16931 schematron, and the rules behind them must
be traceable to a source.

Status values used in the table below:

- `verified (fetched <date>)`: the source was fetched and read by the phase researcher.
- `carried`: taken from an earlier research document of this repository, not re-fetched here.
- `to be read by a human`: the source exists but nobody has read it yet.
- `unverified`: stated from memory, no checkable citation. Do not rely on it.

## Automated evidence

The module `services/facturx/tests/test_einvoice_fixtures_pdfa.py` renders 17 documents through
`POST /facturx/generate` and checks the PDF itself, not only the XML:

| Test | What it proves |
|------|----------------|
| `test_pa_document_passes_verapdf_3b` | `verapdf -f 3b` reports the PDF as PDF/A-3b compliant (`isCompliant="true"`, `nonCompliant="0"`) |
| `test_pa_document_xml_passes_base_schematron` | the XML re-extracted from the PDF passes the EN 16931 schematron (option `base`) |
| `test_pa_document_xml_passes_fr_ctc_schematron` | the same XML passes the French CTC schematron (option `fr-ctc`); skipped for the foreign buyer fixture `client_etranger` |
| `test_pa_document_declares_en16931_profile` | the XMP declares `fx:ConformanceLevel = EN 16931`, never MINIMUM, BASIC WL, BASIC or EXTENDED |

The 17 documents are: deposit invoices (type 386) `depot_paye`, `depot_paye_debits`; final invoices
(type 380, citing the deposit) `solde_deux_taux`, `solde_plafonne`, `solde_reste`, `solde_net_zero`,
`solde_historique`, `solde_mixte`, `solde_centime`; credit notes `avoir_depot` (type 503),
`avoir_solde` and `avoir_services` (type 381); reform invoices `services`, `biens_livraison`,
`mixte_debits`, `client_public`, `client_etranger`.

The module runs inside the service Docker image only (veraPDF, WeasyPrint and saxonche are not on the
host). The CI job `facturx-conformance` builds the image and runs the whole `tests/` folder, so the
module is re-run on every push without a workflow change. Local run:

```bash
docker build -t kessel-facturx:ci services/facturx
docker run --rm kessel-facturx:ci uv run pytest -v tests/test_einvoice_fixtures_pdfa.py
```

## Sourced rules

| Rule | Source | Location | Status |
|------|--------|----------|--------|
| Invoice lifecycle statuses 200 to 213: 200 Deposited, 210 Refused, 212 Collected and 213 Rejected are mandatory, the others optional | DGFiP external specifications v3.2 (2026-04-30), general dossier "0- Dossier de specifications externes FE - Dossier general_v3.2.pdf", zip sha256 `cd8f6e817e37f329e6f62a35aa131b78a51379bec953445b774fa8adbaaa3862` (`https://www.impots.gouv.fr/sites/default/files/media/1_metier/2_professionnel/EV/2_gestion/290_facturation_electronique/specification_externes_b2b/specifications-externes-v3.2.zip`) | Tableau 8 "Les statuts d'une facture" | verified (fetched 2026-11-25, phase 6 research 1.5) <!-- i18n-ignore: French title or term quoted verbatim from the source --> |
| For a refused or rejected invoice the supplier makes an internal accounting cancellation (internal credit note) that must not generate regulatory data (F1) to the PPF | same dossier | section 3.6.4 "Les statuts obligatoires d'une facture", pages 58 to 60 | verified (fetched 2026-11-25, phase 6 research 1.5) <!-- i18n-ignore: French title or term quoted verbatim from the source --> |
| Uniqueness control on invoice number, supplier SIREN and year of production; a second submission can be rejected as `REJ_UNI` | same dossier | note 109 | verified (fetched 2026-11-25, phase 6 research 1.7) |
| The PA may regenerate the corrected regulatory data file under the same invoice number; an anomaly in the invoice data itself calls for a new compliant number | same dossier | section 3.6.9, cases 1 and 2 | verified (fetched 2026-11-25, phase 6 research 1.7) |
| The role of AFNOR XP Z12-012: formats and profiles of invoice and lifecycle messages, exhaustive status list | DGFiP page `https://www.impots.gouv.fr/specifications-externes-b2b` (wording repeated in the dossier) | page text, dossier line 346 | verified for the role (fetched 2026-11-25); the norm itself: to be read by a human |
| The role of AFNOR XP Z12-013: API between company information systems and PAs (Flow service 1.3.0, Directory service 1.3.0) | same DGFiP page | page text | verified for the role (fetched 2026-11-25); the norm itself was not read, only SUPER PDP's copies of its OpenAPI (`xp-z12-013-flow-1.3.0.json` sha256 `0dd90dce1874b8ba07facfa382cdc0e55f5d0a01aaec5fd18ef8799430041ed9`, `xp-z12-013-directory-1.3.0.json` sha256 `e7f7abb388ba59ace9dc21ed34cca83af5fbb660e52b47ecb528a3dbc6dc86ee`) |
| The role of AFNOR XP Z12-014: B2B use cases (the deposit and final invoice cases are defined there) | same DGFiP page | page text, dossier line 346 | verified for the role (fetched 2026-11-25); XP Z12-014 itself: to be read by a human |
| AFNOR XP Z12-012 content (profiles, status list, reason codes MDT-113) | AFNOR, link on the DGFiP page; SUPER PDP says it is available free of charge (article 6) | whole norm | to be read by a human |
| SUPER PDP accepts Factur-X EN 16931, which means BT-24 `urn:cen.eu:en16931:2017` | SUPER PDP documentation, `pa-spec/superpdp-docs/article-10.json` (FAQ, `https://api.superpdp.tech/internal/articles/10/html`) | FAQ article 10 | verified (fetched 2026-11-25) |
| Buyer electronic address: `<URIID schemeID="0225">` carrying the SIREN in most cases | SUPER PDP documentation, article 10 | FAQ article 10 | verified (fetched 2026-11-25) |
| In the sandbox the electronic invoicing address has the format `315143296_XXX` | SUPER PDP documentation, article 10 | FAQ article 10 | verified (fetched 2026-11-25) |
| Pre-check at submission: the receiver address must exist in the Peppol directory and the format must be supported by the destination; failure is an HTTP 400, not a lifecycle status | SUPER PDP OpenAPI `superpdp.json` (sha256 `ac23547021c539c0c0c1e755cdb11c009a2c655896dde6bd552f94cb1935fe3a`, version 1.41.0.beta), parameter `disable_pre_check`; article 10 for the message | path `/v1.beta/invoices` `post` | verified (fetched 2026-11-25) |
| `processing_rule=B2B`: the PA raises an error when its computed rule differs from the given one | SUPER PDP OpenAPI `superpdp.json`, parameter `processing_rule` of `InvoicesCreate` | path `/v1.beta/invoices` `post` | verified (fetched 2026-11-25) |
| `external_id` query parameter length (36 on the query, 64 in the schema) | SUPER PDP OpenAPI `superpdp.json` and release note 1.36 (article 8) | `InvoicesCreate` | verified (fetched 2026-11-25) |
| Events are polled, webhooks are not available yet | SUPER PDP documentation, article 8 (release notes) and article 14 (synchronisation) | articles 8 and 14 | verified (fetched 2026-11-25) |
| A deposit invoice issued after the payment was received carries frame B2, S2 or M2 (or B1, S1, M1), BT-113 equal to BT-112 and BT-115 equal to 0 | AFNOR usage guide V1.2 and V1.3 as quoted in the phase 3 research (`03-RESEARCH.md`) | phase 3 research, deposit section | carried from phase 3 research |
| BOFiP BOI-TVA-DECLA-30-20-10-10, section 120 "V. Les acomptes": an invoice is due for deposits received | `https://bofip.impots.gouv.fr/bofip/13242-PGP.html/identifiant=BOI-TVA-DECLA-30-20-10-10-20211222` | section 120 | carried from phase 3 research <!-- i18n-ignore: French title or term quoted verbatim from the source --> |
| BOFiP BOI-TVA-DECLA-30-20-20-10, section 60: the obligation covers deposit invoices, and the final invoice must refer to the deposit invoices | `https://bofip.impots.gouv.fr/bofip/140-PGP.html/identifiant=BOI-TVA-DECLA-30-20-20-10-20131018` | section 60 | carried from phase 3 research |
| BOFiP BOI-TVA-DECLA-30-20-20-20, sections 160 to 170: reduced mentions on deposit invoices | `https://bofip.impots.gouv.fr/bofip/142-PGP.html/identifiant=BOI-TVA-DECLA-30-20-20-20-20220119` | sections 160 to 170 | carried from phase 3 research |
| BOFiP BOI-TVA-BASE-20-50-10, section 70: the option for VAT on debits cannot delay the VAT due on deposits | `https://bofip.impots.gouv.fr/bofip/998-PGP.html/identifiant=BOI-TVA-BASE-20-50-10-20120912` | section 70 | carried from phase 3 research |
| BOFiP BOI-TVA-BASE-20-20, sections 30 and 70: VAT is due when each deposit is collected | `https://bofip.impots.gouv.fr/bofip/283-PGP.html/identifiant=BOI-TVA-BASE-20-20-20181107` | sections 30 and 70 | carried from phase 3 research |
| No legal deadline was found for issuing a deposit invoice | phase 3 research, BOI-TVA-DECLA-30-20-10-40 has no occurrence of "acompte" | `03-RESEARCH.md` | unverified (assumption, to confirm with an accountant) <!-- i18n-ignore: French title or term quoted verbatim from the source --> |
| A credit note that cancels a rejected or refused invoice is not transmitted (`NOT_APPLICABLE`, reason `CORRECTS_REJECTED_OR_REFUSED`) | derived from DGFiP section 3.6.4 above; what a PA does when it receives such a credit note through its API is not documented | phase 6 research, assumption A-22 and open question 1 | unverified (assumption, to confirm with an accountant) |
| Meaning of the status `fr:220` and of the `ppf:*` event sequences | not documented in the fetched sources | phase 6 research 1.5 and open question 7 | unverified (stored raw, displayed generically, never translated) |

## Open points for a human before the first real run

1. **Credit note cancelling a rejected or refused invoice (A-22).** An accountant confirms that such a
   credit note stays internal and is not sent to the PA (DGFiP section 3.6.4, pages 58 to 60). Until
   then Kessel marks it `NOT_APPLICABLE` and shows it in the interface.
2. **SUPER PDP pricing tier.** The tariff page (`https://www.superpdp.tech/tarifs`, 2026-11-25) lists a
   free "Compte" tier and an "API" tier at 0.01 EUR excluding VAT per invoice. It does not say which one
   applies to client-credentials API use by a single company. Ask SUPER PDP.
3. **Number reuse after a technical rejection.** The sources do not settle it. The default stays: a
   rejected or refused number is never reused. Resending the same frozen bytes is allowed only when the
   PA never accepted the upload. Ask SUPER PDP support in the same step.
4. **Sandbox addresses.** Set `ClientOrg.routingAddress` of the test buyer to its sandbox address
   (`315143296_XXX` format) before the first live test, otherwise the pre-check fails on the SIREN
   derived address.
5. **Specification drift.** Re-fetch `https://api.superpdp.tech/openapi/superpdp.json` (unversioned URL,
   41 beta releases in 12 months), compare its sha256 with the pinned value above and diff it against
   the copy in `packages/einvoicing/openapi/` before any real run.
6. **Accountant reading of the first pilot invoices.** An accountant reads the first deposit and final
   invoices of the pilot client (backlog 999.1 and 999.2, UAT 03 test 2), with the one-page note and two
   sample invoices.
7. **Norms not read.** A human reads AFNOR XP Z12-012 and XP Z12-014. The phase researcher read only the
   DGFiP dossier and the DGFiP page describing them.

## Privacy rule

The online SUPER PDP validator may be used as a second manual opinion only with the synthetic fixtures
of this repository (`services/facturx/tests/conftest.py`), never with client data.
