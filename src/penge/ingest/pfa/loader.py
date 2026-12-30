"""PFA → Postgres loader.

Given one or more parsed PFA PDFs and an entity
(person) name, upsert everything (entity, account per scheme,
synthesised PFA-fund instruments, holding snapshots, contributions
and return / fee / PAL-skat transactions) into the operational
schema. Portal policy summaries are separate, non-additive observations.

Idempotent — re-running with the same PDFs converges to the same
database state. Transactions get a synthesised ``external_id``
(see ``synthesize_external_id``) so re-loading the same statement
period does not duplicate rows.
"""

from __future__ import annotations

import logging
import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import MetaData, Table, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from penge.ingest.pfa.bundle import (
    is_mit_pfa_bundle_bytes,
    parse_mit_pfa_bundle,
    synthesize_policy_contribution_id,
)
from penge.ingest.pfa.constants import (
    INSTRUMENT_KIND_FUND,
    PFA_FUND_TICKER_PREFIX,
    PROVIDER,
    TXN_KIND_CONTRIBUTION,
    TXN_KIND_FEE,
    TXN_KIND_PAL_SKAT,
    TXN_KIND_RETURN,
)
from penge.ingest.pfa.models import (
    ParsedHolding,
    ParsedPensionsoversigt,
    ParsedProduct,
    ParsedScheme,
)
from penge.ingest.pfa.parser import parse_pensionsoversigt, synthesize_external_id

if TYPE_CHECKING:
    from uuid import UUID

    from sqlalchemy.engine import Connection, Engine

log = logging.getLogger("penge.ingest.pfa.loader")

ACCOUNT_CURRENCY = "DKK"
ENTITY_KIND = "person"
_PRODUCT_PREFIX = "PFA:PRODUCT:"


@dataclass(frozen=True, slots=True)
class LoadResult:
    """Counts of upserts performed in one ``load_*(...)`` call."""

    entities: int
    accounts: int
    instruments: int
    transactions: int
    holding_snapshots: int
    policy_summaries: int = 0
    policy_balance_observations: int = 0
    policy_contributions: int = 0
    payout_projections: int = 0

    def observations_total(self) -> int:
        return (
            self.policy_balance_observations + self.policy_contributions + self.payout_projections
        )

    def total(self) -> int:
        return (
            self.entities
            + self.accounts
            + self.instruments
            + self.transactions
            + self.holding_snapshots
            + self.policy_summaries
            + self.observations_total()
        )


# --- public entrypoints ----------------------------------------------------


def _parse_pfa_file(path: str | Path, *, allow_ocr: bool) -> ParsedPensionsoversigt:
    file_path = Path(path)
    with file_path.open("rb") as fh:
        head = fh.read(8192)
    if file_path.suffix.lower() == ".json" or is_mit_pfa_bundle_bytes(head):
        return parse_mit_pfa_bundle(file_path)
    return parse_pensionsoversigt(file_path, allow_ocr=allow_ocr)


def load_files(
    engine: Engine,
    *,
    pdf_paths: Sequence[str | Path],
    entity_name: str,
    allow_ocr: bool = True,
) -> LoadResult:
    """Parse the given PFA PDFs or Mit PFA JSON bundles and upsert into Postgres."""

    parsed = [_parse_pfa_file(p, allow_ocr=allow_ocr) for p in pdf_paths]
    return load_records(engine, statements=parsed, entity_name=entity_name)


