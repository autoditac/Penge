"""Deterministic own-account transfer pair detection for household defaults.

Pairs opposite-sign movements across distinct tracked accounts without hardcoding
personal names or reading raw IBANs:

1. Same-currency exact-cent pairs across bank accounts (``gls``, ``ebank``,
   ``lunar``, ``wise``) within ``[-1, +4]`` days when non-card and backed by a transfer
   clue (dynamic household ``entity.name`` token or explicit DE/DA/EN transfer
   term), plus bank-to-investment cash transfers (e.g. Lunar <-> Nordnet)
   restricted to cash movement kinds (``deposit``, ``withdrawal``,
   ``internal_transfer``).
2. Cross-currency ``EUR <-> DKK`` bank pairs within ``[-1, +5]`` days when both
   legs are non-card, both carry a transfer or FX-bridge clue, and the implied
   ``EUR -> DKK`` rate is within ±3% of the nearest ECB ``fx_rate``.

Candidate edges are resolved per connected component in the debit/credit
bipartite graph. Unbalanced components (e.g. two identical debits against one
credit) are rejected so ambiguous legs stay untouched; balanced components up
to ``MAX_COMPONENT_SIZE`` (including multi-hop chains and paired same-week
transfers) are resolved by deterministic minimum-cost perfect matching.
"""

from __future__ import annotations

import re
import uuid
from bisect import bisect_right
from collections import deque
from collections.abc import Iterable, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from penge.household import defaults
from penge.household import models as m

BANK_PROVIDERS = frozenset({"gls", "ebank", "lunar", "wise"})
SUPPORTED_CURRENCIES = frozenset({"EUR", "DKK"})
INVESTMENT_CASH_KINDS = frozenset({"deposit", "withdrawal", "internal_transfer"})

SAME_CURRENCY_LAG_MIN_DAYS = -1
SAME_CURRENCY_LAG_MAX_DAYS = 4
CROSS_CURRENCY_LAG_MIN_DAYS = -1
CROSS_CURRENCY_LAG_MAX_DAYS = 5
CROSS_CURRENCY_MAX_FX_DEVIATION = Decimal("0.03")
FX_RATE_MAX_AGE_DAYS = 14
MAX_COMPONENT_SIZE = 8
_MIN_ENTITY_TOKEN_LENGTH = 3

_NON_TRANSFER_BANK_CODES = frozenset({"SALA", "INTR", "DIVD", "CHRG", "FEES", "COMM", "TAXE"})

type _ClueMode = Literal["exact", "prefix", "contains"]

_TRANSFER_CLUE_KEYWORDS: tuple[tuple[str, _ClueMode], ...] = (
    ("wise", "exact"),
    ("transferwise", "contains"),
    ("revolut", "exact"),
    ("overførsel", "contains"),
    ("overforsel", "contains"),
    ("überweisung", "contains"),
    ("ueberweisung", "contains"),
    ("umbuchung", "contains"),
    ("dauerauftrag", "contains"),
    ("transfer", "contains"),
    ("nordnet", "contains"),
    ("tagesgeld", "contains"),
    ("sparkonto", "contains"),
    ("rücklage", "contains"),
    ("ruecklage", "contains"),
    ("kontowechsel", "contains"),
    ("sparen", "exact"),
    ("intern", "exact"),
    ("internal", "exact"),
)


@dataclass(frozen=True, slots=True)
class TransferLeg:
    """Minimal source facts for one transaction considered for transfer pairing."""

    transaction_id: uuid.UUID
    account_id: uuid.UUID
    provider: str
    currency: str
    ts: datetime
    amount: Decimal
    kind: str
    counterparty: str | None = None
    description: str | None = None
    merchant_category_code: str | None = None
    bank_transaction_code: str | None = None
    bank_transaction_sub_code: str | None = None
    is_bank: bool = True
    manual_transfer_links: frozenset[uuid.UUID] = frozenset()


