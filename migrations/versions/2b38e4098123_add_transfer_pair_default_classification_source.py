"""add transfer_pair default classification source

Allow automatic default classifications with ``default_source = 'transfer_pair'``
for own-account transfers paired across tracked accounts. Downgrade removes
re-derivable ``transfer_pair`` default classifications (and their child rows)
while leaving manual decisions, learned rules, and append-only audit history
untouched.

Revision ID: 2b38e4098123
Revises: 7588128af8c9
Create Date: 2026-12-27 08:27:18.424106

"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "2b38e4098123"
down_revision: str | None = "7588128af8c9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TRANSFER_DEFAULT_ROWS = (
    "select transaction_id from household_classification "
    "where provenance = 'default' and default_source = 'transfer_pair'"
)


def upgrade() -> None:
    op.drop_constraint(
        "ck_household_classification__default_source", "household_classification", type_="check"
    )
    op.create_check_constraint(
        "ck_household_classification__default_source",
        "household_classification",
        "(provenance = 'default' and default_source is not null"
        " and default_source in ('bank_code','mcc','reference','keyword','transfer_pair'))"
        " or (provenance <> 'default' and default_source is null)",
    )


def downgrade() -> None:
    for table in (
        "household_payment_detail_link",
        "household_transaction_link",
        "household_allocation",
    ):
        op.execute(f"delete from {table} where transaction_id in ({_TRANSFER_DEFAULT_ROWS})")
    op.execute(
        "delete from household_classification "
        "where provenance = 'default' and default_source = 'transfer_pair'"
    )
    op.drop_constraint(
        "ck_household_classification__default_source", "household_classification", type_="check"
    )
    op.create_check_constraint(
        "ck_household_classification__default_source",
        "household_classification",
        "(provenance = 'default' and default_source is not null"
        " and default_source in ('bank_code','mcc','reference','keyword'))"
        " or (provenance <> 'default' and default_source is null)",
    )
