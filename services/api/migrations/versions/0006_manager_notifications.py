"""Add reporter role, repair completion, and manager email events."""

import sqlalchemy as sa
from alembic import op

revision = "0006_manager_notifications"
down_revision = "0005_account_recovery"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("work_orders", sa.Column("reporter_role", sa.Text()))
    op.add_column(
        "work_orders", sa.Column("repair_completed_at", sa.DateTime(timezone=True))
    )
    op.add_column("work_orders", sa.Column("repair_note", sa.String(240)))
    op.drop_constraint("ck_email_kind", "email_notifications", type_="check")
    op.create_check_constraint(
        "ck_email_kind",
        "email_notifications",
        "kind IN ('assignment', 'sla_escalation', 'incident_reported', 'repair_completed')",
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM email_notifications WHERE kind IN ('incident_reported', 'repair_completed')"
    )
    op.drop_constraint("ck_email_kind", "email_notifications", type_="check")
    op.create_check_constraint(
        "ck_email_kind",
        "email_notifications",
        "kind IN ('assignment', 'sla_escalation')",
    )
    op.drop_column("work_orders", "repair_note")
    op.drop_column("work_orders", "repair_completed_at")
    op.drop_column("work_orders", "reporter_role")
