# PFA pension statements

Provider slug: `pfa`.
Account kinds: `aldersopsparing`, `ratepension`, `livrente` (one
account per scheme on the policy).
Account currency: `DKK`.
Source format: **PDF** (annual _Pensionsoversigt_ or a printout from Mit PFA) or **JSON** (sanitized Mit PFA bundle, `penge.mit-pfa-bundle.v1`).

PFA's customer portal does not expose a stable export endpoint
that covers historical scheme-level balances, contributions and
PAL-skat. Download the annual statement or open one of the savings
views in Mit PFA and print it to PDF. Both pdfplumber (text-embedded PDFs) and a Tesseract
OCR fallback (scanned image-only PDFs) are supported.

## Mit PFA JSON bundle (`penge.mit-pfa-bundle.v1`)

Instead of printing two separate PDF views from Mit PFA, you can export a
single sanitized JSON bundle during your interactive MitID session (see
[ADR-0073](../decisions/0073-mit-pfa-json-bundle-import.md)).

1. Print the read-only browser export snippet:

   ```bash
   uv run --group db --group http penge-pfa --print-export-snippet --year 2026
   ```

2. Sign in to `https://mit.pfa.dk` via MitID, open **Opsparingsoversigt**
   for your policy, and paste the snippet into the browser DevTools console.
   It fetches only read-only `/ds/api/...` endpoints using the active
   same-origin session, strips CPR numbers, employer names, and session/document
   tokens in-browser, and downloads `mit-pfa-bundle-<YYYY-MM-DD>.json`.
3. Upload the JSON file in Penge **Imports** (auto-detected as `pfa`) or load
   it via the CLI:

   ```bash
   uv run --group db --group http penge-pfa --entity-name "Your Name" \
       ~/Downloads/mit-pfa-bundle-2026-12-30.json
   ```

| Bundle section        | Penge target table                  | Additive to net worth? |
| --------------------- | ----------------------------------- | ---------------------- |
| `products`            | `holding_snapshot` (`PFA:PRODUCT:*`) | Yes                    |
| `policy_summary`      | `pfa_policy_summary` (incl. PAL-skat, ÅOK, ÅOP) | No (reference)         |
| `historical_balances` | `pfa_policy_balance_observation`    | No (reference)         |
| `contributions`       | `pfa_policy_contribution`           | No (reference)         |
| `payout_projections`  | `pfa_payout_projection`             | No (FIRE forecast)     |

Unknown fields and forbidden PII/credential keys (`cprnr`, `cookies`,
`token`, `firmaNavn`) are rejected at parse and upload time.

## Which Mit PFA view to import

For current pension balances, choose **Opsparingsoversigt** with the
**Opsparing per produkt** table. For policy-wide year-to-date information,
choose **Opsparingsregnskab**. The portal may give both PDFs the same filename.
Use **Imports** with automatic detection, check the date and rows, and assign
the owner before committing. Explicitly selecting PFA uses the same parser.

| Mit PFA section                                                                          | Penge target                                                                         |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `Pensionsordning`, `Opsparing pr.`                                                       | Policy number and observation date                                                   |
| `Opsparing per produkt`                                                                  | One `holding_snapshot` per product in DKK, quantity one, ticker `PFA:PRODUCT:<KIND>` |
| `Samlet værdi af opsparing` at start and end                                             | Opening and closing balances in `pfa_policy_summary`                                 |
| `Indbetaling`, `Arbejdsmarkedsbidrag`, insurance, administration, other items and return | Signed cumulative policy figures, **not** product transactions                       |
| `Ikke afregnet pensionsafkastskat`, pending discount                                     | Informational fields only, not tax paid or a credited rebate                         |

`Livsvarig livspension` maps to `livrente`. Product balances must add up to
`I alt` within 0.01 DKK. The signed policy movements must independently
reconcile opening to closing within the same tolerance. Values are not
adjusted to force a match. The rounded cover value and `Opsparing per koncept`
are not additional assets. The two views can show different totals on the same date.

Reimporting the same observation updates it. Never sum policy summaries
across dates or add them to the portfolio. A policy summary alone does not
change net worth. If a product already has annual fund-level holdings,
continue using that breakdown: mixing the two representations for the same
policy and product is rejected in either order, including historical imports.
Product totals contain no product-level cash flows: they remain in net worth,
but return factors are unavailable for affected accounts and aggregate scopes
while those balances are present.

A complete product overview replaces the stored product set for a correction
on the same observation date; an omitted product is set to zero for that date.
If any product row is excluded during review, this reconciliation is disabled
so the excluded row is not mistaken for a closure. An omission on a later
observation date does not close a product: its last known balance remains
carried forward rather than being zeroed automatically.
If a layout or reconciliation fails, export the complete view again or use
the annual statement instead. See [ADR-0061](../decisions/0061-pfa-portal-observations.md).

## Replacing a manual pension estimate

Reports link a manual `PFA <Scheme> <policy>` account to its imported
counterpart only when the owner, DKK currency, product kind and policy number
match uniquely. Policy-number hyphens do not matter. Since manually recorded
balances are represented as cash accounts, that account kind is accepted for
this strict label-and-policy match. Multiple sub-policies or manual candidates
stay separate and need review.

Refresh reports after committing the first balance. Until then, the account
list keeps the existing published manual balance. After refresh, the PFA
account includes the earlier manual history. On the first imported valuation
date and thereafter, only imported positions count, even if the imported
balance is zero or a newer manual estimate exists. Neither source is deleted.
A policy summary alone does not switch sources.
The handover date is excluded from account, household and affected asset-class
return factors when at least one non-null manual valuation predates the first
imported valuation; a source switch is not investment performance. PFA
transactions before the first imported valuation and manual-account
transactions on or after it are excluded from return flows. Discarded manual
snapshots do not extend the reporting date spine.
See [ADR-0063](../decisions/0063-pfa-manual-history.md).

