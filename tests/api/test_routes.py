"""Route-level tests for the read API (synthetic data, no DB)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import TYPE_CHECKING, Literal

import pytest

from penge.api import data
from penge.api.routes import _currency_summary

if TYPE_CHECKING:
    from fastapi.testclient import TestClient


class TestNetWorth:
    def test_account_rows_carry_eur_and_dkk_in_parallel(self, client: TestClient) -> None:
        body = client.get(
            "/net-worth/daily", params={"since": "2026-06-01", "until": "2026-06-02"}
        ).json()
        assert body["total"] == 4
        first = body["points"][0]
        # Decimal amounts serialise as lossless JSON strings.
        assert first["balance_eur"] == "1000.0000"
        assert first["balance_dkk"] == "7460.0000"
        assert first["statement_balance_eur"] == "1000.0000"
        assert first["statement_balance_dkk"] == "7460.0000"
        assert first["estimated"] is False
        assert first["account_currency"] == "EUR"

    def test_chart_valuation_exposes_estimated_and_statement_values(
        self, client: TestClient
    ) -> None:
        account_body = client.get(
            "/net-worth/daily",
            params={
                "since": "2026-06-01",
                "until": "2026-06-02",
                "valuation": "chart",
            },
        ).json()
        first = account_body["points"][0]
        assert first["balance_eur"] == "1005.0000"
        assert first["statement_balance_eur"] == "1000.0000"
        assert first["estimated"] is True

        total_body = client.get(
            "/net-worth/daily",
            params={
                "since": "2026-06-01",
                "until": "2026-06-02",
                "group": "total",
                "valuation": "chart",
            },
        ).json()
        day_one, day_two = total_body["points"]
        assert day_one["balance_eur"] == "1505.0000"
        assert day_one["statement_balance_eur"] == "1500.0000"
        assert day_one["estimated"] is True
        assert day_two["balance_eur"] == "1010.0000"
        assert day_two["statement_balance_eur"] == "1010.0000"
        assert day_two["estimated"] is False

    def test_invalid_valuation_rejected(self, client: TestClient) -> None:
        response = client.get("/net-worth/daily", params={"valuation": "extrapolated"})
        assert response.status_code == 422

    def test_group_total_sums_per_day(self, client: TestClient) -> None:
        body = client.get(
            "/net-worth/daily",
            params={"since": "2026-06-01", "until": "2026-06-02", "group": "total"},
        ).json()
        assert body["total"] == 2
        day_one, day_two = body["points"]
        assert day_one["as_of"] == "2026-06-01"
        assert day_one["balance_eur"] == "1500.0000"
        assert day_one["balance_dkk"] == "11190.0000"
        assert day_two["balance_eur"] == "1010.0000"

    def test_group_total_preserves_missing_eur_coverage(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def partial_total(
            *,
            since: date,
            until: date,
            account_id: str | None,
            entity_id: str | None,
            limit: int,
            offset: int,
            require_complete_eur: bool = False,
            require_complete_dkk: bool = False,
            valuation: Literal["statement", "chart"] = "statement",
        ) -> tuple[list[dict[str, object]], int]:
            eur = None if require_complete_eur else Decimal("100.0000")
            dkk = None if require_complete_dkk else Decimal("746.0000")
            return [
                {
                    "as_of": date(2026, 6, 1),
                    "balance_eur": eur,
                    "balance_dkk": dkk,
                    "statement_balance_eur": eur,
                    "statement_balance_dkk": dkk,
                    "estimated": False,
                }
            ], 1

        monkeypatch.setattr(data, "fetch_net_worth_total", partial_total)
        body = client.get(
            "/net-worth/daily",
            params={
                "since": "2026-06-01",
                "until": "2026-06-01",
                "group": "total",
                "require_complete_eur": "true",
            },
        ).json()

        assert body["points"] == [
            {
                "as_of": "2026-06-01",
                "balance_eur": None,
                "balance_dkk": "746.0000",
                "statement_balance_eur": None,
                "statement_balance_dkk": "746.0000",
                "estimated": False,
            }
        ]

        dkk_body = client.get(
            "/net-worth/daily",
            params={
                "since": "2026-06-01",
                "until": "2026-06-01",
                "group": "total",
                "require_complete_dkk": "true",
            },
        ).json()

        assert dkk_body["points"] == [
            {
                "as_of": "2026-06-01",
                "balance_eur": "100.0000",
                "balance_dkk": None,
                "statement_balance_eur": "100.0000",
                "statement_balance_dkk": None,
                "estimated": False,
            }
        ]

    def test_complete_eur_coverage_is_opt_in(self, client: TestClient) -> None:
        legacy = client.get(
            "/net-worth/daily",
            params={"since": "2026-06-02", "until": "2026-06-02", "group": "total"},
        ).json()
        complete = client.get(
            "/net-worth/daily",
            params={
                "since": "2026-06-02",
                "until": "2026-06-02",
                "group": "total",
                "require_complete_eur": "true",
            },
        ).json()
        assert legacy["points"][0]["balance_eur"] == "1010.0000"
        assert complete["points"][0]["balance_eur"] is None

    def test_account_filter(self, client: TestClient) -> None:
        body = client.get(
            "/net-worth/daily",
            params={"since": "2026-06-01", "until": "2026-06-02", "account_id": "a2"},
        ).json()
        assert body["total"] == 2
        assert body["points"][0]["account_id"] == "a2"

    def test_pagination(self, client: TestClient) -> None:
        body = client.get(
            "/net-worth/daily",
            params={"since": "2026-06-01", "until": "2026-06-02", "limit": 2, "offset": 2},
        ).json()
        assert body["total"] == 4
        assert len(body["points"]) == 2
        assert body["offset"] == 2

    def test_limit_above_cap_rejected(self, client: TestClient) -> None:
        response = client.get("/net-worth/daily", params={"limit": 10_001})
        assert response.status_code == 422

    def test_invalid_group_rejected(self, client: TestClient) -> None:
        response = client.get("/net-worth/daily", params={"group": "currency"})
        assert response.status_code == 422


class TestCashflow:
    def test_inflow_outflow_net_in_three_currencies(self, client: TestClient) -> None:
        body = client.get(
            "/cashflow/daily", params={"since": "2026-06-01", "until": "2026-06-02"}
        ).json()
        assert body["total"] == 1
        point = body["points"][0]
        assert point["net_acct_ccy"] == "60.0000"
        assert point["net_eur"] == "60.0000"
        assert point["net_dkk"] == "447.6000"

    def test_empty_window_returns_no_points(self, client: TestClient) -> None:
        body = client.get(
            "/cashflow/daily", params={"since": "2030-01-01", "until": "2030-01-31"}
        ).json()
        assert body["points"] == []
        assert body["total"] == 0


class TestReturns:
    def test_unknown_external_flows_make_summary_unavailable(self) -> None:
        summary = _currency_summary(
            [
                {
                    "as_of": date(2026, 6, 1),
                    "begin_mv_eur": Decimal("800"),
                    "end_mv_eur": Decimal("1000"),
                    "net_flow_eur": Decimal("0"),
                    "return_factor_eur": None,
                }
            ],
            "eur",
        )

        assert summary.cumulative_return is None
        assert summary.annualized_return is None
        assert summary.mwr_annualized is None
        assert summary.error == "external cash flows are unknown for one or more days"


class TestAllocation:
    def test_default_groups_by_kind(self, client: TestClient) -> None:
        body = client.get("/allocation/current").json()
        assert body["by"] == "kind"
        assert body["as_of"] == "2026-06-02"
        labels = {entry["label"] for entry in body["slices"]}
        assert labels == {"frie_midler", "aktiesparekonto", "savings"}

    def test_savings_kinds_are_combined_before_currency_sums_and_weights(
        self, client: TestClient
    ) -> None:
        body = client.get("/allocation/current", params={"by": "kind"}).json()
        by_label = {entry["label"]: entry for entry in body["slices"]}
        savings = by_label["savings"]
        assert savings["balance_eur"] == "325.0000"
        assert savings["balance_dkk"] == "2424.5000"
        assert savings["weight_eur"] == str(Decimal("325") / Decimal("2325"))
        assert by_label["frie_midler"]["balance_eur"] == "1500.0000"
        assert by_label["aktiesparekonto"]["balance_dkk"] == "3730.0000"

    def test_kind_slices_sum_balances(self, client: TestClient) -> None:
        body = client.get("/allocation/current").json()
        by_label = {entry["label"]: entry for entry in body["slices"]}
        assert by_label["frie_midler"]["balance_eur"] == "1500.0000"
        assert by_label["aktiesparekonto"]["balance_eur"] == "500.0000"

    def test_weights_sum_to_one(self, client: TestClient) -> None:
        body = client.get("/allocation/current").json()
        total_weight = sum(float(entry["weight_eur"]) for entry in body["slices"])
        assert abs(total_weight - 1.0) < 1e-9

    def test_dkk_weights_use_the_dkk_total(self, client: TestClient) -> None:
        body = client.get("/allocation/current").json()
        dkk_total = sum(Decimal(entry["balance_dkk"]) for entry in body["slices"])
        by_label = {entry["label"]: entry for entry in body["slices"]}

        assert by_label["savings"]["weight_dkk"] == str(Decimal("2424.5000") / dkk_total)
        assert abs(sum(float(entry["weight_dkk"]) for entry in body["slices"]) - 1.0) < 1e-9

    def test_group_by_entity(self, client: TestClient) -> None:
        body = client.get("/allocation/current", params={"by": "entity"}).json()
        labels = {entry["label"] for entry in body["slices"]}
        assert labels == {"Synthetic A", "Synthetic B"}

    def test_group_by_currency_is_not_normalized(self, client: TestClient) -> None:
        body = client.get("/allocation/current", params={"by": "currency"}).json()
        by_label = {entry["label"]: entry for entry in body["slices"]}
        assert set(by_label) == {"EUR", "DKK"}
        assert by_label["EUR"]["balance_eur"] == "1135.0000"
        assert by_label["DKK"]["balance_eur"] == "1190.0000"

    def test_invalid_dimension_rejected(self, client: TestClient) -> None:
        response = client.get("/allocation/current", params={"by": "provider"})
        assert response.status_code == 422


class TestAccounts:
    def test_source_kind_is_preserved_alongside_reporting_kind(self, client: TestClient) -> None:
        body = client.get("/accounts").json()
        opsparingskonto = next(entry for entry in body if entry["account_id"] == "a4")
        bank_savings = next(entry for entry in body if entry["account_id"] == "a5")
        assert opsparingskonto["kind"] == "opsparingskonto"
        assert opsparingskonto["reporting_kind"] == "savings"
        assert bank_savings["kind"] == "savings"
        assert bank_savings["reporting_kind"] == "savings"

    def test_iban_masked_to_last_four(self, client: TestClient) -> None:
        body = client.get("/accounts").json()
        depot = next(entry for entry in body if entry["account_id"] == "a1")
        assert depot["iban_masked"].endswith("6243")
        assert depot["iban_masked"].count("•") == len("DK5000400440116243") - 4
        assert "DK50" not in depot["iban_masked"]

    def test_name_suffix_masked(self, client: TestClient) -> None:
        body = client.get("/accounts").json()
        depot = next(entry for entry in body if entry["account_id"] == "a1")
        assert depot["name"] == "Depot (••••)"

    def test_missing_iban_serialises_as_empty_string(self, client: TestClient) -> None:
        body = client.get("/accounts").json()
        cash = next(entry for entry in body if entry["account_id"] == "a2")
        assert cash["iban_masked"] == ""

    def test_missing_name_serialises_as_empty_string(self, client: TestClient) -> None:
        body = client.get("/accounts").json()
        manual = next(entry for entry in body if entry["account_id"] == "a3")
        assert manual["name"] == ""

    def test_raw_iban_never_in_payload(self, client: TestClient) -> None:
        assert "DK5000400440116243" not in client.get("/accounts").text

    def test_last_updated_at_reports_latest_account_import(self, client: TestClient) -> None:
        body = client.get("/accounts").json()
        depot = next(entry for entry in body if entry["account_id"] == "a1")
        manual = next(entry for entry in body if entry["account_id"] == "a3")
        assert depot["last_updated_at"] == "2026-06-02T08:30:00Z"
        assert manual["last_updated_at"] is None

    def test_balance_changed_on_is_independent_of_import_time(self, client: TestClient) -> None:
        body = client.get("/accounts").json()
        depot = next(entry for entry in body if entry["account_id"] == "a1")
        manual = next(entry for entry in body if entry["account_id"] == "a3")
        # Imported on 2 June, but the balance last moved on 29 May.
        assert depot["balance_changed_on"] == "2026-05-29"
        assert manual["balance_changed_on"] is None

    def test_overview_returns_account_and_balance_snapshot_together(
        self, client: TestClient
    ) -> None:
        response = client.get(
            "/accounts/overview",
            params={"since": "2026-01-01", "until": "2026-06-02"},
        )
        body = response.json()
        depot = next(entry for entry in body["accounts"] if entry["account_id"] == "a1")
        snapshot = next(entry for entry in body["snapshots"] if entry["account_id"] == "a1")

        assert response.status_code == 200
        assert depot["iban_masked"].endswith("6243")
        assert snapshot["as_of"] == "2026-06-02"
        assert snapshot["balance_acct_ccy"] == "1010.0000"
        assert snapshot["balance_dkk"] == "7534.6000"
        assert snapshot["comparison_as_of"] == "2026-05-02"
        assert snapshot["comparison_balance_dkk"] == "7460.0000"
        assert "DK5000400440116243" not in response.text

    def test_overview_forwards_a_comparison_day_inside_the_window(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        seen: dict[str, object] = {}

        def fake_overview(
            *, since: date, until: date, compare_to: date | None = None
        ) -> tuple[list[dict[str, object]], list[dict[str, object]]]:
            seen.update(since=since, until=until, compare_to=compare_to)
            return [], []

        monkeypatch.setattr(data, "fetch_account_overview", fake_overview)
        params = {"since": "2026-01-29", "until": "2026-04-29", "compare_to": "2026-01-29"}

        assert client.get("/accounts/overview", params=params).status_code == 200
        assert seen == {
            "since": date(2026, 1, 29),
            "until": date(2026, 4, 29),
            "compare_to": date(2026, 1, 29),
        }

    def test_overview_rejects_a_comparison_day_outside_the_window(self, client: TestClient) -> None:
        response = client.get(
            "/accounts/overview",
            params={"since": "2026-01-29", "until": "2026-04-29", "compare_to": "2026-01-28"},
        )

        assert response.status_code == 422
        assert response.json()["detail"] == "compare_to must fall within since..until"


class TestFreshness:
    def test_reports_every_served_mart(self, client: TestClient) -> None:
        body = client.get("/meta/freshness").json()
        marts = {entry["mart"]: entry for entry in body["marts"]}
        assert marts["mart_net_worth_daily"]["latest_as_of"] == "2026-06-02"
        assert marts["mart_cashflow_daily"]["latest_as_of"] is None
        assert marts["mart_cashflow_daily"]["row_count"] == 0
        assert marts["mart_household_report_daily"]["latest_as_of"] == "2026-06-03"
        assert marts["mart_household_report_daily"]["row_count"] == 4


class TestReturnsDaily:
    def test_household_factors_in_both_currencies(self, client: TestClient) -> None:
        body = client.get(
            "/returns/daily", params={"since": "2026-06-01", "until": "2026-06-03"}
        ).json()
        assert body["total"] == 3
        first = body["points"][0]
        assert first["scope"] == "household"
        assert first["return_factor_eur"] == "1.0100000000"
        assert first["return_factor_dkk"] == "1.0100000000"
        assert first["begin_mv_eur"] == "1000.0000"
        assert first["begin_mv_dkk"] == "7460.0000"

    def test_pagination(self, client: TestClient) -> None:
        body = client.get(
            "/returns/daily",
            params={"since": "2026-06-01", "until": "2026-06-03", "limit": 1, "offset": 2},
        ).json()
        assert body["total"] == 3
        assert len(body["points"]) == 1
        assert body["points"][0]["as_of"] == "2026-06-03"

    def test_scope_key_filter(self, client: TestClient) -> None:
        body = client.get(
            "/returns/daily",
            params={"since": "2026-06-01", "until": "2026-06-03", "scope_key": "nope"},
        ).json()
        assert body["total"] == 0

    def test_invalid_scope_rejected(self, client: TestClient) -> None:
        response = client.get("/returns/daily", params={"scope": "portfolio"})
        assert response.status_code == 422


class TestReturnsSummary:
    def test_chain_links_household_window(self, client: TestClient) -> None:
        body = client.get(
            "/returns/summary",
            params={"scope": "household", "since": "2026-06-01", "until": "2026-06-03"},
        ).json()
        assert body["scope"] == "household"
        (entry,) = body["entries"]
        assert entry["scope_key"] == "household"
        assert entry["days"] == 3
        assert entry["start_date"] == "2026-06-01"
        assert entry["end_date"] == "2026-06-03"
        # 1.01 * 1.00 * 1.02 = 1.0302 in both currency legs.
        assert entry["eur"]["cumulative_return"] == "0.0302"
        assert entry["dkk"]["cumulative_return"] == "0.0302"
        assert entry["eur"]["error"] is None
        # 3-day window: below the 30-day annualization threshold.
        assert entry["eur"]["annualized_return"] is None

    def test_empty_window_returns_no_entries(self, client: TestClient) -> None:
        body = client.get(
            "/returns/summary",
            params={"scope": "household", "since": "2030-01-01", "until": "2030-01-31"},
        ).json()
        assert body["entries"] == []


class TestBenchmarks:
    def test_lists_instruments_with_price_history(self, client: TestClient) -> None:
        body = client.get("/benchmarks").json()
        (info,) = body
        assert info["instrument_id"] == "i1"
        assert info["ticker"] == "SYNW"
        assert info["points"] == 3

    def test_daily_series(self, client: TestClient) -> None:
        body = client.get(
            "/benchmarks/daily",
            params={"instrument_id": "i1", "since": "2026-06-01", "until": "2026-06-03"},
        ).json()
        assert body["total"] == 3
        assert body["points"][0]["close"] == "100.0000"
        assert body["points"][0]["currency"] == "EUR"

    def test_unknown_instrument_yields_empty_series(self, client: TestClient) -> None:
        body = client.get(
            "/benchmarks/daily",
            params={"instrument_id": "missing", "since": "2026-06-01", "until": "2026-06-03"},
        ).json()
        assert body["points"] == []
        assert body["total"] == 0

    def test_instrument_id_required(self, client: TestClient) -> None:
        assert client.get("/benchmarks/daily").status_code == 422


class TestFees:
    def test_yearly_totals_in_both_currencies(self, client: TestClient) -> None:
        body = client.get(
            "/returns/fees", params={"since": "2026-01-01", "until": "2026-12-31"}
        ).json()
        (row,) = body["rows"]
        assert row["year"] == 2026
        assert row["account_id"] == "a1"
        assert row["fees_eur"] == "24.0000"
        assert row["fees_dkk"] == "179.0400"
