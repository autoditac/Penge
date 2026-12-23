"""Fake Enable Banking client for connection tests.

Mirrors the subset of :class:`penge.ingest.enablebanking.client.Client`
the connections service uses, returning the real Pydantic models so the
loaders and mappers run unchanged. No HTTP, no signing key. Each method
can be primed to raise :class:`EnableBankingError` to exercise the
debug/error-recording paths.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from penge.ingest.enablebanking.client import EnableBankingError
from penge.ingest.enablebanking.models import (
    Access,
    AccountIdentification,
    AccountResource,
    Amount,
    Aspsp,
    AuthorizeSessionResponse,
    Balance,
    BalancesResponse,
    GetSessionResponse,
    SessionStatus,
    StartAuthorizationResponse,
    Transaction,
    TransactionsResponse,
)

# Relative so API responses keep reporting the fake consent as active.
VALID_UNTIL = datetime.now(UTC) + timedelta(days=180)


def _account(uid: str = "uid-1", identification_hash: str | None = None) -> AccountResource:
    return AccountResource(
        uid=uid,
        identification_hash=identification_hash,
        name="Synthetic Checking",
        product="Girokonto",
        currency="EUR",
        account_id=AccountIdentification(iban="DE89370400440532013000"),
    )


class FakeClient:
    """In-memory stand-in for the Enable Banking client."""

    def __init__(self) -> None:
        self.authorize_error: EnableBankingError | None = None
        self.get_session_error: EnableBankingError | None = None
        self.session_status: SessionStatus = "AUTHORIZED"
        self.session_accounts: list[AccountResource] = [_account()]
        self.aspsp_name: str = "GLS Gemeinschaftsbank"
        self.aspsp_country: str = "DE"
        self.requested_psu_types: list[str] = []
        self.requested_balances: list[bool] = []
        self.requested_transactions: list[bool] = []
        self.balance_calls: list[str] = []
        self.stable_entry_reference: str | None = None
        # When set, get_account_transactions returns one booked entry per
        # reference, all on the same date with the same amount.
        self.entry_references: list[str] = []
        # Per-account override of entry_references, keyed by account UID.
        self.entry_references_by_uid: dict[str, list[str]] = {}
        # Booking date per entry reference; others book on 2026-01-02.
        self.entry_booking_dates: dict[str, date] = {}
        # When set, get_account_transactions returns two booked entries that
        # share the same entry_reference, to exercise the upsert dedup path.
        self.duplicate_entry_reference: bool = False
        self.authorize_calls: int = 0
        # When set, get_account_transactions raises WRONG_TRANSACTIONS_PERIOD
        # for any date_from older than this many days, mimicking an ASPSP that
        # only serves a limited history on unattended repeat access.
        self.max_history_days: int | None = None
        # Records the date_from (ISO string) of each transactions call so
        # tests can assert which windows were attempted.
        self.transaction_windows: list[str | None] = []
        # When True, get_account_balances returns a booked balance with no
        # reference_date (and no last_change_date_time), mimicking GLS/EB/Lunar
        # via Enable Banking. The loader must still persist a snapshot, stamped
        # with today's date.
        self.balance_without_reference_date: bool = False
        self.fail_transactions_for_uid: str | None = None
        # Runs at the start of every transactions call, to interleave other
        # writes with an in-flight sync.
        self.on_transactions: Callable[[], None] | None = None
        # Runs inside authorize_session, before its result or error.
        self.on_authorize: Callable[[], None] | None = None

    # -- context manager ------------------------------------------------ #
    def __enter__(self) -> FakeClient:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def close(self) -> None:
        return None

    # -- AIS surface ---------------------------------------------------- #
    def start_authorization(
        self,
        *,
        aspsp_name: str,
        aspsp_country: str,
        redirect_url: str,
        valid_until: datetime,
        psu_type: str = "personal",
        state: str | None = None,
        balances: bool = True,
        transactions: bool = True,
    ) -> StartAuthorizationResponse:
        self.aspsp_name = aspsp_name
        self.aspsp_country = aspsp_country
        self.requested_psu_types.append(psu_type)
        self.requested_balances.append(balances)
        self.requested_transactions.append(transactions)
        return StartAuthorizationResponse(
            url=f"https://auth.example/start?state={state}",
            authorization_id="auth-123",
        )

    def authorize_session(self, code: str) -> AuthorizeSessionResponse:
        self.authorize_calls += 1
        if self.on_authorize is not None:
            self.on_authorize()
        if self.authorize_error is not None:
            raise self.authorize_error
        return AuthorizeSessionResponse(
            session_id="sess-123",
            accounts=self.session_accounts,
            aspsp=Aspsp(name=self.aspsp_name, country=self.aspsp_country),
            psu_type="personal",
            access=Access(valid_until=VALID_UNTIL),
        )

    def get_session(self, session_id: str) -> GetSessionResponse:
        _ = session_id
        if self.get_session_error is not None:
            raise self.get_session_error
        return GetSessionResponse(
            status=self.session_status,
            accounts=[a.uid for a in self.session_accounts if a.uid],
            accounts_data=self.session_accounts,
            aspsp=Aspsp(name=self.aspsp_name, country=self.aspsp_country),
            psu_type="personal",
            access=Access(valid_until=VALID_UNTIL),
            created=datetime.now(UTC) - timedelta(days=1),
            authorized=datetime.now(UTC) - timedelta(days=1),
        )

    def get_account_transactions(
        self,
        account_uid: str,
        *,
        date_from: str | None = None,
        date_to: str | None = None,
        transaction_status: str = "BOOK",
        strategy: str | None = None,
    ) -> TransactionsResponse:
        self.transaction_windows.append(date_from)
        if self.on_transactions is not None:
            self.on_transactions()
        if account_uid == self.fail_transactions_for_uid:
            raise EnableBankingError(
                502,
                {
                    "error": "SYNTHETIC_ACCOUNT_FAILURE",
                    "message": "Synthetic second account failure",
                },
            )
        if self.max_history_days is not None and date_from is not None:
            oldest_allowed = datetime.now(UTC).date() - timedelta(days=self.max_history_days)
            if date.fromisoformat(date_from) < oldest_allowed:
                raise EnableBankingError(
                    400,
                    {
                        "error": "WRONG_TRANSACTIONS_PERIOD",
                        "message": "Wrong transactions period requested",
                    },
                )
        references = (
            self.entry_references_by_uid.get(account_uid)
            or self.entry_references
            or [self.stable_entry_reference or f"{account_uid}-tx-1"]
        )
        txns = [
            Transaction(
                entry_reference=reference,
                transaction_amount=Amount(amount=Decimal("12.34"), currency="EUR"),
                credit_debit_indicator="DBIT",
                status="BOOK",
                booking_date=self.entry_booking_dates.get(reference, date(2026, 1, 2)),
                value_date=self.entry_booking_dates.get(reference, date(2026, 1, 2)),
                remittance_information=["synthetic"],
            )
            for reference in references
        ]
        if self.duplicate_entry_reference:
            # Same entry_reference, different amount: some ASPSPs do this
            # within a single page. The loader must collapse them instead of
            # crashing with ON CONFLICT DO UPDATE CardinalityViolation.
            txns.append(
                Transaction(
                    entry_reference=f"{account_uid}-tx-1",
                    transaction_amount=Amount(amount=Decimal("56.78"), currency="EUR"),
                    credit_debit_indicator="DBIT",
                    status="BOOK",
                    booking_date=date(2026, 1, 3),
                    value_date=date(2026, 1, 3),
                    remittance_information=["synthetic-dup"],
                )
            )
        return TransactionsResponse(transactions=txns)

    def get_account_balances(self, account_uid: str) -> BalancesResponse:
        self.balance_calls.append(account_uid)
        return BalancesResponse(
            balances=[
                Balance(
                    name="closing",
                    balance_amount=Amount(amount=Decimal("100.00"), currency="EUR"),
                    balance_type="CLBD",
                    reference_date=None
                    if self.balance_without_reference_date
                    else date(2026, 1, 2),
                )
            ]
        )


def eb_error(status_code: int, code: str, message: str) -> EnableBankingError:
    """Build an Enable Banking error with the production body shape."""
    return EnableBankingError(
        status_code,
        {"code": status_code, "message": message, "error": code, "detail": None},
    )
