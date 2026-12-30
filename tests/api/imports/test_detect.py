"""Source auto-detection tests (no database required)."""

from __future__ import annotations

import json
from pathlib import Path

from reportlab.pdfgen.canvas import Canvas

from penge.api.imports.detect import (
    SOURCE_GROWNEY,
    SOURCE_MANUAL_BALANCES,
    SOURCE_NORDNET_BUNDLE,
    SOURCE_NORDNET_HOLDINGS,
    SOURCE_NORDNET_TRANSACTIONS,
    SOURCE_PFA,
    detect_source,
)
from tests.ingest.nordnet._fixture_builders import (
    HLD_HEADER,
    TXN_HEADER,
    hld_row,
    txn_row,
    write_nordnet_csv,
)

GROWNEY_PDF = (
    Path(__file__).resolve().parents[2] / "ingest" / "growney" / "fixtures"
) / "sample_depotauszug.pdf"
PFA_PDF = (
    Path(__file__).resolve().parents[2] / "ingest" / "pfa" / "fixtures"
) / "sample_pensionsoversigt.pdf"


def test_detects_nordnet_transactions_csv(tmp_path: Path) -> None:
    path = tmp_path / "transactions-export.csv"
    write_nordnet_csv(
        path,
        [
            TXN_HEADER,
            txn_row(
                id_="100",
                book_date="2026-05-02",
                depot="99999990",
                type_="INDBETALING",
                amount_ccy="DKK",
                amount="1.000",
            ),
        ],
    )
    assert detect_source(path) == SOURCE_NORDNET_TRANSACTIONS


def test_detects_nordnet_holdings_csv(tmp_path: Path) -> None:
    path = tmp_path / "Depotoversigt for kontonummer 99999990, 7.5.2026.csv"
    write_nordnet_csv(
        path,
        [
            HLD_HEADER,
            hld_row(name="Synthetic ETF", currency="DKK", quantity="10"),
        ],
    )
    assert detect_source(path) == SOURCE_NORDNET_HOLDINGS


def test_detects_growney_pdf() -> None:
    assert detect_source(GROWNEY_PDF) == SOURCE_GROWNEY


def test_detects_pfa_pdf() -> None:
    assert detect_source(PFA_PDF) == SOURCE_PFA


def test_detects_portal_marker_on_later_pdf_page(tmp_path: Path) -> None:
    path = tmp_path / "portal.pdf"
    pdf = Canvas(str(path))
    pdf.drawString(30, 800, "Opsparingsoversigt")
    pdf.drawString(30, 780, "Pensionsordning 12345678")
    pdf.showPage()
    pdf.drawString(30, 800, "KundeKapital")
    pdf.save()

    assert detect_source(path) == SOURCE_PFA


def test_detects_manual_balances_json(tmp_path: Path) -> None:
    path = tmp_path / "balances.json"
    path.write_text(
        json.dumps(
            {
                "balances": [
                    {
                        "entity": "Owner A",
                        "account_name": "Cash",
                        "currency": "EUR",
                        "as_of": "2026-06-01",
                        "balance": "123.45",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    assert detect_source(path) == SOURCE_MANUAL_BALANCES


def test_detects_mit_pfa_json_bundle(tmp_path: Path) -> None:
    path = tmp_path / "mit-pfa-bundle-2026-12-30.json"
    path.write_text(
        json.dumps(
            {
                "schema": "penge.mit-pfa-bundle.v1",
                "policy_number": "12345678",
                "as_of": "2026-12-30",
                "products": [
                    {"scheme_kind": "ratepension", "balance_dkk": "800.00"},
                ],
            }
        ),
        encoding="utf-8",
    )
    assert detect_source(path) == SOURCE_PFA


def test_detects_nordnet_json_bundle(tmp_path: Path) -> None:
    path = tmp_path / "nordnet-bundle-2026-12-30.json"
    path.write_text(
        json.dumps(
            {
                "schema": "penge.nordnet-bundle.v1",
                "as_of": "2026-12-30",
                "cash_balances": [
                    {
                        "account_number": "99999990",
                        "currency": "DKK",
                        "saldo": "100.00",
                        "as_of": "2026-12-30",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    assert detect_source(path) == SOURCE_NORDNET_BUNDLE


def test_unknown_text_file_detects_nothing(tmp_path: Path) -> None:
    path = tmp_path / "notes.txt"
    path.write_text("just some notes, not a statement", encoding="utf-8")
    assert detect_source(path) is None


def test_json_without_balances_key_detects_nothing(tmp_path: Path) -> None:
    path = tmp_path / "other.json"
    path.write_text(json.dumps({"accounts": []}), encoding="utf-8")
    assert detect_source(path) is None