def load_records(
    engine: Engine,
    *,
    statements: Sequence[ParsedPensionsoversigt],
    entity_name: str,
    reconcile_products: bool = True,
) -> LoadResult:
    """Upsert pre-parsed PFA records.

    All writes happen inside a single transaction; a failure rolls
    the whole load back, leaving the database unchanged. Complete
    product overviews reconcile same-date corrections; callers that
    excluded reviewed product rows must disable that reconciliation.
    """

    if not statements:
        return LoadResult(0, 0, 0, 0, 0)

    md = MetaData()
    with engine.begin() as conn:
        entity = Table("entity", md, autoload_with=conn)
        account = Table("account", md, autoload_with=conn)
        instrument = Table("instrument", md, autoload_with=conn)
        transaction = Table("transaction", md, autoload_with=conn)
        holding_snapshot = Table("holding_snapshot", md, autoload_with=conn)

        # Serialize CLI and web imports across the scope check and instrument creation.
        conn.execute(select(func.pg_advisory_xact_lock(func.hashtext("penge.ingest.pfa"))))
        entity_id = _get_or_create_entity(conn, entity, name=entity_name)

        accounts: set[str] = set()
        instruments = 0
        transactions_count = 0
        snapshots = 0
        summaries = 0
        balance_observations = 0
        policy_contributions = 0
        payout_projections = 0

        for stmt in statements:
            n_sum, n_obs, n_contrib, n_proj = _load_statement_observations(
                conn, md, entity_id, stmt
            )
            summaries += n_sum
            balance_observations += n_obs
            policy_contributions += n_contrib
            payout_projections += n_proj
            entries: Sequence[ParsedScheme | ParsedProduct] = stmt.schemes or stmt.products
            if not entries:
                continue
            _check_position_scope(conn, account, instrument, holding_snapshot, stmt)
            if stmt.products and reconcile_products:
                _reconcile_product_snapshots(
                    conn,
                    account=account,
                    instrument=instrument,
                    snapshot=holding_snapshot,
                    statement=stmt,
                )
            kind_counts = Counter(entry.scheme_kind for entry in entries)
            for scheme in entries:
                (
                    account_id,
                    transaction_policy_number,
                    transaction_sub_policy_id,
                ) = _get_or_create_account(
                    conn,
                    account,
                    entity_id=entity_id,
                    policy_number=stmt.policy_number,
                    scheme=scheme,
                    match_by_scheme=kind_counts[scheme.scheme_kind] == 1,
                )
                accounts.add(account_id)
                holdings: tuple[ParsedHolding, ...]
                if isinstance(scheme, ParsedProduct):
                    holdings = (
                        ParsedHolding(
                            fund_name=f"PFA {scheme.scheme_kind.title()} (product total)",
                            allocation_pct=None,
                            quantity=None,
                            market_value_dkk=scheme.balance_dkk,
                        ),
                    )
                else:
                    transactions_count += _upsert_scheme_transactions(
                        conn,
                        transaction,
                        account_id=account_id,
                        policy_number=transaction_policy_number,
                        sub_policy_id=transaction_sub_policy_id,
                        scheme=scheme,
                        period_to=stmt.period_to or stmt.as_of,
                    )
                    holdings = scheme.holdings
                if holdings:
                    n_inst, n_snap = _upsert_holdings(
                        conn,
                        instrument=instrument,
                        holding_snapshot=holding_snapshot,
                        account_id=account_id,
                        as_of=stmt.as_of,
                        holdings=holdings,
                        product_kind=scheme.scheme_kind
                        if isinstance(scheme, ParsedProduct)
                        else None,
                    )
                    instruments += n_inst
                    snapshots += n_snap

    return LoadResult(
        entities=1,
        accounts=len(accounts),
        instruments=instruments,
        transactions=transactions_count,
        holding_snapshots=snapshots,
        policy_summaries=summaries,
        policy_balance_observations=balance_observations,
        policy_contributions=policy_contributions,
        payout_projections=payout_projections,
    )


