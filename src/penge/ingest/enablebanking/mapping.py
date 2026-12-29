"""Pure mapping helpers: Enable Banking models → canonical row dicts.

Kept free of SQLAlchemy / DB concerns so they can be unit-tested
without a database.
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from penge.ingest.enablebanking.models import BalancesResponse, Transaction


# Preference order for picking "the" account balance to record as
# today's snapshot. ISO 20022 codes; CLBD = ClosingBooked,
# ITBD = InterimBooked (in-day booked), CLAV = ClosingAvailable,
# ITAV = InterimAvailable (e.g. Wise), XPCD = Expected.
_BALANCE_PREFERENCE: tuple[str, ...] = ("CLBD", "ITBD", "CLAV", "ITAV", "XPCD")

_MCC = re.compile(r"\d{4}")
_MAX_BANK_CODE_LENGTH = 100


def signed_amount(t: Transaction) -> Decimal:
    """Return the transaction amount with the correct sign.

    Enable Banking always reports ``transaction_amount.amount`` as a
    positive Decimal; the direction lives in
    ``credit_debit_indicator`` (CRDT = money in, DBIT = money out).
    """
    raw = t.transaction_amount.amount
    if t.credit_debit_indicator == "DBIT":
        return -abs(raw)
    return abs(raw)


def transaction_kind(t: Transaction) -> str:
    """Map Enable Banking semantics to a canonical ``transaction.kind``.

    PSD2 doesn't carry semantic categories, so we stick to the
    lowest-common-denominator: CRDT = ``deposit``, DBIT =
    ``withdrawal``. Downstream rules / dbt models can reclassify based
    on counterparty patterns.
    """
    return "deposit" if t.credit_debit_indicator == "CRDT" else "withdrawal"


def external_id(t: Transaction) -> str | None:
    """Stable per-account dedup key.

    ``entry_reference`` is documented as immutable across PSU
    authentication sessions, so it's the right primary key. We fall
    back to ``transaction_id`` only when ``entry_reference`` is
    missing — which the spec allows but is rare for booked rows.
    """
    return t.entry_reference or t.transaction_id


def _description(t: Transaction) -> str | None:
    if not t.remittance_information:
        return t.note
    joined = " ".join(s.strip() for s in t.remittance_information if s and s.strip())
    return joined or t.note


def _counterparty(t: Transaction) -> str | None:
    if t.credit_debit_indicator == "CRDT" and t.debtor and t.debtor.name:
        return t.debtor.name
    if t.credit_debit_indicator == "DBIT" and t.creditor and t.creditor.name:
        return t.creditor.name
    return None


def _merchant_category_code(t: Transaction) -> str | None:
    """ISO 18245 code as a categorization signal; malformed values are dropped."""
    code = (t.merchant_category_code or "").strip()
    return code if _MCC.fullmatch(code) else None


def _bank_code(value: str | None) -> str | None:
    """Bank transaction (sub)code as a categorization signal, never an identifier."""
    code = (value or "").strip()
    return code if 0 < len(code) <= _MAX_BANK_CODE_LENGTH else None


def transaction_to_row(
    t: Transaction,
    *,
    account_id: str,
    instrument_id: str,
) -> dict[str, object]:
    """Build a row dict ready for ``transaction`` upsert.

    ``ts`` is the booking date promoted to UTC midnight — PSD2
    transactions don't carry intra-day timestamps. ``value_date`` is
    preserved separately when present.
    """
    booking = t.booking_date or t.value_date or t.transaction_date
    if booking is None:
        raise ValueError("transaction has neither booking_date, value_date, nor transaction_date")
    ts = datetime.combine(booking, datetime.min.time(), tzinfo=UTC)
    amount = signed_amount(t)
    return {
        "account_id": account_id,
        "instrument_id": instrument_id,
        "ts": ts,
        "value_date": t.value_date,
        "kind": transaction_kind(t),
        "quantity": Decimal("1"),
        "price": amount,
        "amount": amount,
        "fee": Decimal("0"),
        "tax": Decimal("0"),
        "fx_rate": None,
        "counterparty": _counterparty(t),
        "description": _description(t),
        "external_id": external_id(t),
        "merchant_category_code": _merchant_category_code(t),
        "bank_transaction_code": _bank_code(
            t.bank_transaction_code.code if t.bank_transaction_code else None
        ),
        "bank_transaction_sub_code": _bank_code(
            t.bank_transaction_code.sub_code if t.bank_transaction_code else None
        ),
    }


def balance_to_market_value(
    balances: BalancesResponse,
    *,
    fallback_date: date | None = None,
) -> tuple[Decimal, date] | None:
    """Pick the most authoritative booked balance, if any.

    Returns ``(amount, valuation_date)`` or ``None`` when no usable
    booked balance is present.

    The valuation date is the balance's ``reference_date`` (or the date
    part of ``last_change_date_time`` when only that is present). Several
    ASPSPs reachable through Enable Banking — GLS, Evangelische Bank and
    Lunar among them — return booked balances with *neither* field set.
    The ``/balances`` endpoint always reports the account's *current*
    balance, so when ``fallback_date`` is supplied it is used as the
    valuation date for such dateless balances (callers pass today's date;
    see the loader). When ``fallback_date`` is ``None`` the historical
    behaviour is preserved and a dateless balance yields ``None`` rather
    than a synthesised date.

    Args:
        balances: The parsed ``/balances`` response.
        fallback_date: Valuation date to stamp on a booked balance that
            carries no reference date of its own. ``None`` disables the
            fallback (dateless balances are dropped).
    """
    by_type: dict[str, tuple[Decimal, date | None]] = {}
    for b in balances.balances:
        if b.balance_type in by_type:
            continue
        ref = b.reference_date or (
            b.last_change_date_time.date() if b.last_change_date_time else None
        )
        by_type[b.balance_type] = (b.balance_amount.amount, ref)

    for preferred in _BALANCE_PREFERENCE:
        if preferred in by_type:
            amount, ref = by_type[preferred]
            if ref is None:
                # No stable valuation date in the payload. The balances
                # endpoint returns the current balance, so fall back to
                # the caller-supplied valuation date (today) when given;
                # otherwise refuse to synthesise one.
                if fallback_date is None:
                    return None
                return amount, fallback_date
            return amount, ref
    return None
