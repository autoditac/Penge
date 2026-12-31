"""Growney ingest connector (Sutor Bank Depotauszug PDF + mein.growney.de JSON bundle).

Growney is a German robo-advisor whose accounts are held at
Sutor Bank as the regulated custodian. Penge supports both:

- sanitized JSON bundles exported from ``https://mein.growney.de``
  (``penge.growney-bundle.v1``, ADR-0079), carrying multi-goal ETF holdings,
  transactions, and daily historical valuations;
- quarterly Sutor Bank **Depotauszug** PDFs (``parse_depotauszug`` /
  ``parse_pdf``) as a first-class fallback.
"""

from penge.ingest.growney.bundle import (
    GROWNEY_BUNDLE_SCHEMA,
    GrowneyBundle,
    GrowneyGoalBundle,
    is_growney_bundle_bytes,
    parse_growney_bundle,
    parse_growney_bundle_data,
)
from penge.ingest.growney.constants import (
    ACCOUNT_KIND_AKTIEDEPOT,
    BOOKING_EXTERNAL_ID_PREFIX,
    GROWNEY_WEB_TXN_TYPE_MAP,
    HISTORY_TICKER_PREFIX,
    PROVIDER,
    TXN_KIND_BUY,
    TXN_KIND_DEPOSIT,
    TXN_KIND_DIVIDEND,
    TXN_KIND_FEE,
    TXN_KIND_SELL,
    TXN_KIND_TAX,
    TXN_KIND_WITHDRAWAL,
)
from penge.ingest.growney.exporter import (
    build_bundle_from_growney_portal_responses,
    render_browser_export_snippet,
)
from penge.ingest.growney.loader import LoadResult, load_bundle, load_files, load_records
from penge.ingest.growney.models import (
    ParsedDepotauszug,
    ParsedHistoricalValuation,
    ParsedHolding,
    ParsedTransaction,
)
from penge.ingest.growney.parser import (
    parse_depotauszug,
    parse_holdings_rows,
    parse_pdf,
    parse_transactions_rows,
    synthesize_external_id,
)

__all__ = [
    "ACCOUNT_KIND_AKTIEDEPOT",
    "BOOKING_EXTERNAL_ID_PREFIX",
    "GROWNEY_BUNDLE_SCHEMA",
    "GROWNEY_WEB_TXN_TYPE_MAP",
    "HISTORY_TICKER_PREFIX",
    "PROVIDER",
    "TXN_KIND_BUY",
    "TXN_KIND_DEPOSIT",
    "TXN_KIND_DIVIDEND",
    "TXN_KIND_FEE",
    "TXN_KIND_SELL",
    "TXN_KIND_TAX",
    "TXN_KIND_WITHDRAWAL",
    "GrowneyBundle",
    "GrowneyGoalBundle",
    "LoadResult",
    "ParsedDepotauszug",
    "ParsedHistoricalValuation",
    "ParsedHolding",
    "ParsedTransaction",
    "build_bundle_from_growney_portal_responses",
    "is_growney_bundle_bytes",
    "load_bundle",
    "load_files",
    "load_records",
    "parse_depotauszug",
    "parse_growney_bundle",
    "parse_growney_bundle_data",
    "parse_holdings_rows",
    "parse_pdf",
    "parse_transactions_rows",
    "render_browser_export_snippet",
    "synthesize_external_id",
]