def _load_statement_observations(
    conn: Connection,
    md: MetaData,
    entity_id: str,
    stmt: ParsedPensionsoversigt,
) -> tuple[int, int, int, int]:
    summaries = 0
    balance_observations = 0
    policy_contributions = 0
    payout_projections = 0
    if stmt.policy_summary is not None:
        summary = Table("pfa_policy_summary", md, autoload_with=conn)
        _upsert_policy_summary(conn, summary, entity_id, stmt)
        summaries = 1
    if stmt.historical_balances:
        balance_obs_table = Table("pfa_policy_balance_observation", md, autoload_with=conn)
        balance_observations = _upsert_policy_balance_observations(
            conn, balance_obs_table, entity_id, stmt
        )
    if stmt.policy_contributions:
        contrib_table = Table("pfa_policy_contribution", md, autoload_with=conn)
        policy_contributions = _upsert_policy_contributions(conn, contrib_table, entity_id, stmt)
    if stmt.payout_projections:
        payout_table = Table("pfa_payout_projection", md, autoload_with=conn)
        payout_projections = _upsert_payout_projections(conn, payout_table, entity_id, stmt)
    return summaries, balance_observations, policy_contributions, payout_projections


def _upsert_policy_summary(
    conn: Connection, table: Table, entity_id: str, statement: ParsedPensionsoversigt
) -> None:
    if statement.policy_summary is None or statement.period_from is None:
        raise ValueError("Missing PFA policy summary or opening date")
    values = statement.policy_summary.model_dump()
    values.update(entity_id=entity_id, period_from=statement.period_from)
    insert = pg_insert(table).values(
        policy_number=_normalize_policy_number(statement.policy_number),
        as_of=statement.as_of,
        **values,
    )
    conn.execute(insert.on_conflict_do_update(constraint="pk_pfa_policy_summary", set_=values))


def _upsert_policy_balance_observations(
    conn: Connection, table: Table, entity_id: str, statement: ParsedPensionsoversigt
) -> int:
    policy = _normalize_policy_number(statement.policy_number)
    rows = [
        {
            "policy_number": policy,
            "as_of": obs.as_of,
            "entity_id": entity_id,
            "total_dkk": obs.total_dkk,
            "fleksibel_dkk": obs.fleksibel_dkk,
            "kundekapital_dkk": obs.kundekapital_dkk,
            "return_ytd_dkk": obs.return_ytd_dkk,
        }
        for obs in statement.historical_balances
    ]
    stmt = pg_insert(table).values(rows)
    conn.execute(
        stmt.on_conflict_do_update(
            constraint="pk_pfa_policy_balance_observation",
            set_={
                "entity_id": stmt.excluded.entity_id,
                "total_dkk": stmt.excluded.total_dkk,
                "fleksibel_dkk": stmt.excluded.fleksibel_dkk,
                "kundekapital_dkk": stmt.excluded.kundekapital_dkk,
                "return_ytd_dkk": stmt.excluded.return_ytd_dkk,
                "updated_at": func.now(),
            },
        )
    )
    return len(rows)


def _upsert_policy_contributions(
    conn: Connection, table: Table, entity_id: str, statement: ParsedPensionsoversigt
) -> int:
    policy = _normalize_policy_number(statement.policy_number)
    deduped: dict[str, dict[str, object]] = {}
    for contrib in statement.policy_contributions:
        external_id = synthesize_policy_contribution_id(
            policy_number=policy,
            contribution=contrib,
        )
        deduped[external_id] = {
            "policy_number": policy,
            "external_id": external_id,
            "entity_id": entity_id,
            "payment_date": contrib.payment_date,
            "period_from": contrib.period_from,
            "period_to": contrib.period_to,
            "amount_dkk": contrib.amount_dkk,
            "source": contrib.source,
        }
    rows = list(deduped.values())
    stmt = pg_insert(table).values(rows)
    conn.execute(
        stmt.on_conflict_do_update(
            constraint="pk_pfa_policy_contribution",
            set_={
                "entity_id": stmt.excluded.entity_id,
                "payment_date": stmt.excluded.payment_date,
                "period_from": stmt.excluded.period_from,
                "period_to": stmt.excluded.period_to,
                "amount_dkk": stmt.excluded.amount_dkk,
                "source": stmt.excluded.source,
                "updated_at": func.now(),
            },
        )
    )
    return len(rows)