@dataclass(frozen=True, slots=True)
class TransferMatch:
    """Resolved own-account transfer partner for one bank transaction."""

    related_transaction_id: uuid.UUID
    related_provider: str
    related_currency: str
    match_kind: Literal["same_currency_bank", "bank_investment", "cross_currency_fx"]
    evidence: str


@dataclass(frozen=True, slots=True)
class _CandidateEdge:
    debit: TransferLeg
    credit: TransferLeg
    lag_days: int
    fx_error: Decimal
    match_kind: Literal["same_currency_bank", "bank_investment", "cross_currency_fx"]
    implied_rate: Decimal | None = None
    ecb_rate: Decimal | None = None

    def evidence_for(self, leg: TransferLeg) -> str:
        other = self.credit if leg.transaction_id == self.debit.transaction_id else self.debit
        if (
            self.match_kind == "cross_currency_fx"
            and self.implied_rate is not None
            and self.ecb_rate is not None
        ):
            return (
                f"paired cross-currency transfer with {other.provider} "
                f"({other.currency}, implied {self.implied_rate:.4f} vs ECB {self.ecb_rate:.4f}, "
                f"lag {self.lag_days:+d}d)"
            )
        return (
            f"paired own-account transfer with {other.provider} "
            f"({other.currency}, lag {self.lag_days:+d}d)"
        )


def _exact_cents(amount: Decimal) -> Decimal | None:
    quantized = amount.quantize(Decimal("0.01"))
    return quantized if amount == quantized else None


def _has_non_transfer_bank_code(leg: TransferLeg) -> bool:
    for value in (leg.bank_transaction_code, leg.bank_transaction_sub_code):
        if not value:
            continue
        for token in re.split(r"[-_/\s]+", value.upper()):
            if token in _NON_TRANSFER_BANK_CODES:
                return True
    return False


def _is_eligible_leg(leg: TransferLeg) -> bool:
    if (
        leg.amount == 0
        or _exact_cents(leg.amount) is None
        or leg.currency.upper() not in SUPPORTED_CURRENCIES
    ):
        return False
    if not leg.is_bank:
        return leg.kind in INVESTMENT_CASH_KINDS
    return (
        leg.merchant_category_code is None
        and not defaults.is_card_payment_description(leg.description)
        and not defaults.processor_only_label(leg.counterparty or "")
        and not _has_non_transfer_bank_code(leg)
    )


def _entity_tokens(entity_names: Iterable[str]) -> frozenset[str]:
    return frozenset(
        token
        for name in entity_names
        for token in defaults.clean_label(name).split()
        if len(token) >= _MIN_ENTITY_TOKEN_LENGTH
    )


def _match_clue_token(token: str, keyword: str, mode: _ClueMode) -> bool:
    return (
        token == keyword
        or (mode == "prefix" and token.startswith(keyword))
        or (mode == "contains" and keyword in token)
    )


def _has_transfer_clue(leg: TransferLeg, entity_tokens: frozenset[str]) -> bool:
    if leg.kind == "internal_transfer":
        return True
    tokens = defaults.clean_label(f"{leg.counterparty or ''} {leg.description or ''}").split()
    if any(token in entity_tokens for token in tokens):
        return True
    return any(
        _match_clue_token(token, keyword, mode)
        for keyword, mode in _TRANSFER_CLUE_KEYWORDS
        for token in tokens
    )


def _manual_links_compatible(debit: TransferLeg, credit: TransferLeg) -> bool:
    debit_ok = (
        not debit.manual_transfer_links or credit.transaction_id in debit.manual_transfer_links
    )
    credit_ok = (
        not credit.manual_transfer_links or debit.transaction_id in credit.manual_transfer_links
    )
    return debit_ok and credit_ok


