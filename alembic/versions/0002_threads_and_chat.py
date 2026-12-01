"""Add case_threads, thread_documents, and chat_messages tables

Revision ID: 0002_threads_and_chat
Revises: 0001_v2_redesign
Create Date: 2026-12-01 13:10:00
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect

revision = "0002_threads_and_chat"
down_revision = "0001_v2_redesign"
branch_labels = None
depends_on = None


def _table_exists(conn, name: str) -> bool:
    return inspect(conn).has_table(name)


def upgrade() -> None:
    conn = op.get_bind()

    if not _table_exists(conn, "case_threads"):
        op.create_table(
            "case_threads",
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("title", sa.Text(), nullable=False),
            sa.Column("summary", sa.Text(), nullable=True),
            sa.Column("status", sa.Text(), nullable=False, server_default="OPEN"),
            sa.Column("priority", sa.Text(), nullable=False, server_default="MEDIUM"),
            sa.Column("pic", sa.Text(), nullable=True),
            sa.Column("due_date", sa.Text(), nullable=True),
            sa.Column("action_notes", sa.Text(), nullable=True),
            sa.Column("ai_conclusion", sa.Text(), nullable=True),
            sa.Column("created_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
            sa.Column("updated_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
        )
        op.create_index("idx_threads_status", "case_threads", ["status"])

    if not _table_exists(conn, "thread_documents"):
        op.create_table(
            "thread_documents",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("thread_id", sa.Text(), nullable=False),
            sa.Column("doc_id", sa.Text(), nullable=False),
            sa.Column("relation_type", sa.Text(), nullable=False, server_default="related"),
            sa.Column("similarity_score", sa.Float(), nullable=True),
            sa.Column("added_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
        )
        op.create_index("idx_td_thread", "thread_documents", ["thread_id"])
        op.create_index("idx_td_doc", "thread_documents", ["doc_id"])

    if not _table_exists(conn, "chat_messages"):
        op.create_table(
            "chat_messages",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("session_id", sa.Text(), nullable=False, server_default="default"),
            sa.Column("role", sa.Text(), nullable=False),
            sa.Column("content", sa.Text(), nullable=False),
            sa.Column("citations_json", sa.Text(), nullable=True),
            sa.Column("created_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
        )
        op.create_index("idx_chat_session", "chat_messages", ["session_id"])


def downgrade() -> None:
    op.drop_table("chat_messages")
    op.drop_table("thread_documents")
    op.drop_table("case_threads")
