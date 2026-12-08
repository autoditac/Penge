"""add default household classification signals

Persist the bank-provided merchant category code and bank transaction code on
canonical transactions and allow audited ``default`` household classifications
(ADR-0060). Downgrade deletes default classifications because they are
re-derivable from source facts; manual and rule decisions and the append-only
audit history stay untouched.

Revision ID: b54348aa9275
Revises: cb332a4e91df
Create Date: 2026-12-07 21:48:09.914603

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b54348aa9275"
down_revision: str | None = "cb332a4e91df"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_DEFAULT_ROWS = "select transaction_id from household_classification where provenance = 'default'"


def upgrade() -> None:
    op.add_column("transaction", sa.Column("merchant_category_code", sa.String(4)))
    op.add_column("transaction", sa.Column("bank_transaction_code", sa.String(100)))
    op.add_column("transaction", sa.Column("bank_transaction_sub_code", sa.String(100)))
    op.add_column("household_classification", sa.Column("default_source", sa.String(20)))
    op.drop_constraint(
        "ck_household_classification__provenance", "household_classification", type_="check"
    )
    op.create_check_constraint(
        "ck_household_classification__provenance",
        "household_classification",
        "provenance in ('manual','rule','default')",
    )
    op.create_check_constraint(
        "ck_household_classification__default_source",
        "household_classification",
        "(provenance = 'default' and default_source is not null"
        " and default_source in ('bank_code','mcc','reference','keyword'))"
        " or (provenance <> 'default' and default_source is null)",
    )


def downgrade() -> None:
    for table in (
        "household_payment_detail_link",
        "household_transaction_link",
        "household_allocation",
    ):
        op.execute(f"delete from {table} where transaction_id in ({_DEFAULT_ROWS})")
    op.execute("delete from household_classification where provenance = 'default'")
    op.drop_constraint(
        "ck_household_classification__default_source", "household_classification", type_="check"
    )
    op.drop_constraint(
        "ck_household_classification__provenance", "household_classification", type_="check"
    )
    op.create_check_constraint(
        "ck_household_classification__provenance",
        "household_classification",
        "provenance in ('manual','rule')",
    )
    op.drop_column("household_classification", "default_source")
    op.drop_column("transaction", "bank_transaction_sub_code")
    op.drop_column("transaction", "bank_transaction_code")
    op.drop_column("transaction", "merchant_category_code")
