"""Add password reset state and pending verified signups."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0005_account_recovery"
down_revision = "0004_technician_assignment_load"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("reset_token_hash", sa.Text()))
    op.add_column("users", sa.Column("reset_expires_at", sa.DateTime(timezone=True)))
    op.add_column(
        "users",
        sa.Column("session_version", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_unique_constraint(
        "users_reset_token_hash_key", "users", ["reset_token_hash"]
    )
    op.create_table(
        "pending_signups",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("email", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("details", JSONB(), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("otp_hash", sa.Text(), nullable=False),
        sa.Column("otp_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("sends", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_pending_signup_created", "pending_signups", ["created_at"])
    op.create_index(
        "ix_pending_signup_email_sent", "pending_signups", ["email", "sent_at"]
    )


def downgrade() -> None:
    op.drop_table("pending_signups")
    op.drop_constraint("users_reset_token_hash_key", "users", type_="unique")
    op.drop_column("users", "session_version")
    op.drop_column("users", "reset_expires_at")
    op.drop_column("users", "reset_token_hash")
