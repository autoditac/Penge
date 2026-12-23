"""Service layer: link / authorize / sync orchestration.

Wraps the Enable Banking client and the per-bank connectors, persists
connection state, and converts upstream failures into a small set of
typed errors carrying a **sanitised** debug payload (status code,
machine error code, generic message) — never IBANs, names, or amounts.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING

from penge.api.connections import store
from penge.api.connections.provider import get_provider
from penge.ingest.enablebanking.client import EnableBankingError, default_consent_until
from penge.ingest.enablebanking.loader import AccountIdentityError
from penge.ingest.paypal.loader import PayPalDetailMappingError
from penge.web.mask import mask_iban

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine

    from penge.api.connections.provider import Provider
    from penge.ingest.enablebanking.client import Client
    from penge.ingest.enablebanking.models import AccountResource, GetSessionResponse

log = logging.getLogger("penge.api.connections")

DEFAULT_CONSENT_DAYS = 180
DEFAULT_HISTORY_DAYS = 365

# Enable Banking error code an ASPSP returns when the requested
# ``date_from`` reaches further back than it currently permits. Under
# PSD2 a bank typically serves the full history only on the first access
# right after Strong Customer Authentication, then limits unattended
# repeat access to a shorter window (commonly 90 days). We fall back to
# progressively narrower windows so a routine sync keeps the connection
# up to date; older history is already persisted from the initial sync
# and the transaction upsert is idempotent, so nothing is lost.
WRONG_TRANSACTIONS_PERIOD = "WRONG_TRANSACTIONS_PERIOD"
HISTORY_FALLBACK_DAYS: tuple[int, ...] = (90, 30)

_SESSION_AUTHORIZED = "AUTHORIZED"


@dataclass(frozen=True, slots=True)
class ConnectionError(Exception):
    """A link/authorize/sync failure with a sanitised debug payload."""

    step: str
    message: str
    status_code: int | None = None
    code: str | None = None
    not_found: bool = False

    def as_error_payload(self) -> dict[str, object]:
        """Serialise for the ``last_error`` JSONB column."""
        payload: dict[str, object] = {
            "step": self.step,
            "message": self.message,
            "at": datetime.now(UTC).isoformat(),
        }
        if self.status_code is not None:
            payload["status_code"] = self.status_code
        if self.code is not None:
            payload["code"] = self.code
        return payload


def _eb_message(body: object) -> tuple[str | None, str]:
    """Extract ``(error_code, message)`` from an Enable Banking error body."""
    if isinstance(body, dict):
        code = body.get("error")
        message = body.get("message") or body.get("detail") or "Enable Banking error"
        return (str(code) if code is not None else None, str(message))
    return (None, str(body))


def _from_eb_error(step: str, exc: EnableBankingError) -> ConnectionError:
    code, message = _eb_message(exc.body)
    return ConnectionError(
        step=step,
        message=message,
        status_code=exc.status_code,
        code=code,
    )


def _account_snapshot(accounts: list[AccountResource]) -> list[dict[str, object]]:
    """Build the non-sensitive account snapshot stored on the connection."""
    snapshot: list[dict[str, object]] = []
    for acct in accounts:
        iban = acct.account_id.iban if acct.account_id else None
        snapshot.append(
            {
                "name": acct.name,
                "iban_masked": mask_iban(iban) or None,
                "currency": acct.currency,
                "product": acct.product,
            }
        )
    return snapshot


@dataclass(frozen=True, slots=True)
class _ConsentStart:
    state: str
    authorization_id: str
    consent_url: str
    valid_until: datetime


def _start_consent(
    client: Client,
    provider: Provider,
    *,
    redirect_url: str,
    step: str,
) -> _ConsentStart:
    state = str(uuid.uuid4())
    valid_until = default_consent_until(days=DEFAULT_CONSENT_DAYS)
    try:
        resp = client.start_authorization(
            aspsp_name=provider.aspsp_name,
            aspsp_country=provider.aspsp_country,
            redirect_url=redirect_url,
            valid_until=valid_until,
            psu_type=provider.psu_type,
            balances=provider.request_balances,
            transactions=provider.request_transactions,
            state=state,
        )
    except EnableBankingError as exc:
        raise _from_eb_error(step, exc) from exc
    return _ConsentStart(
        state=state,
        authorization_id=resp.authorization_id,
        consent_url=resp.url,
        valid_until=valid_until,
    )


def start_link(
    engine: Engine,
    client: Client,
    *,
    redirect_url: str,
    provider_slug: str,
    entity_name: str,
) -> tuple[store.ConnectionRecord, str]:
    """Begin a consent: persist a ``linking`` row and return the consent URL."""
    provider = get_provider(provider_slug)
    if provider is None:
        raise ConnectionError(step="link", message=f"unknown provider '{provider_slug}'")

    consent = _start_consent(client, provider, redirect_url=redirect_url, step="link")
    record = store.create_linking(
        engine,
        provider=provider.slug,
        aspsp_name=provider.aspsp_name,
        aspsp_country=provider.aspsp_country,
        entity_name=entity_name,
        state=consent.state,
        authorization_id=consent.authorization_id,
        valid_until=consent.valid_until,
    )
    log.info("connection link started provider=%s id=%s", provider.slug, record.id)
    return record, consent.consent_url


@dataclass(frozen=True, slots=True)
class RenewalStart:
    """A renewal consent awaiting the bank's redirect ``code``."""

    record: store.ConnectionRecord
    consent_url: str
    state: str
    valid_until: datetime


