"""Store active incident IDs and enforce unique write replay keys per tool."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0002_zone_active_incidents"
down_revision = "0001_facility_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "zones",
        sa.Column(
            "active_incident_ids",
            JSONB(),
            server_default=sa.text("'[]'"),
            nullable=False,
        ),
    )
    op.execute(
        "UPDATE zones SET projection_dirty = true WHERE id IN (SELECT zone_id FROM work_orders)"
    )
    op.create_index(
        "uq_trace_write_request",
        "agent_traces",
        ["event", "idempotency_key"],
        unique=True,
        postgresql_where=sa.text(
            "idempotency_key IS NOT NULL AND tool_name IS NOT NULL"
        ),
    )


def downgrade() -> None:
    op.drop_index("uq_trace_write_request", table_name="agent_traces")
    op.drop_column("zones", "active_incident_ids")
