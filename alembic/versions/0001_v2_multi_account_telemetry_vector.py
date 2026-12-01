"""v2 multi-account, full telemetry, PDF storage, and vector chunk schema

Revision ID: 0001_v2_redesign
Revises:
Create Date: 2026-12-01 12:30:00
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect

revision = "0001_v2_redesign"
down_revision = None
branch_labels = None
depends_on = None


def _table_exists(conn, name: str) -> bool:
    return inspect(conn).has_table(name)


def _existing_columns(conn, table_name: str) -> set:
    if not _table_exists(conn, table_name):
        return set()
    return {c["name"] for c in inspect(conn).get_columns(table_name)}


def upgrade() -> None:
    conn = op.get_bind()

    # 1. accounts table (multi-account support)
    if not _table_exists(conn, "accounts"):
        op.create_table(
            "accounts",
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("label", sa.Text(), nullable=False),
            sa.Column("username", sa.Text(), nullable=False),
            sa.Column("password", sa.Text(), nullable=False, server_default=""),
            sa.Column("pdf_password", sa.Text(), nullable=True),
            sa.Column("document_types", sa.Text(), nullable=True),
            sa.Column("skip_submenus", sa.Text(), nullable=True),
            sa.Column("feedback_message", sa.Text(), nullable=True),
            sa.Column("enabled", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("session_json", sa.Text(), nullable=True),
            sa.Column("status", sa.Text(), nullable=False, server_default="IDLE"),
            sa.Column("last_run_at", sa.Text(), nullable=True),
            sa.Column("last_error", sa.Text(), nullable=True),
            sa.Column("created_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
            sa.Column("updated_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
        )
        op.create_index("idx_accounts_enabled", "accounts", ["enabled"])
        op.create_index("idx_accounts_username", "accounts", ["username"])

    # 2. app_settings table (global feature toggles & LLM/vector config)
    if not _table_exists(conn, "app_settings"):
        op.create_table(
            "app_settings",
            sa.Column("key", sa.Text(), primary_key=True),
            sa.Column("value", sa.Text(), nullable=True),
            sa.Column("updated_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
        )

    # 3. documents table (create if missing, otherwise add v2 telemetry/PDF/LLM columns)
    if not _table_exists(conn, "documents"):
        op.create_table(
            "documents",
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("account_id", sa.Text(), nullable=True),
            sa.Column("menu", sa.Text(), nullable=True),
            sa.Column("nomor_naskah", sa.Text(), nullable=True),
            sa.Column("perihal", sa.Text(), nullable=True),
            sa.Column("pengirim", sa.Text(), nullable=True),
            sa.Column("tanggal", sa.Text(), nullable=True),
            sa.Column("has_font_weight_black", sa.Integer(), server_default="1"),
            sa.Column("status", sa.Text(), server_default="PENDING"),
            sa.Column("row_index", sa.Integer(), nullable=True),
            sa.Column("url", sa.Text(), nullable=True),
            sa.Column("buttons_json", sa.Text(), nullable=True),
            sa.Column("error_reason", sa.Text(), nullable=True),
            sa.Column("disposisi_json", sa.Text(), nullable=True),
            sa.Column("detail_disposisi_json", sa.Text(), nullable=True),
            sa.Column("feedback_others_json", sa.Text(), nullable=True),
            sa.Column("disposisi_others_json", sa.Text(), nullable=True),
            sa.Column("pdf_path", sa.Text(), nullable=True),
            sa.Column("pdf_sha256", sa.Text(), nullable=True),
            sa.Column("pdf_pages", sa.Integer(), nullable=True),
            sa.Column("pdf_extractor", sa.Text(), nullable=True),
            sa.Column("pdf_text", sa.Text(), nullable=True),
            sa.Column("llm_reply", sa.Text(), nullable=True),
            sa.Column("llm_model", sa.Text(), nullable=True),
            sa.Column("telemetry_json", sa.Text(), nullable=True),
            sa.Column("created_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
            sa.Column("updated_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
        )
        op.create_index("idx_documents_status", "documents", ["status"])
        op.create_index("idx_documents_menu", "documents", ["menu"])
        op.create_index("idx_documents_account", "documents", ["account_id"])
    else:
        existing_cols = _existing_columns(conn, "documents")
        new_cols = [
            ("account_id", sa.Text()),
            ("disposisi_json", sa.Text()),
            ("detail_disposisi_json", sa.Text()),
            ("feedback_others_json", sa.Text()),
            ("disposisi_others_json", sa.Text()),
            ("pdf_path", sa.Text()),
            ("pdf_sha256", sa.Text()),
            ("pdf_pages", sa.Integer()),
            ("pdf_extractor", sa.Text()),
            ("pdf_text", sa.Text()),
            ("llm_reply", sa.Text()),
            ("llm_model", sa.Text()),
            ("telemetry_json", sa.Text()),
        ]
        for col_name, col_type in new_cols:
            if col_name not in existing_cols:
                op.add_column("documents", sa.Column(col_name, col_type, nullable=True))

        # Ensure index on account_id
        existing_indexes = {idx["name"] for idx in inspect(conn).get_indexes("documents")}
        if "idx_documents_account" not in existing_indexes:
            op.create_index("idx_documents_account", "documents", ["account_id"])

    # 4. doc_elements table (legacy hidden element inspector)
    if not _table_exists(conn, "doc_elements"):
        op.create_table(
            "doc_elements",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("doc_id", sa.Text(), nullable=True),
            sa.Column("tag", sa.Text(), nullable=True),
            sa.Column("text", sa.Text(), nullable=True),
            sa.Column("classes", sa.Text(), nullable=True),
            sa.Column("selector", sa.Text(), nullable=True),
            sa.Column("is_visible", sa.Integer(), nullable=True),
            sa.Column("attributes_json", sa.Text(), nullable=True),
            sa.Column("created_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
        )
        op.create_index("idx_elements_doc", "doc_elements", ["doc_id"])

    # 5. document_chunks table (chunked PDF + disposisi context for vector search & RAG)
    if not _table_exists(conn, "document_chunks"):
        op.create_table(
            "document_chunks",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("doc_id", sa.Text(), nullable=False),
            sa.Column("account_id", sa.Text(), nullable=True),
            sa.Column("chunk_index", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("source_type", sa.Text(), nullable=False, server_default="pdf"),
            sa.Column("content", sa.Text(), nullable=False),
            sa.Column("metadata_json", sa.Text(), nullable=True),
            sa.Column("embedding_json", sa.Text(), nullable=True),
            sa.Column("embedding_model", sa.Text(), nullable=True),
            sa.Column("embedding_dim", sa.Integer(), nullable=True),
            sa.Column("created_at", sa.Text(), server_default=sa.text("(datetime('now'))")),
        )
        op.create_index("idx_chunks_doc", "document_chunks", ["doc_id"])
        op.create_index("idx_chunks_account", "document_chunks", ["account_id"])


def downgrade() -> None:
    op.drop_table("document_chunks")
    op.drop_table("app_settings")
    op.drop_table("accounts")