def start_renewal(
    engine: Engine,
    client: Client,
    *,
    redirect_url: str,
    connection_id: uuid.UUID,
) -> RenewalStart:
    """Begin a new consent for an existing connection, keeping its identity.

    Authorizing the returned ``state`` replaces the session on the same
    row, so the connection keeps its history and the loader keeps the
    same accounts (ADR-0064).
    """
    record = store.get_connection(engine, connection_id)
    if record is None:
        raise ConnectionError(step="renew", message="connection not found", not_found=True)
    provider = get_provider(record.provider)
    if provider is None:
        raise ConnectionError(step="renew", message=f"unknown provider '{record.provider}'")

    consent = _start_consent(client, provider, redirect_url=redirect_url, step="renew")
    renewed = store.begin_renewal(
        engine,
        record.id,
        state=consent.state,
        authorization_id=consent.authorization_id,
    )
    log.info("connection renewal started provider=%s id=%s", provider.slug, record.id)
    return RenewalStart(
        record=renewed,
        consent_url=consent.consent_url,
        state=consent.state,
        valid_until=consent.valid_until,
    )


def effective_status(record: store.ConnectionRecord, *, now: datetime | None = None) -> str:
    """Report an authorized connection whose consent window has passed as expired.

    The scheduled refresh skips such rows without contacting the bank,
    so their stored status would otherwise stay ``authorized``.
    """
    if (
        record.status == store.STATUS_AUTHORIZED
        and record.valid_until is not None
        and record.valid_until <= (now or datetime.now(UTC))
    ):
        return store.STATUS_EXPIRED
    return record.status


def _resolve_pending(
    engine: Engine,
    *,
    state: str | None,
    aspsp_name: str,
) -> store.ConnectionRecord | None:
    """Find the ``linking`` connection a callback code belongs to.

    Prefers the CSRF ``state`` (exact match). When the callback did not
    carry state, fall back to a pending connection for the same ASPSP
    **only when exactly one** is in-flight: with several concurrent
    links for the same bank, guessing could bind the code to the wrong
    connection, so the caller is required to supply ``state`` instead.
    """
    if state:
        return store.get_by_state(engine, state)
    candidates = [
        record
        for record in store.list_connections(engine)
        if record.status == store.STATUS_LINKING and record.aspsp_name == aspsp_name
    ]
    if len(candidates) == 1:
        return candidates[0]
    return None


def authorize(
    engine: Engine,
    client: Client,
    *,
    code: str,
    state: str | None,
) -> store.ConnectionRecord:
    """Exchange the redirect ``code`` for a session and persist it.

    The Enable Banking ``code`` is single-use: ``POST /sessions`` consumes
    it and a second exchange returns ``ALREADY_AUTHORIZED``. When the caller
    supplies the CSRF ``state`` we therefore bind it to the pending
    connection **before** spending the code, so a mismatched or stale state
    fails without burning the code (which would otherwise orphan the EB
    session and leave the connection un-recoverable). Only a row that is
    still ``linking`` counts as pending: ``record_error`` keeps the old
    ``state`` on failed rows, so without this guard a stale ``error`` row
    could match a freshly issued code, spend it, and bind the session to the
    wrong (non-linking) connection. The stateless fallback still has to call
    EB first, because the ASPSP name needed to disambiguate concurrent links
    is only known from the session response.
    """
    pending = store.get_by_state(engine, state) if state else None
    if pending is not None and pending.status != store.STATUS_LINKING:
        pending = None
    if state and pending is None:
        raise ConnectionError(
            step="authorize",
            message="no pending connection matched this consent state",
            not_found=True,
        )

    try:
        resp = client.authorize_session(code)
    except EnableBankingError as exc:
        err = _from_eb_error("authorize", exc)
        if pending is not None:
            store.record_error(
                engine,
                pending.id,
                error=err.as_error_payload(),
                expected_state=pending.state,
            )
        raise err from exc

    if pending is None:
        pending = _resolve_pending(engine, state=None, aspsp_name=resp.aspsp.name)
    if pending is None:
        raise ConnectionError(
            step="authorize",
            message=(
                "could not unambiguously match this consent; retry with the "
                "?state= value from the callback"
            ),
            not_found=True,
        )

    record = store.mark_authorized(
        engine,
        pending.id,
        session_id=resp.session_id,
        valid_until=resp.access.valid_until,
        accounts=_account_snapshot(resp.accounts),
        expected_state=pending.state,
    )
    if record is None:
        raise ConnectionError(
            step="authorize",
            message="a newer consent replaced this one; complete the newer consent",
        )
    log.info("connection authorized provider=%s id=%s", record.provider, record.id)
    return record


