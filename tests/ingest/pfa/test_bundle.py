"""Unit tests for Mit PFA JSON bundle parsing, sanitization, and exporter helpers."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from penge.ingest.pfa.__main__ import main as pfa_cli_main
from penge.ingest.pfa.bundle import (
    EXTRACTED_VIA_MIT_PFA_JSON,
    MIT_PFA_BUNDLE_SCHEMA,
    is_mit_pfa_bundle_bytes,
    parse_mit_pfa_bundle,
    parse_mit_pfa_bundle_data,
    synthesize_policy_contribution_id,
)
from penge.ingest.pfa.exporter import (
    build_bundle_from_mit_pfa_responses,
    render_browser_export_snippet,
)
from penge.ingest.pfa.models import ParsedPolicyContribution


def _sample_bundle_dict() -> dict[str, object]:
    return {
        "schema": MIT_PFA_BUNDLE_SCHEMA,
        "exported_at": "2026-12-30T10:00:00Z",
        "policy_number": "12345678",
        "as_of": "2026-12-30",
        "period_from": "2026-01-01",
        "products_total_dkk": "1152.00",
        "products": [
            {"scheme_kind": "ratepension", "balance_dkk": "800.00"},
            {"scheme_kind": "livrente", "balance_dkk": "352.00"},
        ],
        "policy_summary": {
            "opening_balance_dkk": "900.00",
            "closing_balance_dkk": "1152.00",
            "contributions_dkk": "200.00",
            "labour_market_contribution_dkk": "-16.00",
            "insurance_dkk": "-12.00",
            "administration_dkk": "-5.00",
            "other_dkk": "0.00",
            "return_dkk": "85.00",
            "unsettled_pal_skat_dkk": "-13.00",
            "pending_rebate_dkk": "4.50",
            "settled_pal_skat_dkk": "-11.25",
            "aaok_dkk": "3450.00",
            "aaop_pct": "0.4200",
        },
        "historical_balances": [
            {
                "as_of": "2025-12-31",
                "total_dkk": "900.00",
                "fleksibel_dkk": "870.00",
                "kundekapital_dkk": "30.00",
                "return_ytd_dkk": "60.00",
            },
            {
                "as_of": "2026-06-30",
                "total_dkk": "1040.50",
                "fleksibel_dkk": "1008.50",
                "kundekapital_dkk": "32.00",
                "return_ytd_dkk": "45.25",
            },
        ],
        "contributions": [
            {
                "payment_date": "2026-01-31",
                "period_from": "2026-01-01",
                "period_to": "2026-01-31",
                "amount_dkk": "100.00",
                "source": "employer",
            },
            {
                "payment_date": "2026-02-28",
                "period_from": "2026-02-01",
                "period_to": "2026-02-28",
                "amount_dkk": "100.00",
                "source": "employer",
            },
        ],
        "payout_projections": [
            {
                "year": 2046,
                "age": 70,
                "ratepension_pre_tax_dkk": "120000.00",
                "livrente_pre_tax_dkk": "180000.00",
                "aldersopsparing_pre_tax_dkk": "0.00",
                "public_pension_pre_tax_dkk": "95000.00",
                "after_tax_total_dkk": "260000.00",
            },
            {
                "year": 2047,
                "age": 71,
                "ratepension_pre_tax_dkk": "120000.00",
                "livrente_pre_tax_dkk": "180000.00",
                "aldersopsparing_pre_tax_dkk": "0.00",
                "public_pension_pre_tax_dkk": "95000.00",
                "after_tax_total_dkk": "260000.00",
            },
        ],
    }


def test_parse_mit_pfa_bundle_roundtrip(tmp_path: Path) -> None:
    path = tmp_path / "mit-pfa-bundle-2026-12-30.json"
    raw_bytes = json.dumps(_sample_bundle_dict()).encode("utf-8")
    path.write_bytes(raw_bytes)

    assert is_mit_pfa_bundle_bytes(raw_bytes)

    parsed = parse_mit_pfa_bundle(path)
    assert parsed.extracted_via == EXTRACTED_VIA_MIT_PFA_JSON
    assert parsed.policy_number == "12345678"
    assert parsed.as_of == date(2026, 12, 30)
    assert parsed.period_from == date(2026, 1, 1)
    assert len(parsed.products) == 2
    assert parsed.policy_summary is not None
    assert parsed.policy_summary.settled_pal_skat_dkk == Decimal("-11.25")
    assert parsed.policy_summary.aaok_dkk == Decimal("3450.00")
    assert parsed.policy_summary.aaop_pct == Decimal("0.4200")
    assert len(parsed.historical_balances) == 2
    assert len(parsed.policy_contributions) == 2
    assert len(parsed.payout_projections) == 2


def test_rejects_forbidden_pii_and_session_keys() -> None:
    for forbidden_key in ("cprnr", "cookies", "token", "firmaNavn"):
        payload = _sample_bundle_dict()
        payload[forbidden_key] = "sensitive-value"
        with pytest.raises(ValueError, match="forbidden PII or credential field"):
            parse_mit_pfa_bundle_data(payload)

    nested = _sample_bundle_dict()
    contribs = list(nested["contributions"])  # type: ignore[call-overload]
    contribs[0] = {**contribs[0], "firmaNavn": "Synthetic Employer A/S"}
    nested["contributions"] = contribs
    with pytest.raises(ValueError, match="forbidden PII or credential field"):
        parse_mit_pfa_bundle_data(nested)


def test_rejects_unknown_extra_fields() -> None:
    payload = _sample_bundle_dict()
    payload["unexpected_key"] = "nope"
    with pytest.raises(ValueError, match="Invalid Mit PFA JSON bundle"):
        parse_mit_pfa_bundle_data(payload)


def test_rejects_unreconciled_products_total() -> None:
    payload = _sample_bundle_dict()
    payload["products_total_dkk"] = "1200.00"
    with pytest.raises(ValueError, match="products_total_dkk"):
        parse_mit_pfa_bundle_data(payload)


def test_rejects_empty_bundle() -> None:
    payload = {
        "schema": MIT_PFA_BUNDLE_SCHEMA,
        "policy_number": "12345678",
        "as_of": "2026-12-30",
    }
    with pytest.raises(ValueError, match="no importable sections"):
        parse_mit_pfa_bundle_data(payload)


def test_build_bundle_from_mit_pfa_responses_strips_pii() -> None:
    bundle = build_bundle_from_mit_pfa_responses(
        policy_number="12345678",
        as_of=date(2026, 12, 30),
        exported_at=datetime(2026, 12, 30, 12, 0, tzinfo=UTC),
        products=[
            {"label": "Opsparing til ratepension", "value": "800,00 kr."},
            {"label": "Opsparing til livsvarig livspension", "value": "352,00 kr."},
        ],
        products_total_dkk=Decimal("1152.00"),
        opsparing={
            "startDato": "01.01.2026",
            "primoOpsparing": 900.0,
            "ultimoOpsparing": 1152.0,
            "indbetaling": 200.0,
            "arbejdsmarkedsbidrag": -16.0,
            "betalingForsikringer": -12.0,
            "betalingForAdministrationOgService": -5.0,
            "oevrigePoster": 0.0,
            "afkast": 85.0,
            "ikkeAfregnetPensionsafkastskat": -13.0,
            "endnuIkkeTilskrevetRabat": 4.5,
            "afregnetPensionsafkastskat": -11.25,
            "aaopAaok": {
                "aaokaaopEndeligSumKroner": 3450.0,
                "aaokaaopEndeligSumProcent": 0.42,
            },
            "cprnr": "010190-0000",  # must be stripped
        },
        afkast_by_date={
            "2025-12-31": {
                "afkastLinier": [
                    {"contentId": "DL.AF01.C141", "opsparing": 870.0, "afkastBeloeb": 60.0},
                    {"contentId": "DL.AF01.C146", "opsparing": 30.0, "afkastBeloeb": 0.0},
                ]
            }
        },
        indbetaling={
            "indbetalingerPrMaaned": [
                {
                    "indbetalinger": [
                        {
                            "indbetalingsDato": "31.01.2026",
                            "fraDato": "01.01.2026",
                            "tilDato": "31.01.2026",
                            "beloeb": 100.0,
                            "firmaNavn": "Synthetic Employer A/S",
                        }
                    ]
                }
            ]
        },
        udbetalingsplan={
            "udbetalinger": [
                {
                    "aar": 2046,
                    "alder": 70,
                    "ratepension": 120000,
                    "livrente": 180000,
                    "offentligPension": 95000,
                    "efterSkatTotal": 260000,
                }
            ]
        },
    )

    dumped = bundle.model_dump(mode="json", by_alias=True)
    serialized = json.dumps(dumped)
    assert "010190-0000" not in serialized
    assert "Synthetic Employer" not in serialized
    assert "firmaNavn" not in serialized
    assert "cprnr" not in serialized

    parsed = parse_mit_pfa_bundle_data(dumped)
    assert len(parsed.products) == 2
    assert parsed.policy_summary is not None
    assert parsed.policy_summary.aaok_dkk == Decimal("3450.00")
    assert parsed.historical_balances[0].total_dkk == Decimal("900.00")
    assert parsed.policy_contributions[0].source == "employer"
    assert parsed.payout_projections[0].year == 2046


def test_synthesize_policy_contribution_id_is_stable() -> None:
    contrib = ParsedPolicyContribution(
        payment_date=date(2026, 1, 31),
        period_from=date(2026, 1, 1),
        period_to=date(2026, 1, 31),
        amount_dkk=Decimal("100.00"),
        source="employer",
    )
    first = synthesize_policy_contribution_id(policy_number="12-345-678", contribution=contrib)
    second = synthesize_policy_contribution_id(policy_number="12345678", contribution=contrib)
    assert first == second
    assert first.startswith("pfa:contrib:")


def test_render_browser_export_snippet_and_cli(capsys: pytest.CaptureFixture[str]) -> None:
    snippet = render_browser_export_snippet(year=2026)
    assert MIT_PFA_BUNDLE_SCHEMA in snippet
    assert 'credentials: "same-origin"' in snippet
    assert "/ds/api/temp/afkast/" in snippet
    assert "/ds/api/indbetaling/" in snippet

    exit_code = pfa_cli_main(["--print-export-snippet", "--year", "2026"])
    assert exit_code == 0
    out = capsys.readouterr().out
    assert MIT_PFA_BUNDLE_SCHEMA in out
