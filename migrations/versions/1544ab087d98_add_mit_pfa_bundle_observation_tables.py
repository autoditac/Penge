"""add mit pfa bundle observation tables

Revision ID: 1544ab087d98
Revises: 2b38e4098123
Create Date: 2026-12-30 14:26:56.377837

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "1544ab087d98"
down_revision: str | None = "2b38e4098123"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "pfa_policy_summary",
        sa.Column("settled_pal_skat_dkk", sa.Numeric(20, 4), nullable=True),
    )
    op.add_column(
        "pfa_policy_summary",
        sa.Column("aaok_dkk", sa.Numeric(20, 4), nullable=True),
    )
    op.add_column(
        "pfa_policy_summary",
        sa.Column("aaop_pct", sa.Numeric(10, 4), nullable=True),
    )

    op.create_table(
        "pfa_policy_balance_observation",
        sa.Column("policy_number", sa.String(64), nullable=False),
        sa.Column("as_of", sa.Date, nullable=False),
        sa.Column("entity_id", sa.Uuid, nullable=False),
        sa.Column("total_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("fleksibel_dkk", sa.Numeric(20, 4), nullable=True),
        sa.Column("kundekapital_dkk", sa.Numeric(20, 4), nullable=True),
        sa.Column("return_ytd_dkk", sa.Numeric(20, 4), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("policy_number", "as_of", name="pk_pfa_policy_balance_observation"),
        sa.ForeignKeyConstraint(
            ["entity_id"],
            ["entity.id"],
            name="fk_pfa_policy_balance_observation__entity_id",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            "total_dkk >= 0", name="ck_pfa_policy_balance_observation__total_non_negative"
        ),
    )
    op.create_index(
        "ix_pfa_policy_balance_observation__entity_as_of",
        "pfa_policy_balance_observation",
        ["entity_id", "as_of"],
    )

    op.create_table(
        "pfa_policy_contribution",
        sa.Column("policy_number", sa.String(64), nullable=False),
        sa.Column("external_id", sa.String(64), nullable=False),
        sa.Column("entity_id", sa.Uuid, nullable=False),
        sa.Column("payment_date", sa.Date, nullable=False),
        sa.Column("period_from", sa.Date, nullable=True),
        sa.Column("period_to", sa.Date, nullable=True),
        sa.Column("amount_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("policy_number", "external_id", name="pk_pfa_policy_contribution"),
        sa.ForeignKeyConstraint(
            ["entity_id"],
            ["entity.id"],
            name="fk_pfa_policy_contribution__entity_id",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            "period_from IS NULL OR period_to IS NULL OR period_from <= period_to",
            name="ck_pfa_policy_contribution__period",
        ),
        sa.CheckConstraint(
            "source IN ('employer', 'employee', 'combined')",
            name="ck_pfa_policy_contribution__source",
        ),
    )
    op.create_index(
        "ix_pfa_policy_contribution__entity_payment_date",
        "pfa_policy_contribution",
        ["entity_id", "payment_date"],
    )

    op.create_table(
        "pfa_payout_projection",
        sa.Column("policy_number", sa.String(64), nullable=False),
        sa.Column("as_of", sa.Date, nullable=False),
        sa.Column("year", sa.Integer, nullable=False),
        sa.Column("entity_id", sa.Uuid, nullable=False),
        sa.Column("age", sa.Integer, nullable=True),
        sa.Column("ratepension_pre_tax_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("livrente_pre_tax_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("aldersopsparing_pre_tax_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("public_pension_pre_tax_dkk", sa.Numeric(20, 4), nullable=False),
        sa.Column("after_tax_total_dkk", sa.Numeric(20, 4), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("policy_number", "as_of", "year", name="pk_pfa_payout_projection"),
        sa.ForeignKeyConstraint(
            ["entity_id"],
            ["entity.id"],
            name="fk_pfa_payout_projection__entity_id",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            "year >= 2020 AND year <= 2150",
            name="ck_pfa_payout_projection__year_range",
        ),
        sa.CheckConstraint(
            "age IS NULL OR (age >= 18 AND age <= 125)",
            name="ck_pfa_payout_projection__age_range",
        ),
    )
    op.create_index(
        "ix_pfa_payout_projection__entity_as_of",
        "pfa_payout_projection",
        ["entity_id", "as_of"],
    )


def downgrade() -> None:
    op.drop_index("ix_pfa_payout_projection__entity_as_of", table_name="pfa_payout_projection")
    op.drop_table("pfa_payout_projection")

    op.drop_index(
        "ix_pfa_policy_contribution__entity_payment_date",
        table_name="pfa_policy_contribution",
    )
    op.drop_table("pfa_policy_contribution")

    op.drop_index(
        "ix_pfa_policy_balance_observation__entity_as_of",
        table_name="pfa_policy_balance_observation",
    )
    op.drop_table("pfa_policy_balance_observation")

    op.drop_column("pfa_policy_summary", "aaop_pct")
    op.drop_column("pfa_policy_summary", "aaok_dkk")
    op.drop_column("pfa_policy_summary", "settled_pal_skat_dkk")
