"""scope learned rules by provider and counterparty

Revision ID: bab084838424
Revises: b54348aa9275
Create Date: 2026-12-08 06:23:54.470511

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "bab084838424"
down_revision: str | None = "b54348aa9275"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("household_rule", sa.Column("provider", sa.String(100)))
    op.add_column("household_rule", sa.Column("normalized", sa.Text()))
    op.alter_column("household_rule", "merchant_id", nullable=True)
    op.create_check_constraint(
        "ck_household_rule__scope",
        "household_rule",
        "(merchant_id is not null and provider is null and normalized is null) or "
        "(merchant_id is null and provider is not null and normalized is not null)",
    )
    op.create_index(
        "ux_household_rule__counterparty_version",
        "household_rule",
        ["provider", sa.text("md5(normalized)"), "version"],
        unique=True,
    )


def downgrade() -> None:
    # Older releases cannot represent a counterparty rule. Preserve its versions,
    # assignments, evidence and previews under an inert, unconfirmed legacy owner.
    op.execute(
        "create temporary table rollback_rule_owner on commit drop as "
        "select provider, normalized, gen_random_uuid() as id, max(version) + 1 as retired_version "
        "from household_rule where merchant_id is null group by provider, normalized"
    )
    op.execute(
        "insert into household_merchant "
        "(id, name, identity_kind, confirmed, archived, revision, rule_version) "
        "select id, 'Archived counterparty rule', 'unknown', false, true, 1, retired_version "
        "from rollback_rule_owner"
    )
    op.drop_constraint("ck_household_rule__scope", "household_rule")
    op.execute("alter table household_rule disable trigger household_rule_guard")
    op.execute(
        "update household_rule r set merchant_id = k.id from rollback_rule_owner k "
        "where r.provider = k.provider and r.normalized = k.normalized"
    )
    op.execute("alter table household_rule enable trigger household_rule_guard")
    op.execute(
        "insert into household_rule (id, merchant_id, version, state, explanation, evidence) "
        "select gen_random_uuid(), id, retired_version, 'disabled', "
        "'Counterparty rule retired by schema downgrade', '[]'::jsonb from rollback_rule_owner"
    )
    op.alter_column("household_rule", "merchant_id", nullable=False)
    op.drop_index("ux_household_rule__counterparty_version", table_name="household_rule")
    op.drop_column("household_rule", "normalized")
    op.drop_column("household_rule", "provider")
