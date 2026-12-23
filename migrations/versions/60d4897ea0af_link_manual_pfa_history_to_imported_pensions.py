"""link manual PFA history to imported pensions

Revision ID: 60d4897ea0af
Revises: 3dedfcae3578
Create Date: 2026-12-22 21:52:07.428339

"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "60d4897ea0af"
down_revision: str | None = "3dedfcae3578"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The API and dbt must resolve the same pair, even between import and refresh.
    # Count candidates before checking for holdings: a second sub-policy without
    # a balance still makes a scheme-level match ambiguous.
    op.execute("""
        create view public.pfa_account_links as
        with candidates as (
            select
                m.id as manual_id,
                p.id as pfa_id,
                count(*) over (partition by m.id) as imported_matches,
                count(*) over (partition by p.id) as manual_matches
            from public.account as m
            inner join public.account as p
                on p.entity_id = m.entity_id
                and (p.kind = m.kind or m.kind = 'cash')
                and p.currency = m.currency
                and replace(m.name, '-', '') = 'PFA ' || initcap(p.kind) || ' '
                    || replace(split_part(p.external_id, ':', 1), '-', '')
            where m.provider = 'manual' and p.provider = 'pfa'
              and p.currency = 'DKK'
              and p.kind in ('aldersopsparing', 'livrente', 'ratepension')
              and m.name ~ '^PFA [A-Za-z]+ [0-9]+(-[0-9]+)*$'
              and p.external_id ~ '^[0-9]+(-[0-9]+)*:[a-z]+:[^:]+$'
              and split_part(p.external_id, ':', 2) = p.kind
        )
        select c.manual_id, c.pfa_id, min(h.as_of) as first_pfa_date
        from candidates as c
        inner join public.holding_snapshot as h on h.account_id = c.pfa_id
        where c.imported_matches = 1 and c.manual_matches = 1
          and h.market_value is not null
        group by c.manual_id, c.pfa_id
    """)


def downgrade() -> None:
    op.execute("drop view public.pfa_account_links")
