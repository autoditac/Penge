"""Parse uploaded files into staged rows with validation and dup flags.

One function per source turns a stored upload into session params
(file-level metadata) plus :class:`~penge.api.imports.store.StagedRow`
records. ``revalidate_payload`` re-runs the same checks for a single
corrected row (the PATCH path).

Payloads are the parser models' ``model_dump(mode="json")`` output:
``Decimal`` round-trips as a string, so amounts never pass through
binary floats on their way into the ``import_row.payload`` JSONB.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import TYPE_CHECKING, Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from penge.api.imports import store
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
    from pathlib import Path

    from sqlalchemy.engine import Engine

ROW_KIND_TRANSACTION = "transaction"
ROW_KIND_HOLDING = "holding"
ROW_KIND_CASH_BALANCE = "cash_balance"
ROW_KIND_SCHEME = "scheme"
ROW_KIND_PRODUCT = "product"
ROW_KIND_POLICY_SUMMARY = "policy_summary"
ROW_KIND_PFA_HISTORICAL_BALANCE = "pfa_historical_balance"
ROW_KIND_PFA_CONTRIBUTION = "pfa_contribution"
ROW_KIND_PFA_PAYOUT_PROJECTION = "pfa_payout_projection"
ROW_KIND_GROWNEY_HISTORICAL_VALUATION = "growney_historical_valuation"
ROW_KIND_BALANCE = "balance"


class ImportStagingError(Exception):
    """The uploaded file could not be parsed into staged rows."""


class ManualBalance(BaseModel):
    """One manual cash-balance entry from a ``manual_balances`` JSON file.

    Mirrors the validation of :class:`penge.manual.entries.BalanceEntry`
    so a staged row that validates here also constructs the real entry
    at commit time.
    """

    model_config = ConfigDict(frozen=True, extra="forbid", strict=False)

    entity: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    account_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    currency: Annotated[
        str,
        StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^[A-Za-z]{3}$"),
    ]
    as_of: date
    balance: Decimal = Field(..., ge=0, allow_inf_nan=False)
    note: str | None = None


class ManualBalancesFile(BaseModel):
    """Top-level shape of a ``manual_balances`` upload."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    balances: tuple[dict[str, object], ...]


class StagedNordnetBundleHolding(BaseModel):
    """Self-describing holding row staged from a multi-account Nordnet JSON bundle."""

    model_config = ConfigDict(frozen=True, extra="ignore", strict=False)

    account_number: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    as_of: date
    name: str
    currency: str
    quantity: Decimal
    avg_cost: Decimal | None = None
    last_price: Decimal | None = None
    market_value_dkk: Decimal | None = None
    return_pct: Decimal | None = None
    return_dkk: Decimal | None = None
    isin: str | None = None


@dataclass(frozen=True, slots=True)
class StagingResult:
    """Everything staged from one uploaded file."""

    params: dict[str, object]
    rows: list[store.StagedRow]


def _duplicate_issue(external_id: str) -> dict[str, str]:
    return {
        "code": "duplicate",
        "detail": (
            f"a transaction with external id {external_id!r} already exists "
            "for this account; committing will idempotently update it"
        ),
    }


def _validation_issues(error: ValidationError) -> list[dict[str, str]]:
    return [
        {
            "code": "invalid",
            "detail": "{}: {}".format(".".join(str(loc) for loc in e["loc"]) or "<root>", e["msg"]),
        }
        for e in error.errors()
    ]


# --------------------------------------------------------------------------- #
# Nordnet transactions CSV
# --------------------------------------------------------------------------- #