def _lookup_fx_rate(
    sorted_rates: Sequence[tuple[date, Decimal]],
    rate_dates: Sequence[date],
    target_date: date,
) -> Decimal | None:
    """Return the latest EUR->DKK rate on/before ``target_date`` (or nearest within window)."""
    if not sorted_rates:
        return None
    idx = bisect_right(rate_dates, target_date) - 1
    candidates: list[tuple[int, int, Decimal]] = []
    if idx >= 0:
        prior_date, prior_rate = sorted_rates[idx]
        age = (target_date - prior_date).days
        if age <= FX_RATE_MAX_AGE_DAYS:
            candidates.append((0, age, prior_rate))
    next_idx = idx + 1
    if next_idx < len(sorted_rates):
        next_date, next_rate = sorted_rates[next_idx]
        age = (next_date - target_date).days
        if age <= FX_RATE_MAX_AGE_DAYS:
            candidates.append((1, age, next_rate))
    if not candidates:
        return None
    candidates.sort()
    return candidates[0][2]


def _min_cost_perfect_matching(
    debits: list[TransferLeg],
    credits: list[TransferLeg],
    edge_map: dict[tuple[uuid.UUID, uuid.UUID], _CandidateEdge],
) -> list[_CandidateEdge] | None:
    """Find a deterministic minimum-cost perfect matching for a small balanced component."""
    k = len(debits)
    ordered_debits = sorted(debits, key=lambda leg: (leg.ts, str(leg.transaction_id)))
    ordered_credits = sorted(credits, key=lambda leg: (leg.ts, str(leg.transaction_id)))
    adjacency: list[list[tuple[int, _CandidateEdge]]] = []
    for debit in ordered_debits:
        options = [
            (credit_idx, edge)
            for credit_idx, credit in enumerate(ordered_credits)
            if (edge := edge_map.get((debit.transaction_id, credit.transaction_id))) is not None
        ]
        if not options:
            return None
        adjacency.append(options)

    best_cost: tuple[int, Decimal, tuple[int, ...]] | None = None
    best_edges: list[_CandidateEdge] | None = None
    used_credits = [False] * k
    chosen_indices: list[int] = []
    chosen_edges: list[_CandidateEdge] = []

    def search(debit_idx: int, total_lag: int, total_fx_err: Decimal) -> None:
        nonlocal best_cost, best_edges
        if best_cost is not None and (total_lag, total_fx_err) > (best_cost[0], best_cost[1]):
            return
        if debit_idx == k:
            cost = (total_lag, total_fx_err, tuple(chosen_indices))
            if best_cost is None or cost < best_cost:
                best_cost = cost
                best_edges = list(chosen_edges)
            return
        for credit_idx, edge in adjacency[debit_idx]:
            if used_credits[credit_idx]:
                continue
            used_credits[credit_idx] = True
            chosen_indices.append(credit_idx)
            chosen_edges.append(edge)
            search(debit_idx + 1, total_lag + abs(edge.lag_days), total_fx_err + edge.fx_error)
            chosen_edges.pop()
            chosen_indices.pop()
            used_credits[credit_idx] = False

    search(0, 0, Decimal(0))
    return best_edges


def _collect_component(
    start_did: uuid.UUID,
    debits_by_id: dict[uuid.UUID, TransferLeg],
    credits_by_id: dict[uuid.UUID, TransferLeg],
    debit_adj: dict[uuid.UUID, list[uuid.UUID]],
    credit_adj: dict[uuid.UUID, list[uuid.UUID]],
    visited_debits: set[uuid.UUID],
    visited_credits: set[uuid.UUID],
) -> tuple[list[TransferLeg], list[TransferLeg]]:
    comp_debits: list[TransferLeg] = []
    comp_credits: list[TransferLeg] = []
    queue: deque[tuple[bool, uuid.UUID]] = deque([(True, start_did)])
    visited_debits.add(start_did)
    while queue:
        is_debit, node_id = queue.popleft()
        if is_debit:
            comp_debits.append(debits_by_id[node_id])
            for cid in debit_adj[node_id]:
                if cid not in visited_credits:
                    visited_credits.add(cid)
                    queue.append((False, cid))
        else:
            comp_credits.append(credits_by_id[node_id])
            for did in credit_adj[node_id]:
                if did not in visited_debits:
                    visited_debits.add(did)
                    queue.append((True, did))
    return comp_debits, comp_credits


