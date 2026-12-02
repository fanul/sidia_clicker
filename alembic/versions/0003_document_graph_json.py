"""Add graph_json column to documents table for Hybrid LLM GraphRAG caching

Revision ID: 0003_document_graph_json
Revises: 0002_threads_and_chat
Create Date: 2026-12-02 12:32:00
"""
from alembic import op
import sqlalchemy as sa

revision = "0003_document_graph_json"
down_revision = "0002_threads_and_chat"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = [c["name"] for c in insp.get_columns("documents")]
    if "graph_json" not in cols:
        op.add_column("documents", sa.Column("graph_json", sa.Text(), nullable=True))


def downgrade() -> None:
    pass