def _stage_nordnet(engine: Engine, path: Path) -> StagingResult:
    from penge.ingest.nordnet.loader import PROVIDER as NORDNET_PROVIDER
    from penge.ingest.nordnet.parser import parse_transactions

    try:
        parsed = list(parse_transactions(path))
    except (ValueError, UnicodeError) as exc:
        raise ImportStagingError(f"could not parse Nordnet transactions CSV: {exc}") from exc

    dup_ids_by_account: dict[str, set[str]] = {}
    for account_number in {t.account_number for t in parsed}:
        candidates = [t.nordnet_id for t in parsed if t.account_number == account_number]
        dup_ids_by_account[account_number] = store.existing_transaction_external_ids(
            engine,
            provider=NORDNET_PROVIDER,
            account_external_id=account_number,
            candidate_ids=candidates,
        )

    rows: list[store.StagedRow] = []
    for index, txn in enumerate(parsed):
        issues: list[dict[str, str]] = []
        status = store.ROW_STATUS_OK
        if txn.nordnet_id in dup_ids_by_account[txn.account_number]:
            issues.append(_duplicate_issue(txn.nordnet_id))
            status = store.ROW_STATUS_WARNING
        rows.append(
            store.StagedRow(
                row_index=index,
                kind=ROW_KIND_TRANSACTION,
                payload=txn.model_dump(mode="json"),
                status=status,
                issues=issues,
            )
        )
    return StagingResult(params={}, rows=rows)


def _stage_nordnet_holdings(engine: Engine, path: Path) -> StagingResult:
    from penge.api.imports import config
    from penge.ingest.nordnet.config import load_accounts_config
    from penge.ingest.nordnet.parser import parse_holdings_file

    config_path = config.nordnet_accounts_config_path()
    if config_path is None:
        raise ImportStagingError("PENGE_NORDNET_ACCOUNTS_CONFIG is required for holdings uploads")
    try:
        accounts = load_accounts_config(config_path)
        parsed = parse_holdings_file(path)
    except (OSError, ValueError, UnicodeError) as exc:
        raise ImportStagingError(
            "could not parse Nordnet holdings export or accounts config"
        ) from exc
    if accounts.by_number(parsed.account_number) is None:
        raise ImportStagingError("Nordnet holdings account is not present in accounts config")
    _ = engine
    return StagingResult(
        params={
            "account_number": parsed.account_number,
            "as_of": parsed.as_of.isoformat(),
            "empty_snapshot_confirmed": not parsed.holdings,
        },
        rows=[
            store.StagedRow(
                row_index=index,
                kind=ROW_KIND_HOLDING,
                payload=holding.model_dump(mode="json"),
                status=store.ROW_STATUS_OK,
                issues=[],
            )
            for index, holding in enumerate(parsed.holdings)
        ],
    )


def _stage_nordnet_bundle(engine: Engine, path: Path) -> StagingResult:
    from penge.api.imports import config
    from penge.ingest.nordnet.bundle import parse_nordnet_bundle
    from penge.ingest.nordnet.config import load_accounts_config
    from penge.ingest.nordnet.loader import PROVIDER as NORDNET_PROVIDER

    config_path = config.nordnet_accounts_config_path()
    if config_path is None:
        raise ImportStagingError(
            "PENGE_NORDNET_ACCOUNTS_CONFIG is required for Nordnet bundle uploads"
        )
    try:
        accounts = load_accounts_config(config_path)
        bundle = parse_nordnet_bundle(path)
    except (OSError, ValueError, UnicodeError) as exc:
        raise ImportStagingError(
            f"could not parse Nordnet JSON bundle or accounts config: {exc}"
        ) from exc

    referenced = (
        {t.account_number for t in bundle.transactions}
        | {h.account_number for h in bundle.holdings}
        | {c.account_number for c in bundle.cash_balances}
    )
    missing = sorted(acc for acc in referenced if accounts.by_number(acc) is None)
    if missing:
        raise ImportStagingError(f"Nordnet accounts not present in accounts config: {missing!r}")

    dup_ids_by_account: dict[str, set[str]] = {}
    for account_number in {t.account_number for t in bundle.transactions}:
        candidates = [
            t.nordnet_id for t in bundle.transactions if t.account_number == account_number
        ]
        dup_ids_by_account[account_number] = store.existing_transaction_external_ids(
            engine,
            provider=NORDNET_PROVIDER,
            account_external_id=account_number,
            candidate_ids=candidates,
        )

    rows: list[store.StagedRow] = []
    for txn in bundle.transactions:
        issues: list[dict[str, str]] = []
        status = store.ROW_STATUS_OK
        if txn.nordnet_id in dup_ids_by_account[txn.account_number]:
            issues.append(_duplicate_issue(txn.nordnet_id))
            status = store.ROW_STATUS_WARNING
        rows.append(
            store.StagedRow(
                row_index=len(rows),
                kind=ROW_KIND_TRANSACTION,
                payload=txn.model_dump(mode="json"),
                status=status,
                issues=issues,
            )
        )
    empty_holdings_accounts: list[dict[str, str]] = []
    for hf in bundle.holdings:
        if not hf.holdings:
            empty_holdings_accounts.append(
                {"account_number": hf.account_number, "as_of": hf.as_of.isoformat()}
            )
            continue
        for holding in hf.holdings:
            staged_holding = StagedNordnetBundleHolding(
                account_number=hf.account_number,
                as_of=hf.as_of,
                **holding.model_dump(),
            )
            rows.append(
                store.StagedRow(
                    row_index=len(rows),
                    kind=ROW_KIND_HOLDING,
                    payload=staged_holding.model_dump(mode="json"),
                    status=store.ROW_STATUS_OK,
                    issues=[],
                )
            )
    for cash in bundle.cash_balances:
        rows.append(
            store.StagedRow(
                row_index=len(rows),
                kind=ROW_KIND_CASH_BALANCE,
                payload=cash.model_dump(mode="json"),
                status=store.ROW_STATUS_OK,
                issues=[],
            )
        )
    return StagingResult(
        params={
            "as_of": bundle.as_of.isoformat(),
            "empty_holdings_accounts": empty_holdings_accounts,
        },
        rows=rows,
    )


