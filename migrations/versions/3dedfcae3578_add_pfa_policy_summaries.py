"""add PFA policy summaries

Revision ID: 3dedfcae3578
Revises: bab084838424
Create Date: 2026-12-22 17:52:24.227986

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "3dedfcae3578"
down_revision: str | None = "bab084838424"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "pfa_policy_summary",
        sa.Column("policy_number", sa.String(64), nullable=False),
        sa.Column("as_of", sa.Date, nullable=False),
        sa.Column("period_from", sa.Date, nullable=False),
        sa.Column("entity_id", sa.Uuid, nullable=False),
        sa.Column("opening_balance_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("closing_balance_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("contributions_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("labour_market_contribution_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("insurance_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("administration_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("other_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("return_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("unsettled_pal_skat_dkk", sa.Numeric(20, 4)),
        sa.Column("pending_rebate_dkk", sa.Numeric(20, 4)),
        sa.PrimaryKeyConstraint("policy_number", "as_of", name="pk_pfa_policy_summary"),
        sa.ForeignKeyConstraint(
            ["entity_id"],
            ["entity.id"],
            name="fk_pfa_policy_summary__entity_id",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("period_from <= as_of", name="ck_pfa_policy_summary__dates"),
    )


def downgrade() -> None:
    op.drop_table("pfa_policy_summary")
