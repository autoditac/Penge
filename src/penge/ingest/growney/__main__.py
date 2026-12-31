"""CLI entry point for the Growney / Sutor Bank loader.

Usage::

    penge-growney --entity-name "Example Owner" path/to/depotauszug.pdf
    penge-growney --bundle --entity-name "Example Owner" path/to/growney-bundle.json
    penge-growney --print-browser-exporter

You can pass multiple PDFs or JSON bundles in one invocation; they are
loaded in the order given inside a single DB transaction. The CLI reads
``DATABASE_URL`` (or the assembled ``POSTGRES_*`` set) the same way as
``penge-nordnet``.
"""

from __future__ import annotations

import argparse
import logging
import os
import sys

from penge.ingest.growney.exporter import render_browser_export_snippet
from penge.ingest.growney.loader import load_files
from penge.ops.sentry import init_sentry

log = logging.getLogger("penge.ingest.growney")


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
        prog="penge-growney",
        description="Load Sutor Bank Depotauszug PDFs or Growney JSON bundles into Postgres.",
    )
    p.add_argument(
        "files",
        nargs="*",
        metavar="FILE",
        help="Sutor Bank Depotauszug PDF or Growney JSON bundle (one or more).",
    )
    p.add_argument(
        "--bundle",
        action="store_true",
        help="Force JSON bundle parsing (penge.growney-bundle.v1); also auto-detected for .json.",
    )
    p.add_argument(
        "--print-browser-exporter",
        action="store_true",
        help="Print the read-only browser console export snippet for mein.growney.de and exit.",
    )
    p.add_argument(
        "--entity-name",
        default=None,
        metavar="NAME",
        help="Local entity (person) name to attach the depot to.",
    )
    p.add_argument(
        "--account-name",
        default=None,
        metavar="NAME",
        help="Override account.name (default: 'Growney <strategy>').",
    )
    p.add_argument("-v", "--verbose", action="store_true")
    return p


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    if args.print_browser_exporter:
        sys.stdout.write(render_browser_export_snippet())
        return 0
    if not args.files:
        parser.error("at least one FILE is required unless --print-browser-exporter is set")
    if not args.entity_name:
        parser.error("--entity-name is required when loading files")

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    init_sentry(component="ingest.growney")

    from sqlalchemy import create_engine

    engine = create_engine(_database_url())
    if args.bundle:
        from penge.ingest.growney.bundle import parse_growney_bundle
        from penge.ingest.growney.loader import load_records

        parsed_records = [
            da for path in args.files for da in parse_growney_bundle(path).to_depotauszuege()
        ]
        result = load_records(
            engine,
            depotauszuege=parsed_records,
            entity_name=args.entity_name,
            account_name=args.account_name,
        )
        log.info(
            "loaded bundles=%d entities=%d accounts=%d instruments=%d transactions=%d holdings=%d",
            len(args.files),
            result.entities,
            result.accounts,
            result.instruments,
            result.transactions,
            result.holding_snapshots,
        )
        return 0

    result = load_files(
        engine,
        pdf_paths=args.files,
        entity_name=args.entity_name,
        account_name=args.account_name,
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