def _upsert_payout_projections(
    conn: Connection, table: Table, entity_id: str, statement: ParsedPensionsoversigt
) -> int:
    policy = _normalize_policy_number(statement.policy_number)
    rows = [
        {
            "policy_number": policy,
            "as_of": statement.as_of,
            "year": proj.year,
            "entity_id": entity_id,
            "age": proj.age,
            "ratepension_pre_tax_dkk": proj.ratepension_pre_tax_dkk,
            "livrente_pre_tax_dkk": proj.livrente_pre_tax_dkk,
            "aldersopsparing_pre_tax_dkk": proj.aldersopsparing_pre_tax_dkk,
            "public_pension_pre_tax_dkk": proj.public_pension_pre_tax_dkk,
            "after_tax_total_dkk": proj.after_tax_total_dkk,
        }
        for proj in statement.payout_projections
    ]
    stmt = pg_insert(table).values(rows)
    conn.execute(
        stmt.on_conflict_do_update(
            constraint="pk_pfa_payout_projection",
            set_={
                "entity_id": stmt.excluded.entity_id,
                "age": stmt.excluded.age,
                "ratepension_pre_tax_dkk": stmt.excluded.ratepension_pre_tax_dkk,
                "livrente_pre_tax_dkk": stmt.excluded.livrente_pre_tax_dkk,
                "aldersopsparing_pre_tax_dkk": stmt.excluded.aldersopsparing_pre_tax_dkk,
                "public_pension_pre_tax_dkk": stmt.excluded.public_pension_pre_tax_dkk,
                "after_tax_total_dkk": stmt.excluded.after_tax_total_dkk,
                "updated_at": func.now(),
            },
        )
    )
    return len(rows)


def _check_position_scope(
    conn: Connection,
    account: Table,
    instrument: Table,
    snapshot: Table,
    stmt: ParsedPensionsoversigt,
) -> None:
    """The daily mart carries each instrument forward, even across subsequent imports."""
    kinds: set[str] = {p.scheme_kind for p in stmt.products}
    kinds.update(s.scheme_kind for s in stmt.schemes if s.holdings)
    if not kinds:
        return
    policy = _normalize_policy_number(stmt.policy_number)
    product = func.coalesce(instrument.c.ticker, "").startswith(_PRODUCT_PREFIX)
    conflict = conn.scalar(
        select(snapshot.c.id)
        .join(account, account.c.id == snapshot.c.account_id)
        .join(instrument, instrument.c.id == snapshot.c.instrument_id)
        .where(
            account.c.provider == PROVIDER,
            func.replace(func.split_part(account.c.external_id, ":", 1), "-", "") == policy,
            func.split_part(account.c.external_id, ":", 2).in_(kinds),
            ~product if stmt.products else product,
        )
        .limit(1)
    )
    if conflict is not None:
        raise ValueError(
            "This PFA product already has a different holdings breakdown. "
            "Use the same statement format to avoid counting fund and product balances twice."
        )


def _reconcile_product_snapshots(
    conn: Connection,
    *,
    account: Table,
    instrument: Table,
    snapshot: Table,
    statement: ParsedPensionsoversigt,
) -> None:
    """Zero products omitted from a complete correction of the same snapshot date.

    Later observations do not close omitted products; their latest
    known balances remain carried forward.
    """
    policy = _normalize_policy_number(statement.policy_number)
    included_kinds = {product.scheme_kind for product in statement.products}
    existing = conn.execute(
        select(
            snapshot.c.id,
            func.split_part(account.c.external_id, ":", 2).label("scheme_kind"),
        )
        .join(account, account.c.id == snapshot.c.account_id)
        .join(instrument, instrument.c.id == snapshot.c.instrument_id)
        .where(
            account.c.provider == PROVIDER,
            func.replace(func.split_part(account.c.external_id, ":", 1), "-", "") == policy,
            snapshot.c.as_of == statement.as_of,
            instrument.c.ticker.like(f"{_PRODUCT_PREFIX}%"),
        )
    ).all()
    stale_ids = [row.id for row in existing if row.scheme_kind not in included_kinds]
    if stale_ids:
        conn.execute(
            update(snapshot)
            .where(snapshot.c.id.in_(stale_ids))
            .values(
                quantity=Decimal("1"),
                price=None,
                market_value=Decimal("0"),
                cost_basis=None,
            )
        )


