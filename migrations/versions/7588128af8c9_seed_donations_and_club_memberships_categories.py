"""seed donations and club memberships categories

Add bilingual default categories for ``Donations`` (expense root) and
``Leisure / Club memberships`` (expense subcategory) using deterministic
UUIDv5 IDs so the WebUI can display them in English and German while keeping
stored names stable.

Revision ID: 7588128af8c9
Revises: c884a9b4adca
Create Date: 2026-12-26 08:18:56.400682

"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "7588128af8c9"
down_revision: str | None = "c884a9b4adca"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROOTS: tuple[tuple[str, str, int], ...] = (("expense", "Donations", 12),)
_SUBCATEGORIES: tuple[tuple[str, str, str, int], ...] = (
    ("expense", "Leisure", "Club memberships", 0),
)


def _root_id(kind: str, name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_URL, f"penge:household:{kind}:{name}")


def _subcategory_id(kind: str, parent: str, name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_URL, f"penge:household:{kind}:{parent}/{name}")


def upgrade() -> None:
    root_stmt = sa.text(
        """
        INSERT INTO household_category (id, name, kind, parent_id, sort_order)
        VALUES (:id, :name, :kind, NULL, :sort_order)
        ON CONFLICT (id) DO NOTHING
        """
    )
    sub_stmt = sa.text(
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
    for kind, name, sort_order in _ROOTS:
        conn.execute(
            root_stmt,
            {
                "id": _root_id(kind, name),
                "name": name,
                "kind": kind,
                "sort_order": sort_order,
            },
        )
    for kind, parent, name, sort_order in _SUBCATEGORIES:
        conn.execute(
            sub_stmt,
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
    for kind, name, _ in _ROOTS:
        conn.execute(stmt, {"id": _root_id(kind, name)})