# --------------------------------------------------------------------------- #
# Growney / Sutor Depotauszug PDF
# --------------------------------------------------------------------------- #


def _growney_external_id(depot_number: str, payload: dict[str, object]) -> str:
    """Return explicit booking id or synthesize the loader's external id."""
    from penge.ingest.growney.models import ParsedTransaction
    from penge.ingest.growney.parser import synthesize_external_id

    txn = ParsedTransaction.model_validate(payload)
    if txn.external_id:
        return txn.external_id
    return synthesize_external_id(
        depot_number=depot_number,
        bookkeeping_date=txn.bookkeeping_date,
        value_date=txn.value_date,
        sutor_type=txn.sutor_type,
        isin=txn.isin,
        quantity=txn.quantity,
        net_amount_eur=txn.net_amount_eur,
        description=txn.description,
    )


class StagedGrowneyBundleTransaction(BaseModel):
    """Transaction row staged from a multi-goal Growney JSON bundle."""

    model_config = ConfigDict(frozen=True, extra="ignore", strict=False)

    depot_number: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    bookkeeping_date: date
    value_date: date
    kind: str
    sutor_type: str
    venue: str | None = None
    description: str | None = None
    isin: str | None = None
    quantity: Decimal | None = None
    unit_price: Decimal | None = None
    unit_price_currency: str | None = None
    fx_rate: Decimal | None = None
    gross_amount_eur: Decimal | None = None
    net_amount_eur: Decimal
    fees_eur: Decimal | None = None
    capital_tax_eur: Decimal | None = None
    church_tax_eur: Decimal | None = None
    external_id: str | None = None


class StagedGrowneyBundleHolding(BaseModel):
    """Holding row staged from a multi-goal Growney JSON bundle."""

    model_config = ConfigDict(frozen=True, extra="ignore", strict=False)

    depot_number: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    as_of: date
    name: str
    isin: str
    lagerstelle: str | None = None
    verwahrart: str | None = None
    allocation_pct: Decimal | None = None
    quantity: Decimal
    unit: str
    price: Decimal | None = None
    price_currency: str
    market_value_eur: Decimal


class StagedGrowneyBundleValuation(BaseModel):
    """Daily historical portfolio valuation row staged from a Growney JSON bundle."""

    model_config = ConfigDict(frozen=True, extra="ignore", strict=False)

    depot_number: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    as_of: date
    market_value_eur: Decimal = Field(..., ge=0, allow_inf_nan=False)
    invested_eur: Decimal | None = Field(default=None, allow_inf_nan=False)