def _resolve_balanced_components(edges: Sequence[_CandidateEdge]) -> list[_CandidateEdge]:
    """Resolve unambiguous balanced bipartite components; skip unbalanced ones."""
    if not edges:
        return []
    debits_by_id: dict[uuid.UUID, TransferLeg] = {}
    credits_by_id: dict[uuid.UUID, TransferLeg] = {}
    debit_adj: dict[uuid.UUID, list[uuid.UUID]] = {}
    credit_adj: dict[uuid.UUID, list[uuid.UUID]] = {}
    edge_map: dict[tuple[uuid.UUID, uuid.UUID], _CandidateEdge] = {}

    for edge in edges:
        did = edge.debit.transaction_id
        cid = edge.credit.transaction_id
        debits_by_id[did] = edge.debit
        credits_by_id[cid] = edge.credit
        debit_adj.setdefault(did, []).append(cid)
        credit_adj.setdefault(cid, []).append(did)
        edge_map[(did, cid)] = edge

    visited_debits: set[uuid.UUID] = set()
    visited_credits: set[uuid.UUID] = set()
    resolved: list[_CandidateEdge] = []

    for start_did in sorted(debits_by_id, key=str):
        if start_did in visited_debits:
            continue
        comp_debits, comp_credits = _collect_component(
            start_did,
            debits_by_id,
            credits_by_id,
            debit_adj,
            credit_adj,
            visited_debits,
            visited_credits,
        )
        if len(comp_debits) != len(comp_credits) or len(comp_debits) > MAX_COMPONENT_SIZE:
            continue
        if len(comp_debits) == 1:
            resolved.append(
                edge_map[(comp_debits[0].transaction_id, comp_credits[0].transaction_id)]
            )
            continue
        matched = _min_cost_perfect_matching(comp_debits, comp_credits, edge_map)
        if matched is not None:
            resolved.extend(matched)

    return resolved


def _record_matches(
    resolved: Sequence[_CandidateEdge],
    matches: dict[uuid.UUID, TransferMatch],
    consumed: set[uuid.UUID],
) -> None:
    for edge in resolved:
        consumed.add(edge.debit.transaction_id)
        consumed.add(edge.credit.transaction_id)
        for leg, other in ((edge.debit, edge.credit), (edge.credit, edge.debit)):
            if leg.is_bank:
                matches[leg.transaction_id] = TransferMatch(
                    related_transaction_id=other.transaction_id,
                    related_provider=other.provider,
                    related_currency=other.currency.upper(),
                    match_kind=edge.match_kind,
                    evidence=edge.evidence_for(leg),
                )


def _same_currency_edges(
    eligible: Sequence[TransferLeg], clue_by_id: dict[uuid.UUID, bool]
) -> list[_CandidateEdge]:
    debits_by_bucket: dict[tuple[str, Decimal], list[TransferLeg]] = {}
    credits_by_bucket: dict[tuple[str, Decimal], list[TransferLeg]] = {}
    for leg in eligible:
        cents = _exact_cents(abs(leg.amount))
        if cents is None:
            continue
        key = (leg.currency.upper(), cents)
        target = debits_by_bucket if leg.amount < 0 else credits_by_bucket
        target.setdefault(key, []).append(leg)

    edges: list[_CandidateEdge] = []
    for bucket_key, debits in debits_by_bucket.items():
        credits = credits_by_bucket.get(bucket_key, ())
        for debit in debits:
            debit_day = debit.ts.date()
            for credit in credits:
                lag = (credit.ts.date() - debit_day).days
                both_bank = debit.is_bank and credit.is_bank
                if (
                    debit.account_id == credit.account_id
                    or not (debit.is_bank or credit.is_bank)
                    or not _manual_links_compatible(debit, credit)
                    or not (SAME_CURRENCY_LAG_MIN_DAYS <= lag <= SAME_CURRENCY_LAG_MAX_DAYS)
                    or (
                        both_bank
                        and not (
                            clue_by_id[debit.transaction_id] or clue_by_id[credit.transaction_id]
                        )
                    )
                ):
                    continue
                edges.append(
                    _CandidateEdge(
                        debit=debit,
                        credit=credit,
                        lag_days=lag,
                        fx_error=Decimal(0),
                        match_kind="same_currency_bank" if both_bank else "bank_investment",
                    )
                )
    return edges