# --- helpers: entity / account / instrument --------------------------------


def _normalize_policy_number(policy_number: str) -> str:
    """Use the same account identity when PFA varies policy-number hyphens."""
    return policy_number.replace("-", "")


def _get_or_create_entity(conn: Connection, entity: Table, *, name: str) -> str:
    existing = conn.execute(
        select(entity.c.id).where(entity.c.name == name, entity.c.kind == ENTITY_KIND).limit(1)
    ).scalar_one_or_none()
    if existing is not None:
        return str(existing)
    new_id: UUID = conn.execute(
        entity.insert().values(name=name, kind=ENTITY_KIND).returning(entity.c.id)
    ).scalar_one()
    return str(new_id)


def _account_external_id(policy_number: str, scheme: ParsedScheme | ParsedProduct) -> str:
    """Stable per-policy / per-scheme account identifier."""

    sub_id = scheme.sub_policy_id if isinstance(scheme, ParsedScheme) else "1"
    return f"{policy_number}:{scheme.scheme_kind}:{sub_id}"


def _get_or_create_account(
    conn: Connection,
    account: Table,
    *,
    entity_id: str,
    policy_number: str,
    scheme: ParsedScheme | ParsedProduct,
    match_by_scheme: bool,
) -> tuple[str, str, str]:
    """Upsert one ``account`` row per (policy, scheme).

    ``account.kind`` carries the canonical Danish pension regime
    (e.g. ``ratepension``); the regime fully determines the SKAT
    treatment so we do *not* set ``dk_tax_treatment`` (PAL-skat
    applies to all PFA schemes implicitly).
    """

    external_id = _account_external_id(policy_number, scheme)
    normalized_policy = _normalize_policy_number(policy_number)
    sub_policy_id = scheme.sub_policy_id if isinstance(scheme, ParsedScheme) else "1"
    candidates = conn.execute(
        select(account.c.id, account.c.external_id).where(
            account.c.provider == PROVIDER,
            func.replace(func.split_part(account.c.external_id, ":", 1), "-", "")
            == normalized_policy,
            func.split_part(account.c.external_id, ":", 2) == scheme.scheme_kind,
        )
    ).all()
    exact_matches = [row for row in candidates if row.external_id.split(":")[2] == sub_policy_id]
    if len(exact_matches) > 1:
        raise ValueError(
            "Ambiguous PFA accounts match this policy, scheme, and sub-policy; "
            "refusing to merge them."
        )
    if exact_matches:
        matched = exact_matches[0]
    elif match_by_scheme and len(candidates) == 1:
        matched = candidates[0]
    elif match_by_scheme and candidates:
        raise ValueError(
            "Ambiguous PFA sub-policy match for this policy and scheme; refusing to merge accounts."
        )
    else:
        matched = None

    name = f"PFA {scheme.scheme_kind.replace('_', ' ').title()} {policy_number}"
    if matched is not None:
        conn.execute(
            update(account)
            .where(account.c.id == matched.id)
            .values(
                entity_id=entity_id,
                name=name,
                kind=scheme.scheme_kind,
                currency=ACCOUNT_CURRENCY,
                updated_at=func.now(),
            )
        )
        matched_parts = matched.external_id.split(":")
        return str(matched.id), matched_parts[0], matched_parts[2]

    stmt = pg_insert(account).values(
        entity_id=entity_id,
        provider=PROVIDER,
        external_id=external_id,
        name=name,
        kind=scheme.scheme_kind,
        currency=ACCOUNT_CURRENCY,
    )
    upsert = stmt.on_conflict_do_update(
        constraint="ux_account__provider_external_id",
        set_={
            "entity_id": stmt.excluded.entity_id,
            "name": stmt.excluded.name,
            "kind": stmt.excluded.kind,
            "currency": stmt.excluded.currency,
            "updated_at": func.now(),
        },
    ).returning(account.c.id)
    return str(conn.execute(upsert).scalar_one()), policy_number, sub_policy_id