class StagedGrowneyBundleCashBalance(BaseModel):
    """Cash balance row staged from a Growney JSON bundle."""

    model_config = ConfigDict(frozen=True, extra="ignore", strict=False)

    depot_number: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    as_of: date
    currency: Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True)] = "EUR"
    cash_balance_eur: Decimal = Field(..., allow_inf_nan=False)


def _stage_growney_bundle(engine: Engine, path: Path) -> StagingResult:
    from penge.ingest.growney.bundle import parse_growney_bundle
    from penge.ingest.growney.loader import PROVIDER as GROWNEY_PROVIDER
    from penge.ingest.growney.parser import synthesize_external_id

    try:
        bundle = parse_growney_bundle(path)
    except (OSError, ValueError, UnicodeError) as exc:
        raise ImportStagingError(f"could not parse Growney JSON bundle: {exc}") from exc

    rows: list[store.StagedRow] = []
    goals_meta: list[dict[str, object]] = []
    for goal in bundle.goals:
        goals_meta.append(
            {
                "goal_id": goal.goal_id,
                "depot_number": goal.depot_number,
                "strategy": goal.strategy,
                "as_of": goal.as_of.isoformat(),
                "cash_balance_eur": str(goal.cash_balance_eur),
            }
        )
        external_ids = [
            t.external_id
            or synthesize_external_id(
                depot_number=goal.depot_number,
                bookkeeping_date=t.bookkeeping_date,
                value_date=t.value_date,
                sutor_type=t.sutor_type,
                isin=t.isin,
                quantity=t.quantity,
                net_amount_eur=t.net_amount_eur,
                description=t.description,
            )
            for t in goal.transactions
        ]
        existing = store.existing_transaction_external_ids(
            engine,
            provider=GROWNEY_PROVIDER,
            account_external_id=goal.depot_number,
            candidate_ids=external_ids,
        )
        for txn, ext_id in zip(goal.transactions, external_ids, strict=True):
            issues: list[dict[str, str]] = []
            status = store.ROW_STATUS_OK
            if ext_id in existing:
                issues.append(_duplicate_issue(ext_id))
                status = store.ROW_STATUS_WARNING
            staged_txn = StagedGrowneyBundleTransaction(
                depot_number=goal.depot_number,
                **txn.model_dump(),
            )
            rows.append(
                store.StagedRow(
                    row_index=len(rows),
                    kind=ROW_KIND_TRANSACTION,
                    payload=staged_txn.model_dump(mode="json"),
                    status=status,
                    issues=issues,
                )
            )
        for holding in goal.holdings:
            staged_h = StagedGrowneyBundleHolding(
                depot_number=goal.depot_number,
                as_of=goal.as_of,
                **holding.model_dump(),
            )
            rows.append(
                store.StagedRow(
                    row_index=len(rows),
                    kind=ROW_KIND_HOLDING,
                    payload=staged_h.model_dump(mode="json"),
                    status=store.ROW_STATUS_OK,
                    issues=[],
                )
            )
        for hv in goal.historical_valuations:
            staged_v = StagedGrowneyBundleValuation(
                depot_number=goal.depot_number,
                **hv.model_dump(),
            )
            rows.append(
                store.StagedRow(
                    row_index=len(rows),
                    kind=ROW_KIND_GROWNEY_HISTORICAL_VALUATION,
                    payload=staged_v.model_dump(mode="json"),
                    status=store.ROW_STATUS_OK,
                    issues=[],
                )
            )
        if goal.cash_balance_eur != 0:
            staged_cash = StagedGrowneyBundleCashBalance(
                depot_number=goal.depot_number,
                as_of=goal.as_of,
                currency="EUR",
                cash_balance_eur=goal.cash_balance_eur,
            )
            rows.append(
                store.StagedRow(
                    row_index=len(rows),
                    kind=ROW_KIND_CASH_BALANCE,
                    payload=staged_cash.model_dump(mode="json"),
                    status=store.ROW_STATUS_OK,
                    issues=[],
                )
            )
    return StagingResult(
        params={"as_of": bundle.as_of.isoformat(), "goals": goals_meta},
        rows=rows,
    )


