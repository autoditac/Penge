"""Nordnet (Denmark) CSV and JSON bundle ingest connector.

Parses Nordnet's UTF-16LE CSV exports or sanitized MitID-assisted JSON
bundles (``penge.nordnet-bundle.v1``, ADR-0074) for the DK locale into
typed canonical records and upserts them into the operational Postgres
schema. See ADR-0008 for the data modelling rules.
"""

from penge.ingest.nordnet.bundle import (
    NORDNET_BUNDLE_SCHEMA,
    NordnetBundle,
    is_nordnet_bundle_bytes,
    parse_nordnet_bundle,
    parse_nordnet_bundle_data,
)
from penge.ingest.nordnet.config import AccountConfig, AccountsConfig, load_accounts_config
from penge.ingest.nordnet.constants import (
    ACCOUNT_KIND_AKTIEDEPOT,
    ACCOUNT_KIND_AKTIESPAREKONTO,
    ACCOUNT_KIND_OPSPARINGSKONTO,
    ACCOUNT_KINDS,
    TXN_KIND_BUY,
    TXN_KIND_CASH_INTEREST,
    TXN_KIND_DEPOSIT,
    TXN_KIND_DIVIDEND,
    TXN_KIND_INTERNAL_TRANSFER,
    TXN_KIND_SELL,
    TXN_KIND_TAX_ASK_CHARGE,
    TXN_KIND_TAX_ASK_PAYMENT,
    TXN_KIND_WITHDRAWAL,
)
from penge.ingest.nordnet.exporter import (
    build_bundle_from_nordnet_api_responses,
    render_browser_export_snippet,
)
from penge.ingest.nordnet.loader import (
    CASH_INSTRUMENT_KIND,
    CASH_TICKER_PREFIX,
    PROVIDER,
    LoadResult,
    load_bundle,
    load_files,
    load_records,
)
from penge.ingest.nordnet.models import (
    ParsedCashBalance,
    ParsedHolding,
    ParsedHoldingsFile,
    ParsedTransaction,
)
from penge.ingest.nordnet.parser import (
    UnknownAccountError,
    derive_cash_balances,
    instrument_map_from_transactions,
    parse_holdings,
    parse_holdings_file,
    parse_holdings_filename,
    parse_transactions,
)

__all__ = [
    "ACCOUNT_KINDS",
    "ACCOUNT_KIND_AKTIEDEPOT",
    "ACCOUNT_KIND_AKTIESPAREKONTO",
    "ACCOUNT_KIND_OPSPARINGSKONTO",
    "CASH_INSTRUMENT_KIND",
    "CASH_TICKER_PREFIX",
    "NORDNET_BUNDLE_SCHEMA",
    "PROVIDER",
    "TXN_KIND_BUY",
    "TXN_KIND_CASH_INTEREST",
    "TXN_KIND_DEPOSIT",
    "TXN_KIND_DIVIDEND",
    "TXN_KIND_INTERNAL_TRANSFER",
    "TXN_KIND_SELL",
    "TXN_KIND_TAX_ASK_CHARGE",
    "TXN_KIND_TAX_ASK_PAYMENT",
    "TXN_KIND_WITHDRAWAL",
    "AccountConfig",
    "AccountsConfig",
    "LoadResult",
    "NordnetBundle",
    "ParsedCashBalance",
    "ParsedHolding",
    "ParsedHoldingsFile",
    "ParsedTransaction",
    "UnknownAccountError",
    "build_bundle_from_nordnet_api_responses",
    "derive_cash_balances",
    "instrument_map_from_transactions",
    "is_nordnet_bundle_bytes",
    "load_accounts_config",
    "load_bundle",
    "load_files",
    "load_records",
    "parse_holdings",
    "parse_holdings_file",
    "parse_holdings_filename",
    "parse_nordnet_bundle",
    "parse_nordnet_bundle_data",
    "parse_transactions",
    "render_browser_export_snippet",
]
