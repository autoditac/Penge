"""Persistence for bank connections (Enable Banking consents).

SQLAlchemy Core against the ``bank_connection`` table from migration
``0006_add_bank_connection``. The table is declared statically (the
migration is the source of truth for DDL). All writes use the
write-enabled engine from :mod:`penge.api.imports.engine`; the
read-only API engine (ADR-0035) is never used here.

Re-using a stored connection is what lets a sync run without a fresh
consent: an Enable Banking session is valid for the consent window
(~180 days), so only an expired/revoked session forces re-linking.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine, Row

STATUS_LINKING = "linking"
STATUS_AUTHORIZED = "authorized"
STATUS_EXPIRED = "expired"
STATUS_ERROR = "error"

SYNC_STATUS_OK = "ok"
SYNC_STATUS_ERROR = "error"

_metadata = sa.MetaData()

bank_connection_table = sa.Table(
    "bank_connection",
    _metadata,
    sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
    sa.Column("provider", sa.Text, nullable=False),
    sa.Column("aspsp_name", sa.Text, nullable=False),
    sa.Column("aspsp_country", sa.CHAR(2), nullable=False),
    sa.Column("entity_name", sa.Text, nullable=False),
    sa.Column("status", sa.Text, nullable=False),
    sa.Column("state", sa.Text, nullable=True),
    sa.Column("authorization_id", sa.Text, nullable=True),
    sa.Column("session_id", sa.Text, nullable=True),
    sa.Column("valid_until", sa.DateTime(timezone=True), nullable=True),
    sa.Column("accounts", postgresql.JSONB, nullable=False),
    sa.Column("last_sync_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("last_sync_status", sa.Text, nullable=True),
    sa.Column("last_error", postgresql.JSONB, nullable=True),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
)


@dataclass(frozen=True, slots=True)
class ConnectionRecord:
    """One ``bank_connection`` row as a typed Python object."""

    id: uuid.UUID
    provider: str
    aspsp_name: str
    aspsp_country: str
    entity_name: str
    status: str
    state: str | None
    authorization_id: str | None
    session_id: str | None
    valid_until: datetime | None
    accounts: list[dict[str, object]]
    last_sync_at: datetime | None
    last_sync_status: str | None
    last_error: dict[str, object] | None
    created_at: datetime
    updated_at: datetime


def _record(row: Row[tuple[object, ...]]) -> ConnectionRecord:
    m = row._mapping
    raw_accounts = m["accounts"]
    accounts = list(raw_accounts) if isinstance(raw_accounts, list) else []
    raw_error = m["last_error"]
    last_error = raw_error if isinstance(raw_error, dict) else None
    return ConnectionRecord(
        id=m["id"],
        provider=m["provider"],
        aspsp_name=m["aspsp_name"],
        aspsp_country=m["aspsp_country"],
        entity_name=m["entity_name"],
        status=m["status"],
        state=m["state"],
        authorization_id=m["authorization_id"],
        session_id=m["session_id"],
        valid_until=m["valid_until"],
        accounts=accounts,
        last_sync_at=m["last_sync_at"],
        last_sync_status=m["last_sync_status"],
        last_error=last_error,
        created_at=m["created_at"],
        updated_at=m["updated_at"],
    )


def create_linking(
    engine: Engine,
    *,
    provider: str,
    aspsp_name: str,
    aspsp_country: str,
    entity_name: str,
    state: str,
    authorization_id: str,
    valid_until: datetime,
) -> ConnectionRecord:
    """Insert a ``linking`` connection awaiting the redirect ``code``."""
    now = datetime.now(UTC)
    stmt = (
        sa.insert(bank_connection_table)
        .values(
            id=uuid.uuid4(),
            provider=provider,
            aspsp_name=aspsp_name,
            aspsp_country=aspsp_country,
            entity_name=entity_name,
            status=STATUS_LINKING,
            state=state,
            authorization_id=authorization_id,
            session_id=None,
            valid_until=valid_until,
            accounts=[],
            last_sync_at=None,
            last_sync_status=None,
            last_error=None,
            created_at=now,
            updated_at=now,
        )
        .returning(bank_connection_table)
    )
    with engine.begin() as conn:
        return _record(conn.execute(stmt).one())


def list_connections(engine: Engine) -> list[ConnectionRecord]:
    """Return all connections, newest first."""
    stmt = sa.select(bank_connection_table).order_by(bank_connection_table.c.created_at.desc())
    with engine.connect() as conn:
        return [_record(row) for row in conn.execute(stmt)]


def list_eligible_connections(
    engine: Engine,
    *,
    as_of: datetime | None = None,
) -> list[ConnectionRecord]:
    """Return authorized, non-expired connections in deterministic order."""
    cutoff = as_of or datetime.now(UTC)
    stmt = (
        sa.select(bank_connection_table)
        .where(
            bank_connection_table.c.status == STATUS_AUTHORIZED,
            bank_connection_table.c.session_id.is_not(None),
            bank_connection_table.c.valid_until.is_not(None),
            bank_connection_table.c.valid_until > cutoff,
        )
        .order_by(bank_connection_table.c.created_at, bank_connection_table.c.id)
    )
    with engine.connect() as conn:
        return [_record(row) for row in conn.execute(stmt)]


def get_connection(engine: Engine, connection_id: uuid.UUID) -> ConnectionRecord | None:
    """Return one connection by id, or ``None``."""
    stmt = sa.select(bank_connection_table).where(bank_connection_table.c.id == connection_id)
    with engine.connect() as conn:
        row = conn.execute(stmt).one_or_none()
    return _record(row) if row is not None else None


def get_by_state(engine: Engine, state: str) -> ConnectionRecord | None:
    """Return the pending connection matching the CSRF ``state``."""
    stmt = sa.select(bank_connection_table).where(bank_connection_table.c.state == state)
    with engine.connect() as conn:
        row = conn.execute(stmt).one_or_none()
    return _record(row) if row is not None else None


def begin_renewal(
    engine: Engine,
    connection_id: uuid.UUID,
    *,
    state: str,
    authorization_id: str,
) -> ConnectionRecord:
    """Put an existing connection back into ``linking`` for a new consent.

    The previous session, accounts, and validity stay in place until
    :func:`mark_authorized` replaces them, so an abandoned renewal loses
    nothing; the scheduled refresh skips the row while it is ``linking``.
    """
    stmt = (
        sa.update(bank_connection_table)
        .where(bank_connection_table.c.id == connection_id)
        .values(
            status=STATUS_LINKING,
            state=state,
            authorization_id=authorization_id,
            last_error=None,
            updated_at=datetime.now(UTC),
        )
        .returning(bank_connection_table)
    )
    with engine.begin() as conn:
        return _record(conn.execute(stmt).one())


def mark_authorized(
    engine: Engine,
    connection_id: uuid.UUID,
    *,
    session_id: str,
    valid_until: datetime,
    accounts: list[dict[str, object]],
    expected_state: str | None = None,
) -> ConnectionRecord | None:
    """Store the session id + authorised accounts after SCA succeeds.

    With ``expected_state`` the session is stored only while that consent
    state is still pending; ``None`` means a newer renewal replaced it.
    """
    stmt = sa.update(bank_connection_table).where(bank_connection_table.c.id == connection_id)
    if expected_state is not None:
        stmt = stmt.where(bank_connection_table.c.state == expected_state)
    stmt = stmt.values(
        status=STATUS_AUTHORIZED,
        session_id=session_id,
        valid_until=valid_until,
        accounts=accounts,
        state=None,
        last_error=None,
        updated_at=datetime.now(UTC),
    ).returning(bank_connection_table)
    with engine.begin() as conn:
        row = conn.execute(stmt).one_or_none()
    return None if row is None else _record(row)


def _apply_guarded(
    engine: Engine,
    connection_id: uuid.UUID,
    values: dict[str, object],
    *guards: sa.ColumnElement[bool],
) -> ConnectionRecord:
    # Write only while the guards hold; otherwise keep and return the row as
    # a newer consent left it.
    stmt = sa.update(bank_connection_table).where(
        bank_connection_table.c.id == connection_id, *guards
    )
    with engine.begin() as conn:
        row = conn.execute(stmt.values(**values).returning(bank_connection_table)).one_or_none()
        if row is None:
            row = conn.execute(
                sa.select(bank_connection_table).where(bank_connection_table.c.id == connection_id)
            ).one()
        return _record(row)


def _session_guard(session_id: str | None) -> list[sa.ColumnElement[bool]]:
    # A sync result belongs to the session it used: once a renewal has
    # installed a new session, a late result of the old one is dropped.
    if session_id is None:
        return []
    return [bank_connection_table.c.session_id == session_id]


def record_sync_ok(
    engine: Engine,
    connection_id: uuid.UUID,
    *,
    accounts: list[dict[str, object]] | None = None,
    session_id: str | None = None,
) -> ConnectionRecord:
    """Record a successful sync; optionally refresh the account snapshot.

    A pending renewal stays ``linking`` so its consent state remains
    redeemable when the old session is synced in the meantime. With
    ``session_id`` the result is applied only while that session is stored.
    """
    now = datetime.now(UTC)
    values: dict[str, object] = {
        "status": sa.case(
            (bank_connection_table.c.status == STATUS_LINKING, STATUS_LINKING),
            else_=STATUS_AUTHORIZED,
        ),
        "last_sync_at": now,
        "last_sync_status": SYNC_STATUS_OK,
        "last_error": None,
        "updated_at": now,
    }
    if accounts is not None:
        values["accounts"] = accounts
    return _apply_guarded(engine, connection_id, values, *_session_guard(session_id))


def record_error(
    engine: Engine,
    connection_id: uuid.UUID,
    *,
    error: dict[str, object],
    status: str = STATUS_ERROR,
    is_sync: bool = False,
    sync_session_id: str | None = None,
    expected_state: str | None = None,
) -> ConnectionRecord:
    """Record a sanitised error payload for debugging a failed step.

    A sync failure never ends a pending renewal: the row's current
    ``linking`` status is kept atomically, even when the sync read the
    row before the renewal started. With ``sync_session_id`` the failure
    is recorded only while that session is still stored; with
    ``expected_state`` only while that consent state is still pending.
    """
    now = datetime.now(UTC)
    values: dict[str, object] = {
        "status": status,
        "last_error": error,
        "updated_at": now,
    }
    if is_sync:
        values["status"] = sa.case(
            (bank_connection_table.c.status == STATUS_LINKING, STATUS_LINKING),
            else_=status,
        )
        values["last_sync_at"] = now
        values["last_sync_status"] = SYNC_STATUS_ERROR
    guards = _session_guard(sync_session_id) if is_sync else []
    if expected_state is not None:
        guards.append(bank_connection_table.c.state == expected_state)
    return _apply_guarded(engine, connection_id, values, *guards)


__all__ = [
    "STATUS_AUTHORIZED",
    "STATUS_ERROR",
    "STATUS_EXPIRED",
    "STATUS_LINKING",
    "SYNC_STATUS_ERROR",
    "SYNC_STATUS_OK",
    "ConnectionRecord",
    "bank_connection_table",
    "begin_renewal",
    "create_linking",
    "get_by_state",
    "get_connection",
    "list_connections",
    "list_eligible_connections",
    "mark_authorized",
    "record_error",
    "record_sync_ok",
]