def _stage_growney(engine: Engine, path: Path) -> StagingResult:
    from penge.ingest.growney.loader import PROVIDER as GROWNEY_PROVIDER
    from penge.ingest.growney.parser import parse_depotauszug, synthesize_external_id

    try:
        parsed = parse_depotauszug(path)
    except (ValueError, KeyError) as exc:
        raise ImportStagingError(f"could not parse Sutor Depotauszug PDF: {exc}") from exc

    external_ids = [
        synthesize_external_id(
            depot_number=parsed.depot_number,
            bookkeeping_date=t.bookkeeping_date,
            value_date=t.value_date,
            sutor_type=t.sutor_type,
            isin=t.isin,
            quantity=t.quantity,
            net_amount_eur=t.net_amount_eur,
            description=t.description,
        )
        for t in parsed.transactions
    ]
    existing = store.existing_transaction_external_ids(
        engine,
        provider=GROWNEY_PROVIDER,
        account_external_id=parsed.depot_number,
        candidate_ids=external_ids,
    )

    params = parsed.model_dump(mode="json")
    params.pop("transactions", None)
    params.pop("holdings", None)

    rows: list[store.StagedRow] = []
    for txn, external_id in zip(parsed.transactions, external_ids, strict=True):
        issues: list[dict[str, str]] = []
        status = store.ROW_STATUS_OK
        if external_id in existing:
            issues.append(_duplicate_issue(external_id))
            status = store.ROW_STATUS_WARNING
        rows.append(
            store.StagedRow(
                row_index=len(rows),
                kind=ROW_KIND_TRANSACTION,
                payload=txn.model_dump(mode="json"),
                status=status,
                issues=issues,
            )
        )
    for holding in parsed.holdings:
        rows.append(
            store.StagedRow(
                row_index=len(rows),
                kind=ROW_KIND_HOLDING,
                payload=holding.model_dump(mode="json"),
                status=store.ROW_STATUS_OK,
                issues=[],
            )
        )
    return StagingResult(params=params, rows=rows)


# --------------------------------------------------------------------------- #
# PFA annual and portal PDFs
# --------------------------------------------------------------------------- #


def _stage_pfa(engine: Engine, path: Path) -> StagingResult:
    from penge.ingest.pfa.bundle import is_mit_pfa_bundle_bytes, parse_mit_pfa_bundle
    from penge.ingest.pfa.parser import parse_pensionsoversigt

    _ = engine  # PFA rows are snapshot/observation upserts; no duplicate probe needed.
    with path.open("rb") as fh:
        head = fh.read(8192)
    is_json_bundle = path.suffix.lower() == ".json" or is_mit_pfa_bundle_bytes(head)
    try:
        parsed = parse_mit_pfa_bundle(path) if is_json_bundle else parse_pensionsoversigt(path)
    except (ValueError, KeyError) as exc:
        kind_label = "Mit PFA JSON bundle" if is_json_bundle else "PFA PDF"
        raise ImportStagingError(f"could not parse {kind_label}: {exc}") from exc

    params = parsed.model_dump(
        mode="json",
        exclude={
            "schemes",
            "products",
            "policy_summary",
            "historical_balances",
            "policy_contributions",
            "payout_projections",
        },
    )
    sections: list[tuple[str, tuple[BaseModel, ...]]] = []
    if parsed.products:
        sections.append((ROW_KIND_PRODUCT, parsed.products))
    if parsed.policy_summary is not None:
        sections.append((ROW_KIND_POLICY_SUMMARY, (parsed.policy_summary,)))
    if parsed.historical_balances:
        sections.append((ROW_KIND_PFA_HISTORICAL_BALANCE, parsed.historical_balances))
    if parsed.policy_contributions:
        sections.append((ROW_KIND_PFA_CONTRIBUTION, parsed.policy_contributions))
    if parsed.payout_projections:
        sections.append((ROW_KIND_PFA_PAYOUT_PROJECTION, parsed.payout_projections))
    if parsed.schemes:
        sections.append((ROW_KIND_SCHEME, parsed.schemes))

    rows: list[store.StagedRow] = []
    for kind, records in sections:
        for record in records:
            rows.append(
                store.StagedRow(
                    row_index=len(rows),
                    kind=kind,
                    payload=record.model_dump(mode="json"),
                    status=store.ROW_STATUS_OK,
                    issues=[],
                )
            )
    return StagingResult(params=params, rows=rows)