@dataclass(frozen=True, slots=True)
class SyncOutcome:
    """Counts produced by a sync run."""

    record: store.ConnectionRecord
    transactions: int
    holding_snapshots: int
    writes: int
    payment_details: int = 0


@dataclass(slots=True)
class _WriteObserver:
    callback: Callable[[int], None] | None
    total: int = 0

    def __call__(self, write_count: int) -> None:
        self.total += write_count
        if self.callback is not None:
            self.callback(write_count)


def _history_windows(days: int) -> list[int]:
    """The requested window plus any strictly narrower fallback windows.

    Used to recover from an ASPSP rejecting an over-long ``date_from``
    with ``WRONG_TRANSACTIONS_PERIOD`` on unattended repeat access.
    """
    return [days, *[w for w in HISTORY_FALLBACK_DAYS if w < days]]


def _provider_for_sync(engine: Engine, record: store.ConnectionRecord) -> Provider:
    provider = get_provider(record.provider)
    if provider is not None and provider.sync_account is not None:
        return provider
    message = (
        f"unknown provider '{record.provider}'"
        if provider is None
        else "detail-only provider sync is not configured"
    )
    err = ConnectionError(step="sync", message=message)
    store.record_error(
        engine,
        record.id,
        error=err.as_error_payload(),
        status=record.status,
        is_sync=True,
        sync_session_id=record.session_id,
    )
    raise err


def _ensure_payment_detail_consent(
    engine: Engine,
    provider: Provider,
    record: store.ConnectionRecord,
) -> None:
    """Reject an expired detail-source consent before contacting the ASPSP."""
    if provider.data_role != "payment_detail":
        return
    if record.valid_until is not None and record.valid_until > datetime.now(UTC):
        return

    err = ConnectionError(step="sync", message="consent has expired; re-consent required")
    store.record_error(
        engine,
        record.id,
        error=err.as_error_payload(),
        status=store.STATUS_EXPIRED,
        is_sync=True,
        sync_session_id=record.session_id,
    )
    raise err


def _authorized_session(
    engine: Engine,
    client: Client,
    record: store.ConnectionRecord,
    session_id: str,
) -> GetSessionResponse:
    """Fetch an active session or record its sanitized failure."""
    try:
        session = client.get_session(session_id)
    except EnableBankingError as exc:
        err = _from_eb_error("sync", exc)
        store.record_error(
            engine,
            record.id,
            error=err.as_error_payload(),
            status=record.status,
            is_sync=True,
            sync_session_id=record.session_id,
        )
        raise err from exc

    if session.status != _SESSION_AUTHORIZED:
        err = ConnectionError(
            step="sync",
            message=f"session status is {session.status}; re-consent required",
        )
        store.record_error(
            engine,
            record.id,
            error=err.as_error_payload(),
            status=store.STATUS_EXPIRED,
            is_sync=True,
            sync_session_id=record.session_id,
        )
        raise err
    return session


def _sync_accounts(
    engine: Engine,
    provider: Provider,
    *,
    client: Client,
    connection_id: uuid.UUID,
    accounts: list[AccountResource],
    entity_name: str,
    date_from: date,
    date_to: date,
    on_write: Callable[[int], None] | None,
) -> tuple[int, int, int, int]:
    """Sync each account and return `(txns, snapshots, details, writes)`.

    Raises :class:`EnableBankingError` unchanged so the caller can decide
    whether to retry with a narrower window or record the failure.
    """
    total_txn = 0
    total_snap = 0
    total_details = 0
    total_writes = 0
    sync_account = provider.sync_account
    if sync_account is None:
        raise RuntimeError("provider has no configured sync adapter")
    session_uids = frozenset(acct.uid for acct in accounts if acct.uid is not None)
    for acct in accounts:
        result = sync_account(
            engine,
            client=client,
            account=acct,
            connection_id=connection_id,
            entity_name=entity_name,
            date_from=date_from,
            date_to=date_to,
            session_uids=session_uids,
        )
        total_txn += result.transactions
        total_snap += result.holding_snapshots
        total_details += result.payment_details
        total_writes += result.writes
        if result.writes > 0 and on_write is not None:
            on_write(result.writes)
    return total_txn, total_snap, total_details, total_writes


