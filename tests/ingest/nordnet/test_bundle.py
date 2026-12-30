"""Unit tests for Nordnet JSON bundle parsing, sanitization, and exporter helpers."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from penge.ingest.nordnet.__main__ import main as nordnet_cli_main
from penge.ingest.nordnet.bundle import (
    NORDNET_BUNDLE_SCHEMA,
    is_nordnet_bundle_bytes,
    parse_nordnet_bundle,
    parse_nordnet_bundle_data,
)
from penge.ingest.nordnet.exporter import (
    build_bundle_from_nordnet_api_responses,
    render_browser_export_snippet,
)

# Synthetic ISO-6166 valid ISINs (never real holdings data).
_ISIN_A = "IE00B4L5Y983"
_ISIN_B = "DK0010244508"


def _sample_bundle_dict() -> dict[str, object]:
    return {
        "schema": NORDNET_BUNDLE_SCHEMA,
        "exported_at": "2026-12-30T10:00:00Z",
        "as_of": "2026-12-30",
        "transactions": [
            {
                "nordnet_id": "900001",
                "bookkeeping_date": "2026-12-15",
                "trade_date": "2026-12-15",
                "value_date": "2026-12-17",
                "account_number": "99999990",
                "nordnet_type": "KØBT",
                "canonical_kind": "buy",
                "instrument_name": "Synthetic World ETF",
                "isin": _ISIN_A,
                "quantity": "10",
                "price": "100.50",
                "fees": "29.00",
                "amount": "-1034.00",
                "amount_currency": "DKK",
                "saldo": "500.00",
                "fx_rate": None,
                "text": "Buy order",
                "counter_account": None,
            }
        ],
        "holdings": [
            {
                "account_number": "99999990",
                "as_of": "2026-12-30",
                "holdings": [
                    {
                        "name": "Synthetic World ETF",
                        "currency": "EUR",
                        "quantity": "10",
                        "avg_cost": "100.50",
                        "last_price": "110.00",
                        "market_value_dkk": "8200.00",
                        "isin": _ISIN_A,
                    }
                ],
            },
            {
                "account_number": "99999991",
                "as_of": "2026-12-30",
                "holdings": [
                    {
                        "name": "Synthetic Bond Fund",
                        "currency": "DKK",
                        "quantity": "20",
                        "avg_cost": "50.00",
                        "last_price": "52.00",
                        "market_value_dkk": "1040.00",
                        "isin": _ISIN_B,
                    }
                ],
            },
        ],
        "cash_balances": [
            {
                "account_number": "99999990",
                "currency": "DKK",
                "saldo": "650.25",
                "as_of": "2026-12-30",
            },
            {
                "account_number": "99999990",
                "currency": "EUR",
                "saldo": "42.10",
                "as_of": "2026-12-30",
            },
        ],
    }


def test_parse_nordnet_bundle_roundtrip(tmp_path: Path) -> None:
    path = tmp_path / "nordnet-bundle-2026-12-30.json"
    raw_bytes = json.dumps(_sample_bundle_dict()).encode("utf-8")
    path.write_bytes(raw_bytes)

    assert is_nordnet_bundle_bytes(raw_bytes)

    bundle = parse_nordnet_bundle(path)
    assert bundle.as_of == date(2026, 12, 30)
    assert len(bundle.transactions) == 1
    assert len(bundle.holdings) == 2
    assert len(bundle.cash_balances) == 2
    assert bundle.holdings[0].holdings[0].isin == _ISIN_A


def test_rejects_forbidden_pii_and_session_keys() -> None:
    for forbidden_key in ("cprnr", "cookies", "session_key", "token", "owner_name"):
        payload = _sample_bundle_dict()
        payload[forbidden_key] = "sensitive"
        with pytest.raises(ValueError, match="forbidden PII or credential field"):
            parse_nordnet_bundle_data(payload)

    nested = _sample_bundle_dict()
    cash_list = list(nested["cash_balances"])  # type: ignore[call-overload]
    cash_list[0] = {**cash_list[0], "cpr": "010190-0000"}
    nested["cash_balances"] = cash_list
    with pytest.raises(ValueError, match="forbidden PII or credential field"):
        parse_nordnet_bundle_data(nested)


def test_rejects_unknown_extra_keys_and_empty_bundle() -> None:
    payload = _sample_bundle_dict()
    payload["extra_field"] = "nope"
    with pytest.raises(ValueError, match="Invalid Nordnet JSON bundle"):
        parse_nordnet_bundle_data(payload)

    with pytest.raises(ValueError, match="no importable sections"):
        parse_nordnet_bundle_data({"schema": NORDNET_BUNDLE_SCHEMA, "as_of": "2026-12-30"})


def test_build_bundle_from_nordnet_api_responses_strips_pii() -> None:
    bundle = build_bundle_from_nordnet_api_responses(
        as_of=date(2026, 12, 30),
        exported_at=datetime(2026, 12, 30, 12, 0, tzinfo=UTC),
        accounts=[
            {
                "accid": 1,
                "accno": "99999990",
                "owner_name": "Synthetic Owner",  # must be stripped
                "cprnr": "010190-0000",  # must be stripped
            },
        ],
        positions_by_account={
            "1": [
                {
                    "instrument": {
                        "name": "Synthetic World ETF",
                        "isin": _ISIN_A,
                        "currency": "EUR",
                    },
                    "qty": 10,
                    "acq_price": {"value": 100.5, "currency": "EUR"},
                    "main_market_price": {"value": 110.0, "currency": "EUR"},
                    "market_value_acc": {"value": 8200.0, "currency": "DKK"},
                }
            ]
        },
        ledgers_by_account={
            "1": {
                "ledgers": [
                    {"currency": "DKK", "account_sum": {"value": 650.25, "currency": "DKK"}},
                    {"currency": "EUR", "account_sum": {"value": 42.10, "currency": "EUR"}},
                ]
            }
        },
        transactions_by_account={
            "1": [
                {
                    "transaction_id": 900001,
                    "accounting_date": "2026-12-15",
                    "business_date": "2026-12-15",
                    "settlement_date": "2026-12-17",
                    "transaction_type_name": "HÆVNING",
                    "transaction_text": "Internal to 99999991",
                    "amount": {"value": -1000.0, "currency": "DKK"},
                    "balance": {"value": 650.25, "currency": "DKK"},
                }
            ]
        },
    )

    dumped = bundle.model_dump(mode="json", by_alias=True)
    serialized = json.dumps(dumped)
    assert "010190-0000" not in serialized
    assert "Synthetic Owner" not in serialized
    assert "cprnr" not in serialized

    parsed = parse_nordnet_bundle_data(dumped)
    assert parsed.transactions[0].canonical_kind == "internal_transfer"
    assert parsed.transactions[0].counter_account == "99999991"
    assert parsed.holdings[0].holdings[0].market_value_dkk == Decimal("8200.0")
    assert len(parsed.cash_balances) == 2


def test_build_bundle_supports_nntech_camelcase_and_ops_info() -> None:
    bundle = build_bundle_from_nordnet_api_responses(
        as_of=date(2026, 12, 30),
        exported_at=datetime(2026, 12, 30, 12, 0, tzinfo=UTC),
        accounts=[
            {"accid": 1, "accno": 99999990, "symbol": "AKT"},
            {"accid": 2, "accno": 99999991, "symbol": "OPS"},
        ],
        ledgers_by_account={
            "2": {
                "accid": 2,
                "account_currency": "DKK",
                "account_sum": {"currency": "DKK", "value": 15250.5},
            }
        },
        transactions_by_account={
            "1": [
                {
                    "transactionId": "11111111-2222-3333-4444-555555555555",
                    "backofficeTransactionId": 987654321,
                    "accountNumber": 99999990,
                    "transactionTypeName": "KØBT",
                    "instrumentName": "Synthetic World ETF",
                    "isinCode": _ISIN_A,
                    "accountingDate": "2026-12-15",
                    "businessDate": "2026-12-15",
                    "valueDate": "2026-12-17",
                    "quantity": 5,
                    "price": {"currencyCode": "DKK", "value": 100.0},
                    "amount": {"currencyCode": "DKK", "value": -529.0},
                    "balance": {"currencyCode": "DKK", "value": 3000.0},
                    "totalCharges": {"currencyCode": "DKK", "value": 29.0},
                }
            ]
        },
    )

    assert len(bundle.cash_balances) == 1
    assert bundle.cash_balances[0].account_number == "99999991"
    assert bundle.cash_balances[0].saldo == Decimal("15250.5")
    assert len(bundle.transactions) == 1
    # Must prefer numeric backofficeTransactionId for CSV dedup compatibility.
    assert bundle.transactions[0].nordnet_id == "987654321"
    assert bundle.transactions[0].canonical_kind == "buy"
    assert bundle.transactions[0].isin == _ISIN_A
    assert bundle.transactions[0].amount_currency == "DKK"
    assert bundle.transactions[0].fees == Decimal("29.0")


def test_render_browser_export_snippet_and_cli(capsys: pytest.CaptureFixture[str]) -> None:
    snippet = render_browser_export_snippet(from_date=date(2026, 1, 1))
    assert NORDNET_BUNDLE_SCHEMA in snippet
    assert 'credentials: "same-origin"' in snippet
    assert '"client-id": "NEXT"' in snippet
    assert "/api/2/accounts" in snippet
    assert "/positions" in snippet
    assert "/ledgers" in snippet
    assert "/info?include_interest_rate=false" in snippet
    assert "/nnxapi/authorization/v1/tokens" in snippet
    assert "api.prod.nntech.io/transaction/transaction-and-notes/v2/transactions/page" in snippet

    exit_code = nordnet_cli_main(["--print-export-snippet", "--from", "2026-01-01"])
    assert exit_code == 0
    out = capsys.readouterr().out
    assert NORDNET_BUNDLE_SCHEMA in out
    assert "2026-01-01" in out
