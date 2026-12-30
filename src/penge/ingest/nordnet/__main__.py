"""CLI entry point for the Nordnet loader and browser export snippet.

Usage::

    penge-nordnet \\
        --transactions /path/to/20260507-...csv \\
        --holdings "/path/to/Depotoversigt for kontonummer 99999990, 7.5.2026.csv" \\
        --accounts-config config/nordnet-accounts.yaml

    penge-nordnet \\
        --bundle /path/to/nordnet-bundle-2026-12-30.json \\
        --accounts-config config/nordnet-accounts.yaml

    penge-nordnet --print-export-snippet --from 2026-01-01

Reads ``DATABASE_URL`` (or assembled ``POSTGRES_*``) just like the
ECB FX loader.
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
from datetime import date

from sqlalchemy import create_engine

from penge.ingest.nordnet.config import load_accounts_config
from penge.ingest.nordnet.exporter import render_browser_export_snippet
from penge.ingest.nordnet.loader import load_bundle, load_files
from penge.ops.sentry import init_sentry

log = logging.getLogger("penge.ingest.nordnet")


def _database_url() -> str:
    url = os.environ.get("DATABASE_URL")
    if url:
        return url
    user = os.environ.get("POSTGRES_USER", "penge")
    password = os.environ.get("POSTGRES_PASSWORD", "")
    host = os.environ.get("POSTGRES_HOST", "localhost")
    port = os.environ.get("POSTGRES_PORT", "5432")
    db = os.environ.get("POSTGRES_DB", "penge")
    return f"postgresql+psycopg://{user}:{password}@{host}:{port}/{db}"


def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="penge-nordnet",
        description="Load Nordnet (DK) CSV exports or sanitized JSON bundles into Postgres, "
        "or print the read-only Nordnet browser export snippet.",
    )
    p.add_argument(
        "--transactions",
        metavar="PATH",
        help="Nordnet transaction CSV (UTF-16LE, tab-separated).",
    )
    p.add_argument(
        "--holdings",
        action="append",
        default=[],
        metavar="PATH",
        help="Holdings CSV (Depotoversigt). May be repeated.",
    )
    p.add_argument(
        "--bundle",
        metavar="PATH",
        help="Sanitized Nordnet JSON bundle (penge.nordnet-bundle.v1).",
    )
    p.add_argument(
        "--accounts-config",
        metavar="PATH",
        help="YAML config mapping kontonummer -> entity + account kind.",
    )
    p.add_argument(
        "--print-export-snippet",
        action="store_true",
        help="Print the read-only DevTools console snippet for https://www.nordnet.dk "
        "and exit without touching the database.",
    )
    p.add_argument(
        "--from",
        dest="from_date",
        default=None,
        metavar="YYYY-MM-DD",
        help="Start date for transaction export in --print-export-snippet.",
    )
    p.add_argument("-v", "--verbose", action="store_true")
    return p


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    if args.print_export_snippet:
        start = date.fromisoformat(args.from_date) if args.from_date else None
        sys.stdout.write(render_browser_export_snippet(from_date=start) + "\n")
        return 0
    if bool(args.bundle) == bool(args.transactions):
        parser.error("provide either --bundle or --transactions (unless --print-export-snippet)")
    if args.bundle and args.holdings:
        parser.error("--holdings cannot be combined with --bundle")
    if not args.accounts_config:
        parser.error("--accounts-config is required when loading files")

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    init_sentry(component="ingest.nordnet")

    cfg = load_accounts_config(args.accounts_config)
    engine = create_engine(_database_url())

    if args.bundle:
        result = load_bundle(engine, bundle_path=args.bundle, accounts_config=cfg)
    else:
        result = load_files(
            engine,
            transactions_csv=args.transactions,
            holdings_csvs=args.holdings,
            accounts_config=cfg,
        )
    log.info(
        "loaded entities=%d accounts=%d instruments=%d transactions=%d holdings=%d",
        result.entities,
        result.accounts,
        result.instruments,
        result.transactions,
        result.holding_snapshots,
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