# --------------------------------------------------------------------------- #
# Manual balances JSON
# --------------------------------------------------------------------------- #


def _stage_manual(engine: Engine, path: Path) -> StagingResult:
    import json

    _ = engine  # balance snapshots upsert idempotently; nothing to probe
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ImportStagingError(f"could not parse manual balances JSON: {exc}") from exc
    try:
        balances_file = ManualBalancesFile.model_validate(document)
    except ValidationError as exc:
        raise ImportStagingError(f"unexpected manual balances shape: {exc}") from exc

    rows: list[store.StagedRow] = []
    for index, raw in enumerate(balances_file.balances):
        # Invalid entries become error rows the client can PATCH-fix,
        # instead of failing the whole upload.
        try:
            entry = ManualBalance.model_validate(raw)
        except ValidationError as exc:
            rows.append(
                store.StagedRow(
                    row_index=index,
                    kind=ROW_KIND_BALANCE,
                    payload={str(k): v for k, v in raw.items()},
                    status=store.ROW_STATUS_ERROR,
                    issues=_validation_issues(exc),
                )
            )
            continue
        rows.append(
            store.StagedRow(
                row_index=index,
                kind=ROW_KIND_BALANCE,
                payload=entry.model_dump(mode="json"),
                status=store.ROW_STATUS_OK,
                issues=[],
            )
        )
    return StagingResult(params={}, rows=rows)


# --------------------------------------------------------------------------- #
# Dispatch
# --------------------------------------------------------------------------- #


def stage_file(engine: Engine, *, source: str, path: Path) -> StagingResult:
    """Parse one stored upload into session params plus staged rows."""
    stagers = {
        SOURCE_NORDNET_TRANSACTIONS: _stage_nordnet,
        SOURCE_NORDNET_HOLDINGS: _stage_nordnet_holdings,
        SOURCE_NORDNET_BUNDLE: _stage_nordnet_bundle,
        SOURCE_GROWNEY: _stage_growney,
        SOURCE_GROWNEY_BUNDLE: _stage_growney_bundle,
        SOURCE_PFA: _stage_pfa,
        SOURCE_MANUAL_BALANCES: _stage_manual,
    }
    stager = stagers.get(source)
    if stager is None:
        raise ImportStagingError(f"unknown import source {source!r}")
    return stager(engine, path)


