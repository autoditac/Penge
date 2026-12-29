"""Unit tests for the Wise thin wrapper and multi-currency account identity helpers."""

from __future__ import annotations

from datetime import date
from unittest.mock import MagicMock, patch

from penge.ingest.wise import __main__ as cli
from penge.ingest.wise.loader import PROVIDER, load_account, wise_account_name, wise_stable_key


def test_provider_slug_is_wise() -> None:
    assert PROVIDER == "wise"


def test_wise_stable_key_separates_currencies_sharing_a_hash() -> None:
    """Multi-currency Wise balances sharing one hash must get distinct stable keys."""
    eur_key = wise_stable_key("DE", "shared-hash-abc", "eur")
    dkk_key = wise_stable_key("DE", "shared-hash-abc", "DKK")
    assert eur_key == "DE:shared-hash-abc:EUR"
    assert dkk_key == "DE:shared-hash-abc:DKK"
    assert eur_key != dkk_key
    assert wise_stable_key("DE", None, "EUR") is None


def test_wise_account_name_disambiguates_currency_without_duplicating() -> None:
    assert wise_account_name(None, None, "EUR") == "Wise account (EUR)"
    assert wise_account_name("Wise", None, "dkk") == "Wise (DKK)"
    assert wise_account_name("Wise EUR Balance", None, "EUR") == "Wise EUR Balance"
    assert wise_account_name(None, "Current", "GBP") == "Current (GBP)"


def test_load_account_delegates_with_provider_wise() -> None:
    """``load_account`` must pass ``provider="wise"`` to the shared loader."""
    with patch("penge.ingest.wise.loader._load_account") as delegate:
        load_account(
            engine=MagicMock(),
            client=MagicMock(),
            account_uid="uid-wise-dkk",
            entity_name="Account Holder",
            account_name="Wise (DKK)",
            currency="DKK",
            iban="BE12345678901234",
            date_from=date(2026, 1, 1),
            date_to=date(2026, 12, 31),
            stable_key="DE:shared-hash-abc:DKK",
        )
    assert delegate.call_count == 1
    kwargs = delegate.call_args.kwargs
    assert kwargs["provider"] == "wise"
    assert kwargs["account_uid"] == "uid-wise-dkk"
    assert kwargs["entity_name"] == "Account Holder"
    assert kwargs["account_name"] == "Wise (DKK)"
    assert kwargs["currency"] == "DKK"
    assert kwargs["iban"] == "BE12345678901234"
    assert kwargs["date_from"] == date(2026, 1, 1)
    assert kwargs["date_to"] == date(2026, 12, 31)
    assert kwargs["stable_key"] == "DE:shared-hash-abc:DKK"


def test_cli_aspsp_constants() -> None:
    """CLI module hardcodes the production Wise ASPSP name and country."""
    assert cli.ASPSP_NAME == "Wise"
    assert cli.ASPSP_COUNTRY == "DE"