_TICKER_SLUG_RE = re.compile(r"[^A-Z0-9]+")


def _fund_ticker(fund_name: str) -> str:
    """Slugify a PFA fund name into a stable, ASCII-only ticker.

    Examples::

        "PFA Plus AA"            -> "PFA:PFAPLUSAA"
        "PFA Globale Aktier"     -> "PFA:PFAGLOBALEAKTIER"
        "Hedge Lav Risiko"       -> "PFA:HEDGELAVRISIKO"
    """

    norm = (
        unicodedata.normalize("NFKD", fund_name).encode("ascii", "ignore").decode("ascii").upper()
    )
    slug = _TICKER_SLUG_RE.sub("", norm)
    if not slug:
        slug = "UNKNOWN"
    return f"{PFA_FUND_TICKER_PREFIX}{slug}"


def _get_or_create_fund_instrument(
    conn: Connection,
    instrument: Table,
    *,
    fund_name: str,
    product_kind: str | None,
) -> tuple[str, bool]:
    """Upsert a synthesised instrument for a PFA fund.

    Returns ``(instrument_id, created)``. ``created`` lets the
    caller increment the ``LoadResult.instruments`` counter only
    when a new row was actually inserted.
    """

    ticker = f"{_PRODUCT_PREFIX}{product_kind.upper()}" if product_kind else _fund_ticker(fund_name)
    existing = conn.execute(
        select(instrument.c.id)
        .where(
            instrument.c.kind == INSTRUMENT_KIND_FUND,
            instrument.c.ticker == ticker,
        )
        .limit(1)
    ).scalar_one_or_none()
    if existing is not None:
        return str(existing), False
    new_id: UUID = conn.execute(
        instrument.insert()
        .values(
            kind=INSTRUMENT_KIND_FUND,
            ticker=ticker,
            name=fund_name,
            currency=ACCOUNT_CURRENCY,
            isin=None,
        )
        .returning(instrument.c.id)
    ).scalar_one()
    return str(new_id), True


# --- helpers: holdings -----------------------------------------------------


def _upsert_holdings(
    conn: Connection,
    *,
    instrument: Table,
    holding_snapshot: Table,
    account_id: str,
    as_of: date,
    holdings: tuple[ParsedHolding, ...],
    product_kind: str | None,
) -> tuple[int, int]:
    instruments_created = 0
    rows: list[dict[str, object]] = []
    for h in holdings:
        instrument_id, created = _get_or_create_fund_instrument(
            conn, instrument, fund_name=h.fund_name, product_kind=product_kind
        )
        if created:
            instruments_created += 1
        rows.append(
            {
                "account_id": account_id,
                "instrument_id": instrument_id,
                "as_of": as_of,
                "quantity": h.quantity if h.quantity is not None else Decimal("1"),
                "price": None,
                "market_value": h.market_value_dkk,
                "cost_basis": None,
            }
        )
    if not rows:
        return instruments_created, 0
    stmt = pg_insert(holding_snapshot).values(rows)
    stmt = stmt.on_conflict_do_update(
        constraint="ux_holding_snapshot__account_instrument_as_of",
        set_={
            "quantity": stmt.excluded.quantity,
            "price": stmt.excluded.price,
            "market_value": stmt.excluded.market_value,
            "cost_basis": stmt.excluded.cost_basis,
        },
    )
    conn.execute(stmt)
    return instruments_created, len(rows)


# --- helpers: transactions -------------------------------------------------