def sync(
    engine: Engine,
    client: Client,
    *,
    connection_id: uuid.UUID,
    days: int = DEFAULT_HISTORY_DAYS,
    on_write: Callable[[int], None] | None = None,
) -> SyncOutcome:
    """Pull transactions + balances for every account on the connection."""
    record = store.get_connection(engine, connection_id)
    if record is None:
        raise ConnectionError(step="sync", message="connection not found", not_found=True)

    provider = _provider_for_sync(engine, record)

    if not record.session_id:
        err = ConnectionError(step="sync", message="connection is not authorized yet")
        store.record_error(
            engine,
            record.id,
            error=err.as_error_payload(),
            status=record.status,
            is_sync=True,
            sync_session_id=record.session_id,
        )
        raise err

    _ensure_payment_detail_consent(engine, provider, record)

    session = _authorized_session(engine, client, record, record.session_id)

    today = datetime.now(UTC).date()
    date_to = today
    selected = [a for a in session.accounts_data if a.uid is not None]
    if not selected:
        err = ConnectionError(step="sync", message="no accounts to sync on this session")
        store.record_error(
            engine,
            record.id,
            error=err.as_error_payload(),
            status=record.status,
            is_sync=True,
            sync_session_id=record.session_id,
        )
        raise err

    windows = _history_windows(days)
    total_txn = 0
    total_snap = 0
    total_details = 0
    write_observer = _WriteObserver(on_write)

    for index, window in enumerate(windows):
        date_from = today - timedelta(days=window)
        try:
            total_txn, total_snap, total_details, _ = _sync_accounts(
                engine,
                provider,
                client=client,
                connection_id=record.id,
                accounts=selected,
                entity_name=record.entity_name,
                date_from=date_from,
                date_to=date_to,
                on_write=write_observer,
            )
        except PayPalDetailMappingError as exc:
            err = _record_payment_mapping_error(engine, record, exc)
            raise err from exc
        except AccountIdentityError as exc:
            err = ConnectionError(step="sync", message=str(exc))
            store.record_error(
                engine,
                record.id,
                error=err.as_error_payload(),
                status=record.status,
                is_sync=True,
                sync_session_id=record.session_id,
            )
            raise err from exc
        except EnableBankingError as exc:
            code, _ = _eb_message(exc.body)
            is_last = index == len(windows) - 1
            if code == WRONG_TRANSACTIONS_PERIOD and not is_last:
                log.warning(
                    "connection %s: ASPSP rejected %d-day history window, retrying with %d days",
                    record.id,
                    window,
                    windows[index + 1],
                )
                continue
            err = _from_eb_error("sync", exc)
            store.record_error(
                engine,
                record.id,
                error=err.as_error_payload(),
                status=record.status,
                is_sync=True,
                sync_session_id=record.session_id,
            )
            raise err from exc
        else:
            if window != days:
                log.warning(
                    "connection %s: synced with reduced %d-day window "
                    "(ASPSP rejected the requested %d days)",
                    record.id,
                    window,
                    days,
                )
            break

    updated = store.record_sync_ok(
        engine,
        record.id,
        accounts=_account_snapshot(selected),
        session_id=record.session_id,
    )
    log.info(
        "connection synced provider=%s id=%s txns=%d snapshots=%d",
        record.provider,
        record.id,
        total_txn,
        total_snap,
    )
    return SyncOutcome(
        record=updated,
        transactions=total_txn,
        holding_snapshots=total_snap,
        writes=write_observer.total,
        payment_details=total_details,
    )


def _record_payment_mapping_error(
    engine: Engine,
    record: store.ConnectionRecord,
    exc: PayPalDetailMappingError,
) -> ConnectionError:
    """Persist a safe source-data error without including provider payloads."""
    err = ConnectionError(
        step="sync",
        message=str(exc),
        code="INVALID_PAYMENT_DETAIL",
    )
    store.record_error(
        engine,
        record.id,
        error=err.as_error_payload(),
        status=record.status,
        is_sync=True,
        sync_session_id=record.session_id,
    )
    return err


__all__ = [
    "DEFAULT_CONSENT_DAYS",
    "DEFAULT_HISTORY_DAYS",
    "HISTORY_FALLBACK_DAYS",
    "WRONG_TRANSACTIONS_PERIOD",
    "ConnectionError",
    "RenewalStart",
    "SyncOutcome",
    "authorize",
    "effective_status",
    "start_link",
    "start_renewal",
    "sync",
]