def _payload_model(source: str, kind: str) -> type[BaseModel]:
    """Return the parser model that validates one (source, kind) payload."""
    from penge.ingest.growney.models import (
        ParsedHolding as GrowneyHolding,
    )
    from penge.ingest.growney.models import (
        ParsedTransaction as GrowneyTransaction,
    )
    from penge.ingest.nordnet.models import (
        ParsedCashBalance as NordnetCashBalance,
    )
    from penge.ingest.nordnet.models import (
        ParsedHolding as NordnetHolding,
    )
    from penge.ingest.nordnet.models import (
        ParsedTransaction as NordnetTransaction,
    )
    from penge.ingest.pfa.models import (
        ParsedPayoutProjection,
        ParsedPolicyBalanceObservation,
        ParsedPolicyContribution,
        ParsedPolicySummary,
        ParsedProduct,
        ParsedScheme,
    )

    dispatch: dict[tuple[str, str], type[BaseModel]] = {
        (SOURCE_NORDNET_TRANSACTIONS, ROW_KIND_TRANSACTION): NordnetTransaction,
        (SOURCE_NORDNET_HOLDINGS, ROW_KIND_HOLDING): NordnetHolding,
        (SOURCE_NORDNET_BUNDLE, ROW_KIND_TRANSACTION): NordnetTransaction,
        (SOURCE_NORDNET_BUNDLE, ROW_KIND_HOLDING): StagedNordnetBundleHolding,
        (SOURCE_NORDNET_BUNDLE, ROW_KIND_CASH_BALANCE): NordnetCashBalance,
        (SOURCE_GROWNEY, ROW_KIND_TRANSACTION): GrowneyTransaction,
        (SOURCE_GROWNEY, ROW_KIND_HOLDING): GrowneyHolding,
        (SOURCE_GROWNEY_BUNDLE, ROW_KIND_TRANSACTION): StagedGrowneyBundleTransaction,
        (SOURCE_GROWNEY_BUNDLE, ROW_KIND_HOLDING): StagedGrowneyBundleHolding,
        (
            SOURCE_GROWNEY_BUNDLE,
            ROW_KIND_GROWNEY_HISTORICAL_VALUATION,
        ): StagedGrowneyBundleValuation,
        (SOURCE_GROWNEY_BUNDLE, ROW_KIND_CASH_BALANCE): StagedGrowneyBundleCashBalance,
        (SOURCE_PFA, ROW_KIND_SCHEME): ParsedScheme,
        (SOURCE_PFA, ROW_KIND_PRODUCT): ParsedProduct,
        (SOURCE_PFA, ROW_KIND_POLICY_SUMMARY): ParsedPolicySummary,
        (SOURCE_PFA, ROW_KIND_PFA_HISTORICAL_BALANCE): ParsedPolicyBalanceObservation,
        (SOURCE_PFA, ROW_KIND_PFA_CONTRIBUTION): ParsedPolicyContribution,
        (SOURCE_PFA, ROW_KIND_PFA_PAYOUT_PROJECTION): ParsedPayoutProjection,
        (SOURCE_MANUAL_BALANCES, ROW_KIND_BALANCE): ManualBalance,
    }
    model = dispatch.get((source, kind))
    if model is None:
        raise ImportStagingError(f"no payload model for source {source!r} row kind {kind!r}")
    return model


def revalidate_payload(
    engine: Engine,
    *,
    source: str,
    kind: str,
    session_params: dict[str, object],
    payload: dict[str, object],
) -> tuple[str, list[dict[str, str]], dict[str, object]]:
    """Validate one corrected payload; return (status, issues, normalised).

    Runs the same model validation as staging plus, for transaction
    rows, the duplicate probe against the raw tables.
    """
    model = _payload_model(source, kind)
    try:
        record = model.model_validate(payload)
    except ValidationError as exc:
        return store.ROW_STATUS_ERROR, _validation_issues(exc), payload

    normalised = record.model_dump(mode="json")
    issues: list[dict[str, str]] = []
    status = store.ROW_STATUS_OK

    if (
        source in (SOURCE_NORDNET_TRANSACTIONS, SOURCE_NORDNET_BUNDLE)
        and kind == ROW_KIND_TRANSACTION
    ):
        from penge.ingest.nordnet.loader import PROVIDER as NORDNET_PROVIDER

        external_id = str(normalised["nordnet_id"])
        account_number = str(normalised["account_number"])
        existing = store.existing_transaction_external_ids(
            engine,
            provider=NORDNET_PROVIDER,
            account_external_id=account_number,
            candidate_ids=[external_id],
        )
        if external_id in existing:
            issues.append(_duplicate_issue(external_id))
            status = store.ROW_STATUS_WARNING
    elif source in (SOURCE_GROWNEY, SOURCE_GROWNEY_BUNDLE) and kind == ROW_KIND_TRANSACTION:
        from penge.ingest.growney.loader import PROVIDER as GROWNEY_PROVIDER

        depot_number = (
            str(normalised.get("depot_number", ""))
            if source == SOURCE_GROWNEY_BUNDLE
            else str(session_params.get("depot_number", ""))
        )
        external_id = _growney_external_id(depot_number, normalised)
        existing = store.existing_transaction_external_ids(
            engine,
            provider=GROWNEY_PROVIDER,
            account_external_id=depot_number,
            candidate_ids=[external_id],
        )
        if external_id in existing:
            issues.append(_duplicate_issue(external_id))
            status = store.ROW_STATUS_WARNING

    return status, issues, normalised