def _upsert_scheme_transactions(
    conn: Connection,
    transaction: Table,
    *,
    account_id: str,
    policy_number: str,
    sub_policy_id: str,
    scheme: ParsedScheme,
    period_to: date,
) -> int:
    """Post one transaction row per PFA financial-summary line.

    PFA does not break out individual transfer dates on the
    consumer statement; everything is dated on ``period_to`` (the
    end of the reported period).
    """

    rows: list[dict[str, object]] = []
    ts = datetime.combine(period_to, datetime.min.time(), tzinfo=UTC)

    for contribution in scheme.contributions:
        if contribution.amount_dkk == 0:
            continue
        rows.append(
            _txn_row(
                account_id=account_id,
                ts=ts,
                value_date=period_to,
                kind=TXN_KIND_CONTRIBUTION,
                amount=contribution.amount_dkk,
                description=f"Contribution ({contribution.source})",
                external_id=synthesize_external_id(
                    policy_number=policy_number,
                    scheme_kind=scheme.scheme_kind,
                    sub_policy_id=sub_policy_id,
                    txn_kind=TXN_KIND_CONTRIBUTION,
                    period_to=period_to,
                    detail=contribution.source,
                ),
            )
        )

    if scheme.return_dkk != 0:
        rows.append(
            _txn_row(
                account_id=account_id,
                ts=ts,
                value_date=period_to,
                kind=TXN_KIND_RETURN,
                amount=scheme.return_dkk,
                description="Investment return",
                external_id=synthesize_external_id(
                    policy_number=policy_number,
                    scheme_kind=scheme.scheme_kind,
                    sub_policy_id=sub_policy_id,
                    txn_kind=TXN_KIND_RETURN,
                    period_to=period_to,
                    detail="afkast",
                ),
            )
        )

    if scheme.fees_dkk != 0:
        # Fees are printed as a positive deduction on the statement;
        # post as a negative ``fee`` so the running balance reconciles.
        rows.append(
            _txn_row(
                account_id=account_id,
                ts=ts,
                value_date=period_to,
                kind=TXN_KIND_FEE,
                amount=-abs(scheme.fees_dkk),
                description="Fees (Omkostninger)",
                external_id=synthesize_external_id(
                    policy_number=policy_number,
                    scheme_kind=scheme.scheme_kind,
                    sub_policy_id=sub_policy_id,
                    txn_kind=TXN_KIND_FEE,
                    period_to=period_to,
                    detail="omkostninger",
                ),
            )
        )

    if scheme.pal_skat_dkk != 0:
        rows.append(
            _txn_row(
                account_id=account_id,
                ts=ts,
                value_date=period_to,
                kind=TXN_KIND_PAL_SKAT,
                amount=-abs(scheme.pal_skat_dkk),
                description="PAL-skat",
                external_id=synthesize_external_id(
                    policy_number=policy_number,
                    scheme_kind=scheme.scheme_kind,
                    sub_policy_id=sub_policy_id,
                    txn_kind=TXN_KIND_PAL_SKAT,
                    period_to=period_to,
                    detail="pal-skat",
                ),
            )
        )

    if not rows:
        return 0

    stmt = pg_insert(transaction).values(rows)
    stmt = stmt.on_conflict_do_update(
        constraint="ux_transaction__account_id_external_id",
        set_={
            "ts": stmt.excluded.ts,
            "value_date": stmt.excluded.value_date,
            "kind": stmt.excluded.kind,
            "amount": stmt.excluded.amount,
            "description": stmt.excluded.description,
        },
    )
    conn.execute(stmt)
    return len(rows)


def _txn_row(
    *,
    account_id: str,
    ts: datetime,
    value_date: date,
    kind: str,
    amount: Decimal,
    description: str,
    external_id: str,
) -> dict[str, object]:
    """Build a transaction-row dict ready for ``pg_insert``."""

    return {
        "account_id": account_id,
        "instrument_id": None,
        "ts": ts,
        "value_date": value_date,
        "kind": kind,
        "quantity": None,
        "price": None,
        "amount": amount,
        "fee": Decimal("0"),
        "tax": Decimal("0"),
        "fx_rate": None,
        "counterparty": None,
        "description": description,
        "external_id": external_id,
    }