## Annual Pensionsoversigt

| PFA section                                                                         | Penge target                                                                |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `Policenr.: …` header                                                               | identifies the policy (used for `account.external_id`)                      |
| `Opgjort pr. …` header                                                              | `holding_snapshot.as_of`                                                    |
| `Optjeningsperiode: … - …` header                                                   | `period_from`, `period_to` (used as `transaction.value_date`)               |
| Per-scheme summary table (`Aldersopsparing` / `Ratepension` / `Livsvarig livrente`) | one `account` + summary `transaction` rows                                  |
| Per-scheme `Investeringsprofil` table                                               | `holding_snapshot` rows + synthesised `instrument` rows (one per fund name) |

Each scheme on the policy becomes its own account. The
`account.external_id` is `<policy>:<scheme_kind>:<sub_policy_id>` and keeps
the spelling from the first import, so a single PFA policy with three schemes
yields three rows in `account` (and the loader's `LoadResult.accounts`
reflects that). Annual and portal imports match policy numbers after removing
hyphens, preserving the existing account and transaction IDs. If multiple
sub-policies make a scheme-level match ambiguous, the import is rejected
rather than merged.

## Scheme summary mapping

Each non-zero line of the per-scheme financial summary is posted
as one `transaction` row dated on `period_to` (or `as_of` when
`period_to` is missing from the statement):

| PFA label                                   | Penge `transaction.kind`                           | Sign                |
| ------------------------------------------- | -------------------------------------------------- | ------------------- |
| `Indbetaling - Arbejdsgiver` / `…firma`     | `deposit` (description: `Contribution (employer)`) | positive            |
| `Indbetaling - Privat` / `Egen indbetaling` | `deposit` (description: `Contribution (employee)`) | positive            |
| `Afkast`                                    | `dividend` (description: `Investment return`)      | as printed          |
| `Omkostninger` / `Gebyr` / `Administration` | `fee` (description: `Fees (Omkostninger)`)         | negated to negative |
| `PAL-skat` / `Pensionsafkastskat`           | `tax` (description: `PAL-skat`)                    | negated to negative |

`Primo` and `Ultimo` (opening / closing balances) are not posted
as transactions — they are reconciliation reference points only.
The reconciliation invariant the parser tests enforce is:

```text
opening + sum(contributions) + return - fees - pal_skat ≈ closing  (±0.01 DKK)
```

`Udbetaling` rows (withdrawals) are not yet emitted by the
parser; statements that contain them will skip those rows
silently. Filing a sample is welcome (#18 follow-up).

## Holdings (`Investeringsprofil`)

Each PFA fund line becomes one `holding_snapshot` row plus a
synthetic `instrument` row. The instrument ticker is generated
from the fund display name with the `PFA:` prefix:

```text
"PFA Plus AA"            -> "PFA:PFAPLUSAA"
"PFA Globale Aktier"     -> "PFA:PFAGLOBALEAKTIER"
"Hedge Lav Risiko"       -> "PFA:HEDGELAVRISIKO"
```

`quantity` is taken from the `Andele` column when present and
defaults to `1` otherwise (older PFA layouts only print
percentages and DKK market values).

## Stable transaction id

PFA's PDF does not assign a transaction id and the
financial-summary lines are aggregated across the whole
statement period. The loader synthesises a stable id by
hashing `(stored_policy_number, scheme_kind, sub_policy_id, txn_kind,
period_to, detail)` with sha256 and prefixing the first 16
hex chars with `pfa:`. See `synthesize_external_id`
in `penge.ingest.pfa.parser`. Re-running an ingest of the same
statement is therefore a no-op.

## OCR fallback

When pdfplumber returns less than 200 characters of embedded
text from the PDF (configurable via `_MIN_EMBEDDED_TEXT_LEN`),
the parser falls back to OCR via `pdf2image` + `pytesseract`,
rendered at 300 dpi and run with `lang="dan+deu"`. The tests
mock pytesseract so a successful CI run does not require Danish
language data; production hosts however do.

### Host dependencies

The OCR path shells out to native binaries; install them on
the ingest host before running with scanned PDFs:

```bash
# Debian/Ubuntu
sudo apt-get install tesseract-ocr tesseract-ocr-dan tesseract-ocr-deu poppler-utils

# Fedora
sudo dnf install tesseract tesseract-langpack-dan tesseract-langpack-deu poppler-utils

# macOS
brew install tesseract tesseract-lang poppler
```

The CI runner installs `tesseract-ocr`, `tesseract-ocr-dan`,
`tesseract-ocr-deu` and `poppler-utils` in the `pytest` job (see
`.github/workflows/ci.yml`).

## CLI

```bash
just ingest-pfa --entity-name "Your Name" \
    ~/Nextcloud/Documents/PFA/pensionsoversigt-2025.pdf
```

Or directly:

```bash
uv run --group db --group http --group parsers --group ocr \
    penge-pfa --entity-name "Your Name" \
    ~/Nextcloud/Documents/PFA/pensionsoversigt-2025.pdf
```

Pass `--no-ocr` to disable the OCR fallback (useful when ingesting
known-good text PDFs and you want a hard error on missing text).

## Test fixtures

`tools/generate_pfa_fixture.py` regenerates two synthetic PDFs
under `tests/ingest/pfa/fixtures/`:

- `sample_pensionsoversigt.pdf` — text-embedded, exercises
  pdfplumber's table extraction;
- `sample_pensionsoversigt_scanned.pdf` — image-only (the text
  PDF rasterised at 110 dpi), exercises the OCR fallback path.

The fixture builder uses synthetic policy numbers and amounts;
no real customer data is committed to the repository.