def _build_cross_currency_edge(
    debit: TransferLeg,
    credit: TransferLeg,
    lag: int,
    sorted_rates: Sequence[tuple[date, Decimal]],
    rate_dates: Sequence[date],
) -> _CandidateEdge | None:
    if debit.account_id == credit.account_id or not _manual_links_compatible(debit, credit):
        return None
    ecb_rate = _lookup_fx_rate(sorted_rates, rate_dates, max(debit.ts.date(), credit.ts.date()))
    if ecb_rate is None:
        return None
    debit_ccy = debit.currency.upper()
    eur_abs = abs(debit.amount) if debit_ccy == "EUR" else abs(credit.amount)
    dkk_abs = abs(credit.amount) if debit_ccy == "EUR" else abs(debit.amount)
    implied_rate = dkk_abs / eur_abs
    fx_error = abs(implied_rate - ecb_rate) / ecb_rate
    if fx_error > CROSS_CURRENCY_MAX_FX_DEVIATION:
        return None
    return _CandidateEdge(
        debit=debit,
        credit=credit,
        lag_days=lag,
        fx_error=fx_error,
        match_kind="cross_currency_fx",
        implied_rate=implied_rate,
        ecb_rate=ecb_rate,
    )


def _cross_currency_edges(
    eligible: Sequence[TransferLeg],
    clue_by_id: dict[uuid.UUID, bool],
    consumed: set[uuid.UUID],
    fx_rates: Sequence[tuple[date, Decimal]],
) -> list[_CandidateEdge]:
    sorted_rates = sorted(
        ((as_of, rate) for as_of, rate in fx_rates if rate > 0),
        key=lambda item: item[0],
    )
    if not sorted_rates:
        return []
    rate_dates = [as_of for as_of, _ in sorted_rates]

    remaining_debits: list[TransferLeg] = []
    credits_by_ccy: dict[str, list[tuple[date, TransferLeg]]] = {"EUR": [], "DKK": []}
    for leg in eligible:
        if leg.transaction_id in consumed or not leg.is_bank or not clue_by_id[leg.transaction_id]:
            continue
        if leg.amount < 0:
            remaining_debits.append(leg)
        else:
            credits_by_ccy[leg.currency.upper()].append((leg.ts.date(), leg))

    for credit_list in credits_by_ccy.values():
        credit_list.sort(key=lambda item: (item[0], str(item[1].transaction_id)))

    edges: list[_CandidateEdge] = []
    for debit in remaining_debits:
        credit_ccy = "DKK" if debit.currency.upper() == "EUR" else "EUR"
        debit_day = debit.ts.date()
        for credit_day, credit in credits_by_ccy[credit_ccy]:
            lag = (credit_day - debit_day).days
            if lag < CROSS_CURRENCY_LAG_MIN_DAYS:
                continue
            if lag > CROSS_CURRENCY_LAG_MAX_DAYS:
                break
            edge = _build_cross_currency_edge(debit, credit, lag, sorted_rates, rate_dates)
            if edge is not None:
                edges.append(edge)
    return edges


