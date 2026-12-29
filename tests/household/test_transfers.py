"""Automatic own-account transfer detection tests on synthetic facts only."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from penge.api.connections.config import ConnectionsConfig
from penge.household import cli, defaults, service, transfers
from penge.household import models as m
from penge.household import schemas as s
from penge.household.transfers import TransferLeg, match_transfer_pairs

EMPTY_REF = defaults.ReferenceIndex()
ACCOUNT_A = uuid.uuid5(uuid.NAMESPACE_URL, "synthetic-transfer-account-a")
ACCOUNT_B = uuid.uuid5(uuid.NAMESPACE_URL, "synthetic-transfer-account-b")
ACCOUNT_C = uuid.uuid5(uuid.NAMESPACE_URL, "synthetic-transfer-account-c")
ACCOUNT_NORDNET = uuid.uuid5(uuid.NAMESPACE_URL, "synthetic-transfer-account-nordnet")


def _leg(
    *,
    account_id: uuid.UUID,
    provider: str = "gls",
    currency: str = "EUR",
    day: date = date(2026, 7, 10),
    amount: str = "-500.00",
    kind: str = "withdrawal",
    counterparty: str | None = None,
    description: str | None = None,
    merchant_category_code: str | None = None,
    bank_transaction_code: str | None = None,
    bank_transaction_sub_code: str | None = None,
    is_bank: bool = True,
    manual_transfer_links: frozenset[uuid.UUID] = frozenset(),
) -> TransferLeg:
    return TransferLeg(
        transaction_id=uuid.uuid4(),
        account_id=account_id,
        provider=provider,
        currency=currency,
        ts=datetime(day.year, day.month, day.day, 12, tzinfo=UTC),
        amount=Decimal(amount),
        kind=kind,
        counterparty=counterparty,
        description=description,
        merchant_category_code=merchant_category_code,
        bank_transaction_code=bank_transaction_code,
        bank_transaction_sub_code=bank_transaction_sub_code,
        is_bank=is_bank,
        manual_transfer_links=manual_transfer_links,
    )


# --------------------------------------------------------------------------- #
# Pure matcher: Tier 1 (same-currency bank <-> bank and bank <-> investment)
# --------------------------------------------------------------------------- #


def test_same_currency_bank_pair_matches_via_entity_name_or_keyword() -> None:
    debit = _leg(
        account_id=ACCOUNT_A,
        provider="gls",
        amount="-1250.00",
        counterparty="Synthetic Person Alpha",
        description="Haushaltsausgleich",
    )
    credit = _leg(
        account_id=ACCOUNT_B,
        provider="ebank",
        day=date(2026, 7, 11),
        amount="1250.00",
        kind="deposit",
        counterparty="Synthetic Person Beta",
        description="Gutschrift",
    )
    matches = match_transfer_pairs(
        [debit, credit], entity_names=["Synthetic Person Alpha", "Synthetic Person Beta"]
    )
    assert set(matches) == {debit.transaction_id, credit.transaction_id}
    assert matches[debit.transaction_id].related_transaction_id == credit.transaction_id
    assert matches[credit.transaction_id].related_transaction_id == debit.transaction_id
    assert matches[debit.transaction_id].match_kind == "same_currency_bank"
    assert "lag +1d" in matches[debit.transaction_id].evidence


def test_same_currency_bank_pair_matches_danish_transfer_keyword_and_minus_one_day_lag() -> None:
    debit = _leg(
        account_id=ACCOUNT_A,
        provider="lunar",
        currency="DKK",
        day=date(2026, 7, 11),
        amount="-4500.00",
        counterparty="Konto",
        description="Overførsel opsparing",
    )
    credit = _leg(
        account_id=ACCOUNT_B,
        provider="lunar",
        currency="DKK",
        day=date(2026, 7, 10),
        amount="4500.00",
        kind="deposit",
        counterparty="Konto",
        description="Modtaget",
    )
    matches = match_transfer_pairs([debit, credit])
    assert set(matches) == {debit.transaction_id, credit.transaction_id}
    assert "lag -1d" in matches[debit.transaction_id].evidence


def test_wise_multi_currency_legs_pair_with_ebank_and_lunar() -> None:
    """Wise EUR and DKK subaccounts pair with DE and DK banks via transfer_pair."""
    account_wise_eur = uuid.UUID("00000000-0000-0000-0000-000000000011")
    account_wise_dkk = uuid.UUID("00000000-0000-0000-0000-000000000012")
    ebank_out = _leg(
        account_id=ACCOUNT_A,
        provider="ebank",
        currency="EUR",
        day=date(2026, 10, 12),
        amount="-10000.00",
        counterparty="Wise Europe SA",
        description="Transfer",
    )
    wise_eur_in = _leg(
        account_id=account_wise_eur,
        provider="wise",
        currency="EUR",
        day=date(2026, 10, 12),
        amount="10000.00",
        kind="deposit",
        counterparty="Synthetic Person Alpha",
        description="Top up",
    )
    wise_dkk_out = _leg(
        account_id=account_wise_dkk,
        provider="wise",
        currency="DKK",
        day=date(2026, 10, 14),
        amount="-74500.00",
        counterparty="Synthetic Person Alpha",
        description="Transfer",
    )
    lunar_dkk_in = _leg(
        account_id=ACCOUNT_B,
        provider="lunar",
        currency="DKK",
        day=date(2026, 10, 14),
        amount="74500.00",
        kind="deposit",
        counterparty=None,
        description="Transfer Synthetic Person Alpha",
    )

    matches = match_transfer_pairs(
        [ebank_out, wise_eur_in, wise_dkk_out, lunar_dkk_in],
        entity_names=["Synthetic Person Alpha"],
    )
    assert matches[ebank_out.transaction_id].related_transaction_id == wise_eur_in.transaction_id
    assert matches[wise_eur_in.transaction_id].related_transaction_id == ebank_out.transaction_id
    assert (
        matches[wise_dkk_out.transaction_id].related_transaction_id == lunar_dkk_in.transaction_id
    )
    assert (
        matches[lunar_dkk_in.transaction_id].related_transaction_id == wise_dkk_out.transaction_id
    )


def test_same_currency_bank_pair_rejects_missing_clues_cards_paypal_and_non_transfer_codes() -> (
    None
):
    # No transfer clue -> coincidental equal amounts must NOT match.
    fee_debit = _leg(
        account_id=ACCOUNT_A,
        amount="-5.00",
        counterparty="Synthetic Bank",
        description="Kontofuehrung",
    )
    misc_credit = _leg(
        account_id=ACCOUNT_B,
        day=date(2026, 7, 14),
        amount="5.00",
        kind="deposit",
        counterparty="Synthetic Friend",
        description="Kaffee",
    )
    assert match_transfer_pairs([fee_debit, misc_credit], entity_names=["Alice Example"]) == {}

    # Card payment (MCC or card prefix) must never match.
    card_debit = _leg(
        account_id=ACCOUNT_A,
        amount="-50.00",
        counterparty="Alice Example",
        merchant_category_code="5411",
    )
    card_desc_debit = _leg(
        account_id=ACCOUNT_A,
        amount="-60.00",
        description="Kartenzahlung Alice Example",
    )
    # PayPal processor-only movement must never match.
    paypal_debit = _leg(
        account_id=ACCOUNT_A,
        amount="-70.00",
        counterparty="PayPal Europe S.a.r.l. et Cie S.C.A",
        description="Umbuchung",
    )
    # Salary or fee ISO bank code must never match.
    chrg_debit = _leg(
        account_id=ACCOUNT_A,
        amount="-80.00",
        counterparty="Alice Example",
        bank_transaction_sub_code="CHRG",
    )
    matching_credits = [
        _leg(
            account_id=ACCOUNT_B,
            provider="ebank",
            amount=amt,
            kind="deposit",
            counterparty="Alice Example",
            description="Umbuchung",
        )
        for amt in ("50.00", "60.00", "70.00", "80.00")
    ]
    assert (
        match_transfer_pairs(
            [card_debit, card_desc_debit, paypal_debit, chrg_debit, *matching_credits],
            entity_names=["Alice Example"],
        )
        == {}
    )


def test_bank_to_nordnet_cash_transfer_matches_but_securities_trades_do_not() -> None:
    bank_debit = _leg(
        account_id=ACCOUNT_A,
        provider="lunar",
        currency="DKK",
        day=date(2026, 7, 10),
        amount="-10000.00",
        counterparty="Nordnet",
    )
    nordnet_deposit = _leg(
        account_id=ACCOUNT_NORDNET,
        provider="nordnet",
        currency="DKK",
        day=date(2026, 7, 9),
        amount="10000.00",
        kind="deposit",
        is_bank=False,
    )
    bank_other = _leg(
        account_id=ACCOUNT_A,
        provider="lunar",
        currency="DKK",
        day=date(2026, 7, 15),
        amount="-2500.00",
        counterparty="Synthetic Store",
    )
    nordnet_buy = _leg(
        account_id=ACCOUNT_NORDNET,
        provider="nordnet",
        currency="DKK",
        day=date(2026, 7, 15),
        amount="2500.00",
        kind="buy",
        is_bank=False,
    )

    matches = match_transfer_pairs([bank_debit, nordnet_deposit, bank_other, nordnet_buy])
    assert set(matches) == {bank_debit.transaction_id}
    assert (
        matches[bank_debit.transaction_id].related_transaction_id == nordnet_deposit.transaction_id
    )
    assert matches[bank_debit.transaction_id].match_kind == "bank_investment"
    assert bank_other.transaction_id not in matches


# --------------------------------------------------------------------------- #
# Pure matcher: Tier 2 (cross-currency EUR <-> DKK via ECB FX)
# --------------------------------------------------------------------------- #


def test_cross_currency_eur_dkk_pair_matches_within_three_percent_of_ecb_rate() -> None:
    debit = _leg(
        account_id=ACCOUNT_A,
        provider="ebank",
        currency="EUR",
        day=date(2026, 7, 10),
        amount="-3500.00",
        counterparty="Wise Europe",
        description="Transfer to DK",
    )
    credit = _leg(
        account_id=ACCOUNT_B,
        provider="lunar",
        currency="DKK",
        day=date(2026, 7, 14),
        amount="25999.15",
        kind="deposit",
        counterparty="Alice Example",
        description="Overførsel fra Wise",
    )
    fx_rates = [(date(2026, 7, 10), Decimal("7.4629"))]
    matches = match_transfer_pairs(
        [debit, credit], entity_names=["Alice Example"], fx_rates=fx_rates
    )
    assert set(matches) == {debit.transaction_id, credit.transaction_id}
    assert matches[debit.transaction_id].match_kind == "cross_currency_fx"
    assert "ECB 7.4629" in matches[debit.transaction_id].evidence


def test_cross_currency_requires_clues_on_both_legs_and_fx_tolerance() -> None:
    fx_rates = [(date(2026, 7, 10), Decimal("7.4600"))]
    # Only one leg has a transfer clue -> rejected.
    debit_clue = _leg(
        account_id=ACCOUNT_A,
        provider="ebank",
        currency="EUR",
        amount="-500.00",
        counterparty="Wise Europe",
    )
    credit_no_clue = _leg(
        account_id=ACCOUNT_B,
        provider="lunar",
        currency="DKK",
        amount="3725.00",
        kind="deposit",
        counterparty="Synthetic Vendor",
        description="Refund",
    )
    assert match_transfer_pairs([debit_clue, credit_no_clue], fx_rates=fx_rates) == {}

    # Deviation > 3% -> rejected even with clues on both legs.
    credit_far = _leg(
        account_id=ACCOUNT_B,
        provider="lunar",
        currency="DKK",
        amount="3500.00",
        kind="deposit",
        counterparty="Wise",
        description="Overførsel",
    )
    assert match_transfer_pairs([debit_clue, credit_far], fx_rates=fx_rates) == {}


# --------------------------------------------------------------------------- #
# Bipartite graph resolution: ambiguity rejection, multi-hop, balanced 2x2
# --------------------------------------------------------------------------- #


def test_unbalanced_ambiguous_component_is_rejected() -> None:
    debit_1 = _leg(account_id=ACCOUNT_A, amount="-500.00", description="Umbuchung 1")
    debit_2 = _leg(account_id=ACCOUNT_A, amount="-500.00", description="Umbuchung 2")
    credit = _leg(
        account_id=ACCOUNT_B,
        provider="ebank",
        amount="500.00",
        kind="deposit",
        description="Umbuchung",
    )
    assert match_transfer_pairs([debit_1, debit_2, credit]) == {}


def test_multi_hop_same_day_chain_resolves_uniquely() -> None:
    # A (-1000) -> B (+1000, -1000) -> C (+1000) on the same day.
    a_out = _leg(account_id=ACCOUNT_A, provider="ebank", amount="-1000.00", description="Umbuchung")
    b_in = _leg(
        account_id=ACCOUNT_B,
        provider="gls",
        amount="1000.00",
        kind="deposit",
        description="Umbuchung",
    )
    b_out = _leg(account_id=ACCOUNT_B, provider="gls", amount="-1000.00", description="Umbuchung")
    c_in = _leg(
        account_id=ACCOUNT_C,
        provider="gls",
        amount="1000.00",
        kind="deposit",
        description="Umbuchung",
    )
    matches = match_transfer_pairs([a_out, b_in, b_out, c_in])
    assert matches[a_out.transaction_id].related_transaction_id == b_in.transaction_id
    assert matches[b_in.transaction_id].related_transaction_id == a_out.transaction_id
    assert matches[b_out.transaction_id].related_transaction_id == c_in.transaction_id
    assert matches[c_in.transaction_id].related_transaction_id == b_out.transaction_id


def test_balanced_two_by_two_cross_currency_component_resolves_deterministically() -> None:
    d1 = _leg(
        account_id=ACCOUNT_A,
        provider="ebank",
        currency="EUR",
        day=date(2026, 7, 10),
        amount="-30000.00",
        counterparty="Wise",
    )
    d2 = _leg(
        account_id=ACCOUNT_A,
        provider="ebank",
        currency="EUR",
        day=date(2026, 7, 14),
        amount="-30000.00",
        counterparty="Wise",
    )
    c1 = _leg(
        account_id=ACCOUNT_B,
        provider="lunar",
        currency="DKK",
        day=date(2026, 7, 14),
        amount="223122.32",
        kind="deposit",
        counterparty="Wise",
    )
    c2 = _leg(
        account_id=ACCOUNT_B,
        provider="lunar",
        currency="DKK",
        day=date(2026, 7, 14),
        amount="222962.92",
        kind="deposit",
        counterparty="Wise",
    )
    fx_rates = [(date(2026, 7, 10), Decimal("7.4629"))]
    matches = match_transfer_pairs([d1, d2, c1, c2], fx_rates=fx_rates)
    assert set(matches) == {
        d1.transaction_id,
        d2.transaction_id,
        c1.transaction_id,
        c2.transaction_id,
    }
    assert {
        matches[d1.transaction_id].related_transaction_id,
        matches[d2.transaction_id].related_transaction_id,
    } == {
        c1.transaction_id,
        c2.transaction_id,
    }


# --------------------------------------------------------------------------- #
# Service & CLI integration (SQLite)
# --------------------------------------------------------------------------- #


def _seed_categories(session: Session) -> dict[str, uuid.UUID]:
    ids: dict[str, uuid.UUID] = {}
    entries: tuple[tuple[s.CategoryKind, str], ...] = (
        ("expense", "Shopping"),
        ("expense", "Housing"),
        ("income", "Salary"),
    )
    for kind, name in entries:
        cid = defaults.root_category_id(kind, name)
        session.add(m.Category(id=cid, name=name, kind=kind))
        ids[name] = cid
    session.flush()
    return ids


def test_backfill_persists_linked_transfers_and_is_idempotent(
    engine: Engine, tmp_path: Path
) -> None:
    with Session(engine) as session, session.begin():
        _seed_categories(session)
        session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Alice"))
        session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
        session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))
        session.add(m.Account(id=ACCOUNT_C, provider="lunar", currency="DKK"))
        session.add(m.Account(id=ACCOUNT_NORDNET, provider="nordnet", currency="DKK"))
        session.add(
            m.FxRate(
                as_of=date(2026, 7, 10), base_ccy="EUR", quote_ccy="DKK", rate=Decimal("7.4600")
            )
        )
        tx_out = uuid.uuid4()
        tx_in = uuid.uuid4()
        tx_lunar = uuid.uuid4()
        tx_nordnet = uuid.uuid4()
        session.add_all(
            [
                m.SourceTransaction(
                    id=tx_out,
                    account_id=ACCOUNT_A,
                    ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
                    amount=Decimal("-800.00"),
                    kind="withdrawal",
                    counterparty="Synthetic Alice",
                    description="Umbuchung",
                ),
                m.SourceTransaction(
                    id=tx_in,
                    account_id=ACCOUNT_B,
                    ts=datetime(2026, 7, 10, 14, tzinfo=UTC),
                    amount=Decimal("800.00"),
                    kind="deposit",
                    counterparty="Synthetic Alice",
                    description="Umbuchung",
                ),
                m.SourceTransaction(
                    id=tx_lunar,
                    account_id=ACCOUNT_C,
                    ts=datetime(2026, 7, 12, 10, tzinfo=UTC),
                    amount=Decimal("-5000.00"),
                    kind="withdrawal",
                    counterparty="Nordnet",
                    description="Overførsel",
                ),
                m.SourceTransaction(
                    id=tx_nordnet,
                    account_id=ACCOUNT_NORDNET,
                    ts=datetime(2026, 7, 12, 11, tzinfo=UTC),
                    amount=Decimal("5000.00"),
                    kind="deposit",
                    counterparty="Lunar",
                ),
            ]
        )

    config = ConnectionsConfig(
        enabled=True, redirect_url="https://penge.example.test/", refresh_state_dir=tmp_path
    )
    dry = cli.run(engine, dry_run=True, config=config)
    assert (dry.status, dry.written, dry.defaults_by_source) == ("ok", 3, {"transfer_pair": 3})

    applied = cli.run(engine, dry_run=False, config=config)
    assert (applied.status, applied.written, applied.defaults_by_source) == (
        "ok",
        3,
        {"transfer_pair": 3},
    )

    again = cli.run(engine, dry_run=False, config=config)
    assert again.written == 0

    with Session(engine) as session:
        out_cls = service.classification_out(
            session, service.require(session, m.Classification, tx_out)
        )
        in_cls = service.classification_out(
            session, service.require(session, m.Classification, tx_in)
        )
        lunar_cls = service.classification_out(
            session, service.require(session, m.Classification, tx_lunar)
        )
        assert out_cls.treatment == "transfer" and out_cls.default_source == "transfer_pair"
        assert out_cls.allocations == []
        assert out_cls.links == [
            s.ReconciliationLink(related_transaction_id=tx_in, kind="transfer")
        ]
        assert in_cls.links == [
            s.ReconciliationLink(related_transaction_id=tx_out, kind="transfer")
        ]
        assert lunar_cls.links == [
            s.ReconciliationLink(related_transaction_id=tx_nordnet, kind="transfer")
        ]
        assert session.get(m.Classification, tx_nordnet) is None


def test_on_bank_sync_pairs_existing_partner_leg_and_manual_override_unlinks_partner(
    session: Session,
) -> None:
    categories = _seed_categories(session)
    session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Bob"))
    session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))

    tx_first = uuid.uuid4()
    session.add(
        m.SourceTransaction(
            id=tx_first,
            account_id=ACCOUNT_A,
            ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
            amount=Decimal("-300.00"),
            kind="withdrawal",
            counterparty="Synthetic Bob",
            description="Umbuchung",
        )
    )
    session.flush()

    # First leg arrives alone -> stays unclassified.
    assert (
        service.on_bank_sync(session, inserted_ids=[tx_first], changed_ids=[], reference=EMPTY_REF)
        == 0
    )
    assert session.get(m.Classification, tx_first) is None

    # Second leg arrives later -> BOTH legs become transfer + linked immediately.
    tx_second = uuid.uuid4()
    session.add(
        m.SourceTransaction(
            id=tx_second,
            account_id=ACCOUNT_B,
            ts=datetime(2026, 7, 11, 10, tzinfo=UTC),
            amount=Decimal("300.00"),
            kind="deposit",
            counterparty="Synthetic Bob",
            description="Umbuchung",
        )
    )
    session.flush()
    writes = service.on_bank_sync(
        session, inserted_ids=[tx_second], changed_ids=[], reference=EMPTY_REF
    )
    assert writes == 2
    first_cls = service.classification_out(
        session, service.require(session, m.Classification, tx_first)
    )
    second_cls = service.classification_out(
        session, service.require(session, m.Classification, tx_second)
    )
    assert first_cls.treatment == "transfer" and first_cls.default_source == "transfer_pair"
    assert second_cls.treatment == "transfer" and second_cls.default_source == "transfer_pair"
    assert first_cls.links == [
        s.ReconciliationLink(related_transaction_id=tx_second, kind="transfer")
    ]

    # Manual override of first leg to expense immediately clears the partner's
    # dangling transfer_pair default.
    service.save_classification(
        session,
        tx_first,
        s.ClassificationWrite(
            expected_revision=first_cls.revision,
            treatment="expense",
            allocations=[s.Split(category_id=categories["Shopping"], amount=Decimal("-300.00"))],
            links=[],
            explanation="Manual override: not an own transfer",
        ),
    )
    assert session.get(m.Classification, tx_second) is None
    assert session.scalars(select(m.Link).where(m.Link.transaction_id == tx_second)).all() == []


def test_manual_non_transfer_is_protected_and_never_pairs_partner(session: Session) -> None:
    categories = _seed_categories(session)
    session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Carol"))
    session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))

    tx_out = uuid.uuid4()
    tx_in = uuid.uuid4()
    session.add_all(
        [
            m.SourceTransaction(
                id=tx_out,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
                amount=Decimal("-400.00"),
                kind="withdrawal",
                counterparty="Synthetic Carol",
                description="Umbuchung",
            ),
            m.SourceTransaction(
                id=tx_in,
                account_id=ACCOUNT_B,
                ts=datetime(2026, 7, 10, 12, tzinfo=UTC),
                amount=Decimal("400.00"),
                kind="deposit",
                counterparty="Synthetic Carol",
                description="Umbuchung",
            ),
        ]
    )
    session.flush()
    service.save_classification(
        session,
        tx_out,
        s.ClassificationWrite(
            expected_revision=0,
            treatment="expense",
            allocations=[s.Split(category_id=categories["Housing"], amount=Decimal("-400.00"))],
            explanation="Manual housing expense",
        ),
    )

    assert service.apply_default(session, tx_out, EMPTY_REF) is False
    assert service.apply_default(session, tx_in, EMPTY_REF) is False
    assert session.get(m.Classification, tx_in) is None


def test_on_bank_sync_clears_partner_when_changed_leg_breaks_pair(session: Session) -> None:
    _seed_categories(session)
    session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Dana"))
    session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))

    tx_out = uuid.uuid4()
    tx_in = uuid.uuid4()
    session.add_all(
        [
            m.SourceTransaction(
                id=tx_out,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
                amount=Decimal("-250.00"),
                kind="withdrawal",
                counterparty="Synthetic Dana",
            ),
            m.SourceTransaction(
                id=tx_in,
                account_id=ACCOUNT_B,
                ts=datetime(2026, 7, 10, 11, tzinfo=UTC),
                amount=Decimal("250.00"),
                kind="deposit",
                counterparty="Synthetic Dana",
            ),
        ]
    )
    session.flush()
    assert (
        service.on_bank_sync(
            session, inserted_ids=[tx_out, tx_in], changed_ids=[], reference=EMPTY_REF
        )
        == 2
    )

    # Source amount on tx_in drifts -> pair breaks -> BOTH legs clear cleanly.
    tx_in_row = session.get(m.SourceTransaction, tx_in)
    assert tx_in_row is not None
    tx_in_row.amount = Decimal("255.00")
    session.flush()
    writes = service.on_bank_sync(
        session, inserted_ids=[], changed_ids=[tx_in], reference=EMPTY_REF
    )
    assert writes == 2
    assert session.get(m.Classification, tx_in) is None
    assert session.get(m.Classification, tx_out) is None


# --------------------------------------------------------------------------- #
# Regression tests for edge cases (rules, link edits, unbalanced sync, batches)
# --------------------------------------------------------------------------- #


def _activate_expense_rule(
    session: Session, account_id: uuid.UUID, counterparty: str, category_id: uuid.UUID
) -> m.Rule:
    for day in (1, 2):
        tx_id = uuid.uuid4()
        session.add(
            m.SourceTransaction(
                id=tx_id,
                account_id=account_id,
                ts=datetime(2026, 6, day, 12, tzinfo=UTC),
                amount=Decimal("-15.00"),
                kind="withdrawal",
                counterparty=counterparty,
            )
        )
        session.flush()
        service.save_classification(
            session,
            tx_id,
            s.ClassificationWrite(
                expected_revision=0,
                treatment="expense",
                allocations=[s.Split(category_id=category_id, amount=Decimal("-15.00"))],
                explanation="Manual training correction",
            ),
        )
    rule = service.counterparty_rule(session, "gls", service.normalize_label(counterparty))
    assert rule is not None and rule.state == "active"
    return rule


def test_active_rule_runs_before_transfer_matching_in_sync_and_backfill(
    session: Session,
) -> None:
    categories = _seed_categories(session)
    session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Erin"))
    session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))
    session.flush()
    _activate_expense_rule(session, ACCOUNT_A, "Synthetic Erin", categories["Shopping"])

    # Sync: debit matches active expense rule -> credit must NOT become transfer_pair.
    sync_debit = uuid.uuid4()
    sync_credit = uuid.uuid4()
    session.add_all(
        [
            m.SourceTransaction(
                id=sync_debit,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
                amount=Decimal("-200.00"),
                kind="withdrawal",
                counterparty="Synthetic Erin",
                description="Umbuchung",
            ),
            m.SourceTransaction(
                id=sync_credit,
                account_id=ACCOUNT_B,
                ts=datetime(2026, 7, 10, 12, tzinfo=UTC),
                amount=Decimal("200.00"),
                kind="deposit",
                counterparty="Synthetic Erin",
                description="Umbuchung",
            ),
        ]
    )
    session.flush()
    service.on_bank_sync(
        session, inserted_ids=[sync_debit, sync_credit], changed_ids=[], reference=EMPTY_REF
    )
    debit_cls = service.require(session, m.Classification, sync_debit)
    assert debit_cls.provenance == "rule" and debit_cls.treatment == "expense"
    assert session.get(m.Classification, sync_credit) is None

    # Backfill: same guarantee when targets arrive prior to backfill.
    bf_debit = uuid.uuid4()
    bf_credit = uuid.uuid4()
    session.add_all(
        [
            m.SourceTransaction(
                id=bf_debit,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 20, 10, tzinfo=UTC),
                amount=Decimal("-300.00"),
                kind="withdrawal",
                counterparty="Synthetic Erin",
                description="Umbuchung",
            ),
            m.SourceTransaction(
                id=bf_credit,
                account_id=ACCOUNT_B,
                ts=datetime(2026, 7, 20, 12, tzinfo=UTC),
                amount=Decimal("300.00"),
                kind="deposit",
                counterparty="Synthetic Erin",
                description="Umbuchung",
            ),
        ]
    )
    session.flush()
    cli.backfill(session)
    bf_debit_cls = service.require(session, m.Classification, bf_debit)
    assert bf_debit_cls.provenance == "rule" and bf_debit_cls.treatment == "expense"
    assert session.get(m.Classification, bf_credit) is None


def test_manual_transfer_link_edit_reconciles_old_default_partner(session: Session) -> None:
    _seed_categories(session)
    session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Finn"))
    session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_C, provider="lunar", currency="EUR"))

    tx_a = uuid.uuid4()
    tx_b = uuid.uuid4()
    tx_c = uuid.uuid4()
    session.add_all(
        [
            m.SourceTransaction(
                id=tx_a,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
                amount=Decimal("-500.00"),
                kind="withdrawal",
                counterparty="Synthetic Finn",
            ),
            m.SourceTransaction(
                id=tx_b,
                account_id=ACCOUNT_B,
                ts=datetime(2026, 7, 10, 12, tzinfo=UTC),
                amount=Decimal("500.00"),
                kind="deposit",
                counterparty="Synthetic Finn",
            ),
            m.SourceTransaction(
                id=tx_c,
                account_id=ACCOUNT_C,
                ts=datetime(2026, 7, 25, 12, tzinfo=UTC),
                amount=Decimal("500.00"),
                kind="deposit",
                counterparty="Synthetic Finn",
            ),
        ]
    )
    session.flush()
    assert (
        service.on_bank_sync(
            session, inserted_ids=[tx_a, tx_b, tx_c], changed_ids=[], reference=EMPTY_REF
        )
        == 2
    )
    cls_a = service.require(session, m.Classification, tx_a)
    assert service.require(session, m.Classification, tx_b).default_source == "transfer_pair"

    # Manual save keeps treatment='transfer' on A but retargets its link from B to C.
    service.save_classification(
        session,
        tx_a,
        s.ClassificationWrite(
            expected_revision=cls_a.revision,
            treatment="transfer",
            links=[s.ReconciliationLink(related_transaction_id=tx_c, kind="transfer")],
            explanation="Manual link to account C",
        ),
    )
    assert session.get(m.Classification, tx_b) is None


def test_inserting_third_leg_unbalancing_pair_clears_stale_transfer_defaults(
    session: Session,
) -> None:
    _seed_categories(session)
    session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Gwen"))
    session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))

    tx_d1 = uuid.uuid4()
    tx_c1 = uuid.uuid4()
    session.add_all(
        [
            m.SourceTransaction(
                id=tx_d1,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
                amount=Decimal("-500.00"),
                kind="withdrawal",
                counterparty="Synthetic Gwen",
            ),
            m.SourceTransaction(
                id=tx_c1,
                account_id=ACCOUNT_B,
                ts=datetime(2026, 7, 10, 12, tzinfo=UTC),
                amount=Decimal("500.00"),
                kind="deposit",
                counterparty="Synthetic Gwen",
            ),
        ]
    )
    session.flush()
    assert (
        service.on_bank_sync(
            session, inserted_ids=[tx_d1, tx_c1], changed_ids=[], reference=EMPTY_REF
        )
        == 2
    )

    # A second -500 debit arrives -> component becomes 2x1 unbalanced -> both stale defaults clear.
    tx_d2 = uuid.uuid4()
    session.add(
        m.SourceTransaction(
            id=tx_d2,
            account_id=ACCOUNT_A,
            ts=datetime(2026, 7, 11, 10, tzinfo=UTC),
            amount=Decimal("-500.00"),
            kind="withdrawal",
            counterparty="Synthetic Gwen",
        )
    )
    session.flush()
    service.on_bank_sync(session, inserted_ids=[tx_d2], changed_ids=[], reference=EMPTY_REF)
    assert session.get(m.Classification, tx_d1) is None
    assert session.get(m.Classification, tx_c1) is None
    assert session.get(m.Classification, tx_d2) is None


def test_bulk_save_corrections_overrides_both_transfer_legs_without_revision_conflict(
    session: Session,
) -> None:
    categories = _seed_categories(session)
    session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Hugo"))
    session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))

    tx_out = uuid.uuid4()
    tx_in = uuid.uuid4()
    session.add_all(
        [
            m.SourceTransaction(
                id=tx_out,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
                amount=Decimal("-600.00"),
                kind="withdrawal",
                counterparty="Synthetic Hugo",
            ),
            m.SourceTransaction(
                id=tx_in,
                account_id=ACCOUNT_B,
                ts=datetime(2026, 7, 10, 12, tzinfo=UTC),
                amount=Decimal("600.00"),
                kind="deposit",
                counterparty="Synthetic Hugo",
            ),
        ]
    )
    session.flush()
    service.on_bank_sync(session, inserted_ids=[tx_out, tx_in], changed_ids=[], reference=EMPTY_REF)
    rev_out = service.require(session, m.Classification, tx_out).revision
    rev_in = service.require(session, m.Classification, tx_in).revision

    saved = service.save_corrections(
        session,
        [
            s.TransactionCorrection(
                transaction_id=tx_out,
                classification=s.ClassificationWrite(
                    expected_revision=rev_out,
                    treatment="expense",
                    allocations=[
                        s.Split(category_id=categories["Shopping"], amount=Decimal("-600.00"))
                    ],
                    explanation="Batch override debit",
                ),
            ),
            s.TransactionCorrection(
                transaction_id=tx_in,
                classification=s.ClassificationWrite(
                    expected_revision=rev_in,
                    treatment="income",
                    allocations=[
                        s.Split(category_id=categories["Salary"], amount=Decimal("600.00"))
                    ],
                    explanation="Batch override credit",
                ),
            ),
        ],
    )
    assert saved == 2
    assert service.require(session, m.Classification, tx_out).treatment == "expense"
    assert service.require(session, m.Classification, tx_in).treatment == "income"


def test_disabling_learned_rule_resolves_transfer_pair_and_partner_in_one_pass(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    categories = _seed_categories(session)
    session.add(m.Entity(id=uuid.uuid4(), name="Synthetic Ida"))
    session.add(m.Account(id=ACCOUNT_A, provider="gls", currency="EUR"))
    session.add(m.Account(id=ACCOUNT_B, provider="ebank", currency="EUR"))
    session.flush()
    rule = _activate_expense_rule(session, ACCOUNT_A, "Synthetic Ida", categories["Shopping"])

    tx_out = uuid.uuid4()
    tx_in = uuid.uuid4()
    tx_extra = uuid.uuid4()
    session.add_all(
        [
            m.SourceTransaction(
                id=tx_out,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 10, 10, tzinfo=UTC),
                amount=Decimal("-700.00"),
                kind="withdrawal",
                counterparty="Synthetic Ida",
            ),
            m.SourceTransaction(
                id=tx_in,
                account_id=ACCOUNT_B,
                ts=datetime(2026, 7, 10, 12, tzinfo=UTC),
                amount=Decimal("700.00"),
                kind="deposit",
                counterparty="Synthetic Ida",
            ),
            m.SourceTransaction(
                id=tx_extra,
                account_id=ACCOUNT_A,
                ts=datetime(2026, 7, 15, 10, tzinfo=UTC),
                amount=Decimal("-25.00"),
                kind="withdrawal",
                counterparty="Synthetic Ida",
            ),
        ]
    )
    session.flush()
    service.on_bank_sync(
        session, inserted_ids=[tx_out, tx_in, tx_extra], changed_ids=[], reference=EMPTY_REF
    )
    assert service.require(session, m.Classification, tx_out).provenance == "rule"
    assert session.get(m.Classification, tx_in) is None

    detect_calls = 0
    original_detect = transfers.detect_own_account_transfers

    def counting_detect(
        db_session: Session, **kwargs: object
    ) -> dict[uuid.UUID, transfers.TransferMatch]:
        nonlocal detect_calls
        detect_calls += 1
        return original_detect(db_session, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(transfers, "detect_own_account_transfers", counting_detect)
    service.control_rule(
        session,
        rule.id,
        s.RuleControl(expected_version=rule.version, disabled=True),
    )

    assert detect_calls == 1
    out_cls = service.classification_out(
        session, service.require(session, m.Classification, tx_out)
    )
    in_cls = service.classification_out(session, service.require(session, m.Classification, tx_in))
    assert (out_cls.treatment, out_cls.default_source) == ("transfer", "transfer_pair")
    assert (in_cls.treatment, in_cls.default_source) == ("transfer", "transfer_pair")
    assert out_cls.links == [s.ReconciliationLink(related_transaction_id=tx_in, kind="transfer")]
    assert in_cls.links == [s.ReconciliationLink(related_transaction_id=tx_out, kind="transfer")]
    assert session.get(m.Classification, tx_extra) is None
