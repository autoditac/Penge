"""Backfill or recompute default household categories (ADR-0060).

Bank syncs already apply defaults to new and changed movements. This command
covers movements imported before defaults existed and recomputes defaults
after a mapping-version or public-reference change. Manual and rule decisions
are never touched. Output is an aggregate JSON summary without row data.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import uuid
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime

from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from penge.api.connections.config import ConnectionsConfig
from penge.api.imports.engine import get_import_engine
from penge.household import defaults, service, transfers
from penge.household import models as m
from penge.ops.net_worth_refresh import (
    LockUnavailableError,
    RefreshStateError,
    refresh_write_intent,
)

logger = logging.getLogger("penge.household.defaults")


@dataclass(frozen=True, slots=True)
class DefaultsSummary:
    """Aggregate outcome; counts only, never transaction contents."""

    status: str
    dry_run: bool
    mapping_version: int = defaults.MAPPING_VERSION
    considered: int = 0
    written: int = 0
    defaults_by_source: dict[str, int] = field(default_factory=dict)
    without_default: int = 0
    error_code: str | None = None

    def to_json(self) -> str:
        return json.dumps(asdict(self), separators=(",", ":"), sort_keys=True)


def backfill(session: Session) -> DefaultsSummary:
    """Apply active rules first, then evaluate transfer pairs and defaults atomically."""
    service.lock_household(session)
    reference = defaults.load_reference_index(session)
    targets = service.default_targets(session)
    written = 0
    default_candidates: list[uuid.UUID] = []
    for key in targets:
        handled, wrote = service.try_apply_rule(
            session, key, service.movement_rule(session, key), reconcile_transfer_partners=False
        )
        written += int(wrote)
        if not handled:
            default_candidates.append(key)

    transfer_matches = transfers.detect_own_account_transfers(session)
    for key in default_candidates:
        record = session.get(m.Classification, key)
        if record and service.has_reconciliation(session, key):
            continue
        written += int(
            service.apply_default(
                session,
                key,
                reference,
                replacing_rule_id=record.rule_id if record else None,
                transfer_matches=transfer_matches,
                reconcile_transfer_partners=False,
            )
        )
    by_source = {
        str(source): int(count)
        for source, count in session.execute(
            select(m.Classification.default_source, func.count())
            .where(m.Classification.provenance == "default")
            .group_by(m.Classification.default_source)
        )
    }
    covered = sum(by_source.values())
    return DefaultsSummary(
        status="ok",
        dry_run=False,
        considered=len(targets),
        written=written,
        defaults_by_source=dict(sorted(by_source.items())),
        without_default=len(service.default_targets(session)) - covered,
    )


def run(engine: Engine, *, dry_run: bool, config: ConnectionsConfig) -> DefaultsSummary:
    """Commit atomically with refresh intent, or evaluate and roll back."""
    if dry_run:
        with Session(engine) as session:
            try:
                summary = backfill(session)
            finally:
                session.rollback()
        return DefaultsSummary(**{**asdict(summary), "dry_run": True})
    with (
        refresh_write_intent(
            lock_file=config.refresh_state_dir / "refresh.lock",
            pending_refresh_file=config.refresh_state_dir / "pending",
        ) as observe,
        Session(engine) as session,
        session.begin(),
    ):
        summary = backfill(session)
        observe(summary.written)
    return summary


class _JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "timestamp": datetime.now(UTC).isoformat(),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": record.getMessage(),
        }
        return json.dumps(payload, separators=(",", ":"), sort_keys=True)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Apply or recompute default household categories for bank movements."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Evaluate the cascade and report counts without committing.",
    )
    parser.add_argument("--verbose", action="store_true", help="Enable debug logging.")
    return parser


def main(argv: list[str] | None = None) -> int:
    """Run one backfill and print its aggregate JSON outcome."""
    args = _parser().parse_args(argv)
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(_JsonFormatter())
    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(logging.DEBUG if args.verbose else logging.INFO)

    if os.environ.get("PENGE_HOUSEHOLD_ENABLED", "").lower() != "true":
        summary = DefaultsSummary("failed", args.dry_run, error_code="household_disabled")
    else:
        try:
            summary = run(
                get_import_engine(), dry_run=args.dry_run, config=ConnectionsConfig.from_env()
            )
        except LockUnavailableError:
            summary = DefaultsSummary("failed", args.dry_run, error_code="refresh_lock_held")
        except RefreshStateError:
            summary = DefaultsSummary("failed", args.dry_run, error_code="refresh_state_failed")
        except Exception as exc:
            logger.error("household_defaults_failed code=%s", type(exc).__name__)
            summary = DefaultsSummary("failed", args.dry_run, error_code="worker_failed")
    print(summary.to_json())
    return 0 if summary.status == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(main())