def match_transfer_pairs(
    legs: Sequence[TransferLeg],
    *,
    entity_names: Iterable[str] = (),
    fx_rates: Sequence[tuple[date, Decimal]] = (),
) -> dict[uuid.UUID, TransferMatch]:
    """Return resolved own-account transfer matches keyed by bank ``transaction_id``."""
    entity_tokens = _entity_tokens(entity_names)
    eligible = [leg for leg in legs if _is_eligible_leg(leg)]
    clue_by_id = {leg.transaction_id: _has_transfer_clue(leg, entity_tokens) for leg in eligible}

    matches: dict[uuid.UUID, TransferMatch] = {}
    consumed: set[uuid.UUID] = set()

    _record_matches(
        _resolve_balanced_components(_same_currency_edges(eligible, clue_by_id)),
        matches,
        consumed,
    )
    _record_matches(
        _resolve_balanced_components(
            _cross_currency_edges(eligible, clue_by_id, consumed, fx_rates)
        ),
        matches,
        consumed,
    )
    return matches


def detect_own_account_transfers(
    session: Session,
    *,
    replacing_transaction_ids: AbstractSet[uuid.UUID] = frozenset(),
) -> dict[uuid.UUID, TransferMatch]:
    """Load eligible transactions, entities, and ECB FX rates and resolve transfer pairs.

    ``replacing_transaction_ids`` lists rule-classified rows currently being
    replaced during fallback so they are treated as eligible rather than
    excluded by their outgoing rule provenance.
    """
    entity_names = list(session.scalars(select(m.Entity.name)))
    fx_rows = [
        (as_of, rate)
        for as_of, rate in session.execute(
            select(m.FxRate.as_of, m.FxRate.rate)
            .where(m.FxRate.base_ccy == "EUR", m.FxRate.quote_ccy == "DKK")
            .order_by(m.FxRate.as_of)
        )
    ]

    manual_links_by_tx: dict[uuid.UUID, set[uuid.UUID]] = {}
    for tx_id, related_id in session.execute(
        select(m.Link.transaction_id, m.Link.related_transaction_id)
        .join(m.Classification, m.Classification.transaction_id == m.Link.transaction_id)
        .where(m.Link.kind == "transfer", m.Classification.provenance == "manual")
    ):
        manual_links_by_tx.setdefault(tx_id, set()).add(related_id)

    rows = session.execute(
        select(
            m.SourceTransaction,
            m.Account.provider,
            m.Account.currency,
            m.Classification.provenance,
            m.Classification.treatment,
        )
        .join(m.Account, m.Account.id == m.SourceTransaction.account_id)
        .outerjoin(m.Classification, m.Classification.transaction_id == m.SourceTransaction.id)
        .where(m.Account.currency.in_(SUPPORTED_CURRENCIES))
    ).all()

    legs: list[TransferLeg] = []
    for tx, provider, currency, provenance, treatment in rows:
        if provenance == "manual" and treatment != "transfer":
            continue
        if (
            provenance == "rule"
            and treatment != "transfer"
            and tx.id not in replacing_transaction_ids
        ):
            continue
        is_bank = provider in BANK_PROVIDERS
        legs.append(
            TransferLeg(
                transaction_id=tx.id,
                account_id=tx.account_id,
                provider=provider,
                currency=currency,
                ts=tx.ts,
                amount=tx.amount,
                kind=tx.kind,
                counterparty=tx.counterparty,
                description=tx.description,
                merchant_category_code=tx.merchant_category_code,
                bank_transaction_code=tx.bank_transaction_code,
                bank_transaction_sub_code=tx.bank_transaction_sub_code,
                is_bank=is_bank,
                manual_transfer_links=frozenset(manual_links_by_tx.get(tx.id, ())),
            )
        )

    return match_transfer_pairs(legs, entity_names=entity_names, fx_rates=fx_rows)
