"""seed default household subcategories

Add localized default subcategories under ``Transport`` (``Car``,
``Train & Transit``, ``Bike``) and ``Health``
(``Private medical (PKV & Beihilfe)``) using deterministic UUIDv5 IDs so the
WebUI can display them in both English and German while keeping stored names
stable.

Revision ID: c884a9b4adca
Revises: 60d4897ea0af
Create Date: 2026-12-26 07:44:25.756001

"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c884a9b4adca"
down_revision: str | None = "60d4897ea0af"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SUBCATEGORIES: tuple[tuple[str, str, str, int], ...] = (
    ("expense", "Transport", "Car", 0),
    ("expense", "Transport", "Train & Transit", 1),
    ("expense", "Transport", "Bike", 2),
    ("expense", "Health", "Private medical (PKV & Beihilfe)", 0),
)


def _root_id(kind: str, name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_URL, f"penge:household:{kind}:{name}")


def _subcategory_id(kind: str, parent: str, name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_URL, f"penge:household:{kind}:{parent}/{name}")


def upgrade() -> None:
    stmt = sa.text(
        """
        INSERT INTO household_category (id, name, kind, parent_id, sort_order)
        SELECT :id, :name, :kind, :parent_id, :sort_order
        WHERE EXISTS (
            SELECT 1 FROM household_category WHERE id = :parent_id
        )
        ON CONFLICT (id) DO NOTHING
        """
    )
    conn = op.get_bind()
    for kind, parent, name, sort_order in _SUBCATEGORIES:
        conn.execute(
            stmt,
            {
                "id": _subcategory_id(kind, parent, name),
                "name": name,
                "kind": kind,
                "parent_id": _root_id(kind, parent),
                "sort_order": sort_order,
            },
        )


def downgrade() -> None:
    stmt = sa.text(
        """
        DELETE FROM household_category AS c
        WHERE c.id = :id
          AND NOT EXISTS (SELECT 1 FROM household_allocation WHERE category_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM household_rule WHERE category_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM household_category WHERE parent_id = c.id)
        """
    )
    conn = op.get_bind()
    for kind, parent, name, _ in _SUBCATEGORIES:
        conn.execute(stmt, {"id": _subcategory_id(kind, parent, name)})
