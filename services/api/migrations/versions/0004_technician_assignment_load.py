"""Track technician assignment recency and index active workload."""

import sqlalchemy as sa
from alembic import op

revision = "0004_technician_assignment_load"
down_revision = "0003_facility_tenants"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "technicians", sa.Column("last_assigned_at", sa.DateTime(timezone=True))
    )
    op.execute("""
        UPDATE technicians AS tech
        SET last_assigned_at = history.assigned_at
        FROM (
            SELECT orders.facility_id, orders.technician_id,
                   max(traces.created_at) AS assigned_at
            FROM work_orders AS orders
            JOIN agent_traces AS traces ON traces.incident_id = orders.id
            WHERE traces.event = 'tool.assign_technician'
              AND traces.details->>'outcome' = 'assigned'
              AND traces.details->>'technician_id' = orders.technician_id::text
            GROUP BY orders.facility_id, orders.technician_id
        ) AS history
        WHERE tech.facility_id = history.facility_id AND tech.id = history.technician_id
    """)
    op.create_index(
        "ix_work_order_technician_load",
        "work_orders",
        ["facility_id", "technician_id", "status"],
        postgresql_where=sa.text("issued_at IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_work_order_technician_load", table_name="work_orders")
    op.drop_column("technicians", "last_assigned_at")
