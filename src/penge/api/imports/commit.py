"""Commit a staged session into the raw tables via the existing loaders.

The commit path is intentionally thin: re-validate every included
row through the same parser models, reassemble the per-source record
structures, and hand them to the loaders' ``load_records`` — the
exact code path the CLI ingests use. Loader writes run in one
transaction per loader call; a failure rolls back and the session
stays staged.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from pydantic import ValidationError

from penge.api.imports import config, staging
from penge.api.imports.detect import (
    SOURCE_GROWNEY,
    SOURCE_GROWNEY_BUNDLE,
    SOURCE_MANUAL_BALANCES,
    SOURCE_NORDNET_BUNDLE,
    SOURCE_NORDNET_HOLDINGS,
    SOURCE_NORDNET_TRANSACTIONS,
    SOURCE_PFA,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from sqlalchemy.engine import Engine

    from penge.api.imports.store import RowRecord, SessionRecord


class ImportCommitError(Exception):
    """The session cannot be committed in its current state."""


@dataclass(frozen=True, slots=True)
class CommitCounts:
    """Rows written by one commit, in loader vocabulary."""

    entities: int
    accounts: int
    instruments: int
    transactions: int
    holding_snapshots: int
    pfa_summaries: int = 0
    pfa_observations: int = 0


def _report_writes(
    counts: CommitCounts,
    on_write: Callable[[int], None] | None,
) -> None:
    if on_write is not None:
        on_write(
            counts.entities
            + counts.accounts
            + counts.instruments
            + counts.transactions
            + counts.holding_snapshots
            + counts.pfa_summaries
            + counts.pfa_observations
        )


def _included(rows: Sequence[RowRecord]) -> list[RowRecord]:
    return [r for r in rows if not r.excluded]


def _require_entity_name(session: SessionRecord, entity_name: str | None) -> str:
    resolved = entity_name or str(session.params.get("entity_name") or "")
    if not resolved:
        raise ImportCommitError(
            "entity_name is required to commit this session; supply it on "
            "upload or in the commit request"
        )
    return resolved


def _commit_nordnet(
    engine: Engine,
    rows: Sequence[RowRecord],
    *,
    on_write: Callable[[int], None] | None,
) -> CommitCounts:
    from penge.ingest.nordnet.config import load_accounts_config
    from penge.ingest.nordnet.loader import UnknownAccountError, load_records
    from penge.ingest.nordnet.models import ParsedTransaction

    config_path = config.nordnet_accounts_config_path()
    if config_path is None:
        raise ImportCommitError(
            "PENGE_NORDNET_ACCOUNTS_CONFIG is not set; the Nordnet accounts "
            "YAML is required to commit Nordnet sessions"
        )
    try:
        accounts_config = load_accounts_config(config_path)
    except (OSError, ValueError) as exc:
        raise ImportCommitError(f"could not load Nordnet accounts config: {exc}") from exc

    transactions = [ParsedTransaction.model_validate(r.payload) for r in rows]
    try:
        result = load_records(
            engine,
            transactions=transactions,
            holdings=[],
            accounts_config=accounts_config,
        )
    except UnknownAccountError as exc:
        raise ImportCommitError(str(exc)) from exc
    counts = CommitCounts(
        entities=result.entities,
        accounts=result.accounts,
        instruments=result.instruments,
        transactions=result.transactions,
        holding_snapshots=result.holding_snapshots,
    )
    _report_writes(counts, on_write)
    return counts


def _commit_nordnet_holdings(
    engine: Engine,
    session: SessionRecord,
    rows: Sequence[RowRecord],
    *,
    on_write: Callable[[int], None] | None,
) -> CommitCounts:
    from penge.ingest.nordnet.config import load_accounts_config
    from penge.ingest.nordnet.loader import UnknownAccountError, load_records
    from penge.ingest.nordnet.models import ParsedHolding, ParsedHoldingsFile
    from penge.ingest.nordnet.parser import parse_holdings_file

    config_path = config.nordnet_accounts_config_path()
    if config_path is None:
        raise ImportCommitError("PENGE_NORDNET_ACCOUNTS_CONFIG is required for holdings commits")
    if not rows:
        if session.params.get("empty_snapshot_confirmed") is not True:
            raise ImportCommitError("empty Nordnet holdings snapshot was not validated at upload")
        try:
            stored = Path(session.stored_path)
            if hashlib.sha256(stored.read_bytes()).hexdigest() != session.content_sha256:
                raise ImportCommitError("empty Nordnet holdings upload changed since staging")
            confirmed = parse_holdings_file(stored)
        except (OSError, ValueError, UnicodeError) as exc:
            raise ImportCommitError(
                "empty Nordnet holdings upload could not be revalidated"
            ) from exc
        if (
            confirmed.holdings
            or confirmed.account_number != session.params.get("account_number")
            or confirmed.as_of.isoformat() != session.params.get("as_of")
        ):
            raise ImportCommitError("empty Nordnet holdings upload differs from staged metadata")
    try:
        accounts_config = load_accounts_config(config_path)
        holdings_file = ParsedHoldingsFile.model_validate(
            {
                "account_number": session.params["account_number"],
                "as_of": session.params["as_of"],
                "holdings": [
                    ParsedHolding.model_validate(row.payload)
                    for row in rows
                    if row.kind == staging.ROW_KIND_HOLDING
                ],
            }
        )
        result = load_records(
            engine,
            transactions=[],
            holdings=[holdings_file],
            accounts_config=accounts_config,
        )
    except (OSError, KeyError, UnknownAccountError) as exc:
        raise ImportCommitError("Nordnet holdings account or config is invalid") from exc
    counts = CommitCounts(
        entities=result.entities,
        accounts=result.accounts,
        instruments=result.instruments,
        transactions=result.transactions,
        holding_snapshots=result.holding_snapshots,
    )
    _report_writes(counts, on_write)
    return counts


def _commit_nordnet_bundle(
    engine: Engine,
    session: SessionRecord,
    rows: Sequence[RowRecord],
    *,
    on_write: Callable[[int], None] | None,
) -> CommitCounts:
    from datetime import date

    from penge.ingest.nordnet.bundle import parse_nordnet_bundle
    from penge.ingest.nordnet.config import load_accounts_config
    from penge.ingest.nordnet.loader import UnknownAccountError, load_records
    from penge.ingest.nordnet.models import (
        ParsedCashBalance,
        ParsedHolding,
        ParsedHoldingsFile,
        ParsedTransaction,
    )

    config_path = config.nordnet_accounts_config_path()
    if config_path is None:
        raise ImportCommitError(
            "PENGE_NORDNET_ACCOUNTS_CONFIG is required for Nordnet bundle commits"
        )
    try:
        accounts_config = load_accounts_config(config_path)
    except (OSError, ValueError) as exc:
        raise ImportCommitError(f"could not load Nordnet accounts config: {exc}") from exc

    transactions = [
        ParsedTransaction.model_validate(r.payload)
        for r in rows
        if r.kind == staging.ROW_KIND_TRANSACTION
    ]
    cash_balances = [
        ParsedCashBalance.model_validate(r.payload)
        for r in rows
        if r.kind == staging.ROW_KIND_CASH_BALANCE
    ]
    grouped: dict[tuple[str, date], list[ParsedHolding]] = {}
    for row in rows:
        if row.kind != staging.ROW_KIND_HOLDING:
            continue
        staged = staging.StagedNordnetBundleHolding.model_validate(row.payload)
        holding = ParsedHolding.model_validate(
            staged.model_dump(exclude={"account_number", "as_of"})
        )
        grouped.setdefault((staged.account_number, staged.as_of), []).append(holding)

    raw_empty = session.params.get("empty_holdings_accounts")
    if isinstance(raw_empty, list) and raw_empty:
        stored = Path(session.stored_path)
        if hashlib.sha256(stored.read_bytes()).hexdigest() != session.content_sha256:
            raise ImportCommitError("Nordnet bundle upload changed since staging")
        confirmed = parse_nordnet_bundle(stored)
        confirmed_empty = {
            (hf.account_number, hf.as_of) for hf in confirmed.holdings if not hf.holdings
        }
        for item in raw_empty:
            if not isinstance(item, dict):
                continue
            acc = str(item.get("account_number", ""))
            as_of_val = date.fromisoformat(str(item.get("as_of", "")))
            if (acc, as_of_val) not in confirmed_empty:
                raise ImportCommitError("empty Nordnet holdings entry differs from staged upload")
            grouped.setdefault((acc, as_of_val), [])

    holdings_files = [
        ParsedHoldingsFile(account_number=acc, as_of=as_of_val, holdings=tuple(items))
        for (acc, as_of_val), items in sorted(grouped.items())
    ]

    try:
        result = load_records(
            engine,
            transactions=transactions,
            holdings=holdings_files,
            cash_balances=cash_balances,
            accounts_config=accounts_config,
        )
    except UnknownAccountError as exc:
        raise ImportCommitError(str(exc)) from exc
    counts = CommitCounts(
        entities=result.entities,
        accounts=result.accounts,
        instruments=result.instruments,
        transactions=result.transactions,
        holding_snapshots=result.holding_snapshots,
    )
    _report_writes(counts, on_write)
    return counts


def _commit_growney(
    engine: Engine,
    session: SessionRecord,
    rows: Sequence[RowRecord],
    *,
    entity_name: str | None,
    account_name: str | None,
    on_write: Callable[[int], None] | None,
) -> CommitCounts:
    from penge.ingest.growney.loader import load_records
    from penge.ingest.growney.models import ParsedDepotauszug

    resolved_entity = _require_entity_name(session, entity_name)
    stored_account = session.params.get("account_name")
    resolved_account = account_name or (str(stored_account) if stored_account else None)
    depotauszug = ParsedDepotauszug.model_validate(
        {
            **session.params,
            "transactions": [r.payload for r in rows if r.kind == staging.ROW_KIND_TRANSACTION],
            "holdings": [r.payload for r in rows if r.kind == staging.ROW_KIND_HOLDING],
        }
    )
    result = load_records(
        engine,
        depotauszuege=[depotauszug],
        entity_name=resolved_entity,
        account_name=resolved_account,
    )
    counts = CommitCounts(
        entities=result.entities,
        accounts=result.accounts,
        instruments=result.instruments,
        transactions=result.transactions,
        holding_snapshots=result.holding_snapshots,
    )
    _report_writes(counts, on_write)
    return counts


def _commit_growney_bundle(
    engine: Engine,
    session: SessionRecord,
    rows: Sequence[RowRecord],
    *,
    all_rows: Sequence[RowRecord],
    entity_name: str | None,
    account_name: str | None,
    on_write: Callable[[int], None] | None,
) -> CommitCounts:
    from datetime import date
    from decimal import Decimal

    from penge.ingest.growney.loader import load_records
    from penge.ingest.growney.models import (
        ParsedDepotauszug,
        ParsedHistoricalValuation,
        ParsedHolding,
        ParsedTransaction,
    )

    resolved_entity = _require_entity_name(session, entity_name)
    stored_account = session.params.get("account_name")
    resolved_account = account_name or (str(stored_account) if stored_account else None)

    raw_goals = session.params.get("goals")
    goals_meta = (
        {
            str(g["depot_number"]): g
            for g in raw_goals
            if isinstance(g, dict) and g.get("depot_number")
        }
        if isinstance(raw_goals, list)
        else {}
    )

    excluded_holding_depots: set[str] = set()
    for r in all_rows:
        if r.kind == staging.ROW_KIND_HOLDING and r.excluded:
            depot = r.payload.get("depot_number")
            if isinstance(depot, str) and depot:
                excluded_holding_depots.add(depot)

    txns_by_depot: dict[str, list[ParsedTransaction]] = {}
    holdings_by_depot: dict[str, list[ParsedHolding]] = {}
    valuations_by_depot: dict[str, list[ParsedHistoricalValuation]] = {}
    cash_by_depot: dict[str, Decimal] = {}
    as_of_by_depot: dict[str, date] = {}

    for row in rows:
        if row.kind == staging.ROW_KIND_TRANSACTION:
            staged_t = staging.StagedGrowneyBundleTransaction.model_validate(row.payload)
            txns_by_depot.setdefault(staged_t.depot_number, []).append(
                ParsedTransaction.model_validate(staged_t.model_dump(exclude={"depot_number"}))
            )
        elif row.kind == staging.ROW_KIND_HOLDING:
            staged_h = staging.StagedGrowneyBundleHolding.model_validate(row.payload)
            as_of_by_depot[staged_h.depot_number] = staged_h.as_of
            holdings_by_depot.setdefault(staged_h.depot_number, []).append(
                ParsedHolding.model_validate(staged_h.model_dump(exclude={"depot_number", "as_of"}))
            )
        elif row.kind == staging.ROW_KIND_GROWNEY_HISTORICAL_VALUATION:
            staged_v = staging.StagedGrowneyBundleValuation.model_validate(row.payload)
            valuations_by_depot.setdefault(staged_v.depot_number, []).append(
                ParsedHistoricalValuation.model_validate(
                    staged_v.model_dump(exclude={"depot_number"})
                )
            )
        elif row.kind == staging.ROW_KIND_CASH_BALANCE:
            staged_c = staging.StagedGrowneyBundleCashBalance.model_validate(row.payload)
            as_of_by_depot.setdefault(staged_c.depot_number, staged_c.as_of)
            cash_by_depot[staged_c.depot_number] = staged_c.cash_balance_eur

    depot_numbers = sorted(
        set(txns_by_depot) | set(holdings_by_depot) | set(valuations_by_depot) | set(cash_by_depot)
    )
    bundle_as_of_raw = session.params.get("as_of")
    fallback_as_of = date.fromisoformat(str(bundle_as_of_raw)) if bundle_as_of_raw else date.today()

    depotauszuege: list[ParsedDepotauszug] = []
    for depot_number in depot_numbers:
        meta = goals_meta.get(depot_number, {})
        meta_as_of = meta.get("as_of")
        goal_as_of = as_of_by_depot.get(depot_number) or (
            date.fromisoformat(str(meta_as_of)) if meta_as_of else fallback_as_of
        )
        strategy_raw = meta.get("strategy")
        strategy = str(strategy_raw) if isinstance(strategy_raw, str) and strategy_raw else None
        cash_balance = cash_by_depot.get(depot_number, Decimal("0"))
        txns = tuple(txns_by_depot.get(depot_number, ()))
        reconcile = depot_number not in excluded_holding_depots
        depotauszuege.append(
            ParsedDepotauszug(
                depot_number=depot_number,
                iban=None,
                strategy=strategy,
                as_of=goal_as_of,
                period_from=min((t.bookkeeping_date for t in txns), default=None),
                period_to=max((t.bookkeeping_date for t in txns), default=None),
                holdings=tuple(holdings_by_depot.get(depot_number, ())),
                transactions=txns,
                historical_valuations=tuple(
                    sorted(
                        valuations_by_depot.get(depot_number, ()),
                        key=lambda hv: hv.as_of,
                    )
                ),
                cash_balance_eur=cash_balance,
                reconcile_holdings=reconcile,
            )
        )

    result = load_records(
        engine,
        depotauszuege=depotauszuege,
        entity_name=resolved_entity,
        account_name=resolved_account if len(depotauszuege) == 1 else None,
    )
    counts = CommitCounts(
        entities=result.entities,
        accounts=result.accounts,
        instruments=result.instruments,
        transactions=result.transactions,
        holding_snapshots=result.holding_snapshots,
    )
    _report_writes(counts, on_write)
    return counts


def _commit_pfa(
    engine: Engine,
    session: SessionRecord,
    rows: Sequence[RowRecord],
    *,
    entity_name: str | None,
    reconcile_products: bool,
    on_write: Callable[[int], None] | None,
) -> CommitCounts:
    from penge.ingest.pfa.loader import load_records
    from penge.ingest.pfa.models import ParsedPensionsoversigt

    resolved_entity = _require_entity_name(session, entity_name)
    summaries = [r.payload for r in rows if r.kind == staging.ROW_KIND_POLICY_SUMMARY]
    if len(summaries) > 1:
        raise ImportCommitError("Expected a single PFA policy summary")
    statement = ParsedPensionsoversigt.model_validate(
        {
            **session.params,
            "schemes": [r.payload for r in rows if r.kind == staging.ROW_KIND_SCHEME],
            "products": [r.payload for r in rows if r.kind == staging.ROW_KIND_PRODUCT],
            "policy_summary": summaries[0] if summaries else None,
            "historical_balances": [
                r.payload for r in rows if r.kind == staging.ROW_KIND_PFA_HISTORICAL_BALANCE
            ],
            "policy_contributions": [
                r.payload for r in rows if r.kind == staging.ROW_KIND_PFA_CONTRIBUTION
            ],
            "payout_projections": [
                r.payload for r in rows if r.kind == staging.ROW_KIND_PFA_PAYOUT_PROJECTION
            ],
        }
    )
    result = load_records(
        engine,
        statements=[statement],
        entity_name=resolved_entity,
        reconcile_products=reconcile_products,
    )
    counts = CommitCounts(
        entities=result.entities,
        accounts=result.accounts,
        instruments=result.instruments,
        transactions=result.transactions,
        holding_snapshots=result.holding_snapshots,
        pfa_summaries=result.policy_summaries,
        pfa_observations=result.observations_total(),
    )
    _report_writes(counts, on_write)
    return counts


def _commit_manual(
    engine: Engine,
    rows: Sequence[RowRecord],
    *,
    on_write: Callable[[int], None] | None,
) -> CommitCounts:
    from penge.manual.entries import BalanceEntry
    from penge.manual.service import record_cash_balance

    entries: list[BalanceEntry] = []
    for row in rows:
        balance = staging.ManualBalance.model_validate(row.payload)
        entries.append(
            BalanceEntry(
                entity=balance.entity,
                account_name=balance.account_name,
                currency=balance.currency,
                as_of=balance.as_of,
                balance=balance.balance,
                note=balance.note,
            )
        )
    # record_cash_balance runs one transaction per entry. The upsert is
    # idempotent on (account, instrument, as_of), so re-committing after
    # a mid-list failure converges instead of double-counting.
    for entry in entries:
        record_cash_balance(engine, entry)
        if on_write is not None:
            on_write(1)
    return CommitCounts(
        entities=0,
        accounts=0,
        instruments=0,
        transactions=0,
        holding_snapshots=len(entries),
    )


def commit_session(
    engine: Engine,
    session: SessionRecord,
    rows: Sequence[RowRecord],
    *,
    entity_name: str | None = None,
    account_name: str | None = None,
    on_write: Callable[[int], None] | None = None,
) -> CommitCounts:
    """Write all included rows of one staged session to the raw tables."""
    included = _included(rows)
    error_rows = [r for r in included if r.status == "error"]
    if error_rows:
        indices = ", ".join(str(r.row_index) for r in error_rows[:10])
        raise ImportCommitError(
            f"session has {len(error_rows)} error row(s) (row_index: {indices}); "
            "fix them via PATCH or exclude them before committing"
        )
    if not included and not (
        (
            session.source == SOURCE_NORDNET_HOLDINGS
            and not rows
            and session.params.get("empty_snapshot_confirmed") is True
        )
        or (
            session.source == SOURCE_NORDNET_BUNDLE
            and not rows
            and bool(session.params.get("empty_holdings_accounts"))
        )
    ):
        raise ImportCommitError("session has no included rows to commit")

    try:
        dispatch: dict[str, Callable[[], CommitCounts]] = {
            SOURCE_NORDNET_TRANSACTIONS: lambda: _commit_nordnet(
                engine, included, on_write=on_write
            ),
            SOURCE_NORDNET_HOLDINGS: lambda: _commit_nordnet_holdings(
                engine, session, included, on_write=on_write
            ),
            SOURCE_NORDNET_BUNDLE: lambda: _commit_nordnet_bundle(
                engine, session, included, on_write=on_write
            ),
            SOURCE_GROWNEY: lambda: _commit_growney(
                engine,
                session,
                included,
                entity_name=entity_name,
                account_name=account_name,
                on_write=on_write,
            ),
            SOURCE_GROWNEY_BUNDLE: lambda: _commit_growney_bundle(
                engine,
                session,
                included,
                all_rows=rows,
                entity_name=entity_name,
                account_name=account_name,
                on_write=on_write,
            ),
            SOURCE_PFA: lambda: _commit_pfa(
                engine,
                session,
                included,
                entity_name=entity_name,
                reconcile_products=not any(
                    row.kind == staging.ROW_KIND_PRODUCT and row.excluded for row in rows
                ),
                on_write=on_write,
            ),
            SOURCE_MANUAL_BALANCES: lambda: _commit_manual(engine, included, on_write=on_write),
        }
        committer = dispatch.get(session.source)
        if committer is not None:
            return committer()
    except ValidationError as exc:
        raise ImportCommitError(f"staged rows failed re-validation: {exc}") from exc
    except ValueError as exc:
        raise ImportCommitError(str(exc)) from exc
    raise ImportCommitError(f"unknown import source {session.source!r}")
