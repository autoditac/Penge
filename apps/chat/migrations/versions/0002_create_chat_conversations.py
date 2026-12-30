"""create persistent per-user chat conversations and messages

Revision ID: chat0002
Revises: chat0001
Create Date: 2026-12-30

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "chat0002"
down_revision: str | None = "chat0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add per-user conversation and message tables to the dedicated chat database."""
    op.create_table(
        "chat_conversation",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("actor_id", sa.String(length=64), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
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
        sa.PrimaryKeyConstraint("id", name="pk_chat_conversation"),
    )
    op.create_index(
        "ix_chat_conversation__actor_updated",
        "chat_conversation",
        ["actor_id", "updated_at"],
        unique=False,
    )

    op.create_table(
        "chat_message",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("conversation_id", sa.String(length=64), nullable=False),
        sa.Column("actor_id", sa.String(length=64), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("tools_json", sa.JSON(), nullable=False),
        sa.Column("evidence_json", sa.JSON(), nullable=False),
        sa.Column("assumptions_json", sa.JSON(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name="pk_chat_message"),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["chat_conversation.id"],
            name="fk_chat_message__conversation_id",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "conversation_id",
            "sequence",
            name="uq_chat_message__conversation_sequence",
        ),
        sa.CheckConstraint(
            "role IN ('user', 'assistant')",
            name="ck_chat_message__role",
        ),
        sa.CheckConstraint(
            "status IN ('complete', 'cancelled', 'error', 'interrupted')",
            name="ck_chat_message__status",
        ),
        sa.CheckConstraint(
            "sequence >= 0",
            name="ck_chat_message__sequence_non_negative",
        ),
    )
    op.create_index(
        "ix_chat_message__actor_conversation_seq",
        "chat_message",
        ["actor_id", "conversation_id", "sequence"],
        unique=False,
    )


def downgrade() -> None:
    """Drop persistent chat conversation tables cleanly."""
    op.drop_index("ix_chat_message__actor_conversation_seq", table_name="chat_message")
    op.drop_table("chat_message")
    op.drop_index("ix_chat_conversation__actor_updated", table_name="chat_conversation")
    op.drop_table("chat_conversation")
