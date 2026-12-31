"""Tests for sanitized Growney JSON bundles (penge.growney-bundle.v1) and exporter."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from penge.api.imports.detect import SOURCE_GROWNEY_BUNDLE, detect_source
from penge.ingest.growney.__main__ import main as growney_cli_main
from penge.ingest.growney.bundle import (
    GROWNEY_BUNDLE_SCHEMA,
    is_growney_bundle_bytes,
    parse_growney_bundle,
    parse_growney_bundle_data,
)
from penge.ingest.growney.exporter import (
    build_bundle_from_growney_portal_responses,
    render_browser_export_snippet,
)


def _sample_bundle_dict() -> dict[str, object]:
    return {
        "schema": GROWNEY_BUNDLE_SCHEMA,
        "exported_at": "2026-12-30T18:00:00Z",
        "as_of": "2026-12-30",
        "goals": [
            {
                "goal_id": "12345",
                "depot_number": "123456789012",
                "strategy": "grow100",
                "as_of": "2026-12-30",
                "cash_balance_eur": "0",
                "holdings": [
                    {
                        "name": "iShares Core MSCI World UCITS ETF",
                        "isin": "IE00B4L5Y983",
                        "allocation_pct": "65.00",
                        "quantity": "12.5000",
                        "unit": "Anteile",
                        "price": "100.00",
                        "price_currency": "EUR",
                        "market_value_eur": "1250.00",
                    }
                ],
                "transactions": [
                    {
                        "bookkeeping_date": "2026-12-01",
                        "value_date": "2026-12-01",
                        "kind": "deposit",
                        "sutor_type": "Lastschrift",
                        "description": "Lastschrift",
                        "gross_amount_eur": "50.00",
                        "net_amount_eur": "50.00",
                        "external_id": "growney:booking:990011",
                    }
                ],
                "historical_valuations": [
                    {
                        "as_of": "2026-12-28",
                        "market_value_eur": "1200.50",
                        "invested_eur": "1000.00",
                    },
                    {
                        "as_of": "2026-12-29",
                        "market_value_eur": "1240.00",
                        "invested_eur": "1000.00",
                    },
                ],
            }
        ],
    }


def test_parse_growney_bundle_roundtrip_and_detect(tmp_path: Path) -> None:
    payload = _sample_bundle_dict()
    raw_bytes = json.dumps(payload).encode("utf-8")
    assert is_growney_bundle_bytes(raw_bytes)

    path = tmp_path / "growney-bundle-2026-12-30.json"
    path.write_bytes(raw_bytes)
    assert detect_source(path) == SOURCE_GROWNEY_BUNDLE

    bundle = parse_growney_bundle(path)
    assert bundle.schema_version == GROWNEY_BUNDLE_SCHEMA
    assert bundle.as_of == date(2026, 12, 30)
    assert len(bundle.goals) == 1
    goal = bundle.goals[0]
    assert goal.depot_number == "123456789012"
    assert goal.holdings[0].isin == "IE00B4L5Y983"
    assert goal.transactions[0].external_id == "growney:booking:990011"
    assert len(goal.historical_valuations) == 2

    depotauszuege = bundle.to_depotauszuege()
    assert len(depotauszuege) == 1
    assert depotauszuege[0].strategy == "grow100"
    assert depotauszuege[0].period_from == date(2026, 12, 1)
    assert len(depotauszuege[0].historical_valuations) == 2


@pytest.mark.parametrize("forbidden_key", ["iban", "tin", "tax_id", "token", "cookie", "email"])
def test_rejects_forbidden_pii_and_credential_keys(forbidden_key: str) -> None:
    root_bad = _sample_bundle_dict()
    root_bad[forbidden_key] = "redacted"
    with pytest.raises(ValueError, match="forbidden PII or credential"):
        parse_growney_bundle_data(root_bad)

    nested_bad = _sample_bundle_dict()
    goals = nested_bad["goals"]
    assert isinstance(goals, list)
    goals[0] = {**goals[0], forbidden_key: "redacted"}
    with pytest.raises(ValueError, match="forbidden PII or credential"):
        parse_growney_bundle_data(nested_bad)


def test_rejects_duplicate_isins_history_dates_and_booking_ids() -> None:
    dup_isin = _sample_bundle_dict()
    goal = dup_isin["goals"][0]  # type: ignore[index]
    goal["holdings"].append(dict(goal["holdings"][0]))
    with pytest.raises(ValueError, match="Duplicate holding ISIN"):
        parse_growney_bundle_data(dup_isin)

    dup_hist = _sample_bundle_dict()
    goal2 = dup_hist["goals"][0]  # type: ignore[index]
    goal2["historical_valuations"].append(dict(goal2["historical_valuations"][0]))
    with pytest.raises(ValueError, match="Duplicate historical_valuations date"):
        parse_growney_bundle_data(dup_hist)

    dup_txn = _sample_bundle_dict()
    goal3 = dup_txn["goals"][0]  # type: ignore[index]
    goal3["transactions"].append(dict(goal3["transactions"][0]))
    with pytest.raises(ValueError, match="Duplicate transaction external_id"):
        parse_growney_bundle_data(dup_txn)


def test_build_bundle_from_growney_portal_responses_sanitizes_and_normalizes() -> None:
    portfolios_data: dict[str, object] = {
        "combined_totals": {"transactionAccountBalance": "12,34 €"},
        "savings_target": [
            {
                "st_id": 54321,
                "category-title": "Vermögensaufbau",
                "product_title": "grow100",
            }
        ],
        # Raw portal PII that must be stripped completely.
        "user": {"depositIban": "DE00000000000000000000", "email": "owner@example.test"},
        "taxes": {"data": {"tin": {"tin": "00000000000"}}},
    }
    performance_data: dict[str, object] = {
        "graphs": {
            "depots": json.dumps(
                {
                    "54321": [
                        [
                            {"date": "2026-12-28", "value": 980.25},
                            {"date": "2026-12-29", "value": 1005.5},
                        ],
                        [
                            {"date": "2026-12-28", "value": 900},
                            {"date": "2026-12-29", "value": 900},
                        ],
                    ]
                }
            )
        },
        "assets": {
            "depots": {
                "54321": {
                    "777": {
                        "depotid": "998877665544",
                        "etf_title": "Vanguard FTSE All-World",
                        "isin": "IE00BK5BQT80",
                        "share": 1.0,
                        "denomination": "10,0000",
                        "nav": "101,50",
                        "nav_date": "2026-12-30",
                        "value": "1.015,00",
                        "billcurrency": "EUR",
                    }
                }
            }
        },
    }
    tx_rows: list[dict[str, object]] = [
        {
            "booking_id": "1001",
            "date": "01.12.2026",
            "goal_title": "Vermögensaufbau",
            "type": "Lastschrift",
            "amount_eur": "50,00 €",
        },
        {
            "booking_id": "1002",
            "date": "02.12.2026",
            "goal_title": "Vermögensaufbau",
            "type": "Kauf",
            "amount_eur": "50,00 €",
        },
        {
            "booking_id": "1003",
            "date": "15.12.2026",
            "goal_title": "Vermögensaufbau",
            "type": "Ausschüttung",
            "amount_eur": "3,45 €",
        },
        {
            "booking_id": "1004",
            "date": "20.12.2026",
            "goal_title": "Vermögensaufbau",
            "type": "Vermögensverwaltungsgebühr",
            "amount_eur": "0,85 €",
        },
        {
            "booking_id": "1005",
            "date": "22.12.2026",
            "goal_title": "Vermögensaufbau",
            "type": "Vorabpauschale",
            "amount_eur": "1,20 €",
        },
    ]

    bundle = build_bundle_from_growney_portal_responses(
        portfolios_data=portfolios_data,
        performance_data=performance_data,
        transaction_rows=tx_rows,
        exported_at=datetime(2026, 12, 30, 19, 0, tzinfo=UTC),
    )

    # Re-validate serialized JSON through strict PII + schema validator.
    dumped = bundle.model_dump(mode="json", by_alias=True)
    reparsed = parse_growney_bundle_data(dumped)
    assert reparsed.as_of == date(2026, 12, 30)
    goal = reparsed.goals[0]
    assert goal.depot_number == "998877665544"
    assert goal.cash_balance_eur == Decimal("12.34")
    assert goal.holdings[0].market_value_eur == Decimal("1015.00")
    assert goal.holdings[0].allocation_pct == Decimal("100.00")
    assert len(goal.historical_valuations) == 2
    assert goal.historical_valuations[0].invested_eur == Decimal("900")

    by_id = {t.external_id: t for t in goal.transactions}
    assert by_id["growney:booking:1001"].kind == "deposit"
    assert by_id["growney:booking:1001"].net_amount_eur == Decimal("50.00")
    assert by_id["growney:booking:1002"].kind == "buy"
    assert by_id["growney:booking:1002"].net_amount_eur == Decimal("-50.00")
    assert by_id["growney:booking:1003"].kind == "dividend"
    assert by_id["growney:booking:1003"].net_amount_eur == Decimal("3.45")
    assert by_id["growney:booking:1004"].kind == "fee"
    assert by_id["growney:booking:1004"].net_amount_eur == Decimal("-0.85")
    assert by_id["growney:booking:1004"].fees_eur == Decimal("0.85")
    assert by_id["growney:booking:1005"].kind == "tax"
    assert by_id["growney:booking:1005"].net_amount_eur == Decimal("-1.20")
    assert by_id["growney:booking:1005"].capital_tax_eur == Decimal("1.20")


def test_browser_exporter_snippet_and_cli_flag(capsys: pytest.CaptureFixture[str]) -> None:
    snippet = render_browser_export_snippet()
    assert 'location.hostname !== "mein.growney.de"' in snippet
    assert 'credentials: "same-origin"' in snippet
    assert "/user/get-portfolios-data" in snippet
    assert "/performance/render" in snippet
    assert "/user/transaction" in snippet
    assert GROWNEY_BUNDLE_SCHEMA in snippet
    assert "method:" not in snippet

    exit_code = growney_cli_main(["--print-browser-exporter"])
    assert exit_code == 0
    captured = capsys.readouterr()
    assert GROWNEY_BUNDLE_SCHEMA in captured.out
    assert "Unparseable Growney ETF holding" in snippet
    assert "Nonzero shared transactionAccountBalance" in snippet
    assert "Cannot determine stable depot_number" in snippet


def test_rejects_unknown_extra_fields_on_nested_bundle_models() -> None:
    payload = _sample_bundle_dict()
    goals = payload["goals"]
    assert isinstance(goals, list)
    goals[0]["holdings"][0]["customer_name"] = "Leaked Name"
    with pytest.raises(ValueError, match="Invalid Growney JSON bundle"):
        parse_growney_bundle_data(payload)


def test_rejects_nonzero_shared_cash_across_multiple_goals_and_missing_depot_number() -> None:
    multi_cash_portfolios: dict[str, object] = {
        "combined_totals": {"transactionAccountBalance": "50,00 €"},
        "savings_target": [
            {"st_id": 11111, "product_title": "grow100"},
            {"st_id": 22222, "product_title": "grow70"},
        ],
    }
    with pytest.raises(ValueError, match="Nonzero combined transactionAccountBalance"):
        build_bundle_from_growney_portal_responses(
            portfolios_data=multi_cash_portfolios,
            performance_data={"graphs": {}, "assets": {"depots": {}}},
        )

    history_only_portfolios: dict[str, object] = {
        "combined_totals": {"transactionAccountBalance": "0"},
        "savings_target": [{"st_id": 11111, "product_title": "grow100"}],
    }
    history_only_perf: dict[str, object] = {
        "graphs": {"depots": json.dumps({"11111": [[{"date": "2026-12-29", "value": 100.0}], []]})},
        "assets": {"depots": {}},
    }
    with pytest.raises(ValueError, match="Cannot determine stable depot_number"):
        build_bundle_from_growney_portal_responses(
            portfolios_data=history_only_portfolios,
            performance_data=history_only_perf,
        )
    # Explicit mapping resolves stable depot_number cleanly.
    mapped = build_bundle_from_growney_portal_responses(
        portfolios_data=history_only_portfolios,
        performance_data=history_only_perf,
        depot_numbers_by_goal={"11111": "998877665544"},
    )
    assert mapped.goals[0].depot_number == "998877665544"
