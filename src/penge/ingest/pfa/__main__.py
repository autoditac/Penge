"""CLI entry point for the PFA pension loader and Mit PFA export snippet.

Usage::

    penge-pfa --entity-name "Example Owner" path/to/pensionsoversigt.pdf
    penge-pfa --entity-name "Example Owner" path/to/mit-pfa-bundle-2026-12-30.json
    penge-pfa --print-export-snippet --year 2026

Multiple PDFs and/or Mit PFA JSON bundles can be passed; they are loaded
in the order given inside a single DB transaction. The CLI reads
``DATABASE_URL`` (or the assembled ``POSTGRES_*`` set) the same way as
the other ``penge-*`` ingest commands.
"""

from __future__ import annotations

import argparse
import logging
import os
import sys

from sqlalchemy import create_engine

from penge.ingest.pfa.exporter import render_browser_export_snippet
from penge.ingest.pfa.loader import load_files
from penge.ops.sentry import init_sentry

log = logging.getLogger("penge.ingest.pfa")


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
        prog="penge-pfa",
        description="Load PFA PDFs or Mit PFA JSON bundles into Postgres, "
        "or print the read-only Mit PFA browser export snippet.",
    )
    p.add_argument(
        "pdf",
        nargs="*",
        metavar="FILE",
        help="Pensionsoversigt/portal PDF or Mit PFA JSON bundle (one or more).",
    )
    p.add_argument(
        "--entity-name",
        metavar="NAME",
        help="Local entity (person) name to attach the PFA accounts to.",
    )
    p.add_argument(
        "--no-ocr",
        action="store_true",
        help="Disable the OCR fallback (raise instead of falling back when a "
        "PDF has no embedded text).",
    )
    p.add_argument(
        "--print-export-snippet",
        action="store_true",
        help="Print the read-only DevTools console snippet for https://mit.pfa.dk "
        "and exit without touching the database.",
    )
    p.add_argument(
        "--year",
        type=int,
        default=None,
        help="Target calendar year for --print-export-snippet (defaults to current year).",
    )
    p.add_argument("-v", "--verbose", action="store_true")
    return p


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    if args.print_export_snippet:
        sys.stdout.write(render_browser_export_snippet(year=args.year) + "\n")
        return 0
    if not args.pdf:
        parser.error("at least one FILE is required unless --print-export-snippet is given")
    if not args.entity_name:
        parser.error("--entity-name is required when loading files")

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    init_sentry(component="ingest.pfa")

    engine = create_engine(_database_url())
    result = load_files(
        engine,
        pdf_paths=args.pdf,
        entity_name=args.entity_name,
        allow_ocr=not args.no_ocr,
    )
    log.info(
        "loaded entities=%d accounts=%d instruments=%d transactions=%d "
        "holdings=%d summaries=%d observations=%d",
        result.entities,
        result.accounts,
        result.instruments,
        result.transactions,
        result.holding_snapshots,
        result.policy_summaries,
        result.observations_total(),
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
