"""Create the SiteTwin facility operations schema."""

import pgvector.sqlalchemy
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0001_facility_schema"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector")
    op.create_table(
        "sop_chunks",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("sop_key", sa.Text(), nullable=False),
        sa.Column("version", sa.Text(), nullable=False),
        sa.Column("domain", sa.Text(), nullable=False),
        sa.Column("source_path", sa.Text(), nullable=False),
        sa.Column("section_anchor", sa.Text(), nullable=False),
        sa.Column("chunk_index", sa.Integer(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column(
            "embedding", pgvector.sqlalchemy.vector.VECTOR(dim=1536), nullable=False
        ),
        sa.Column("embedding_model", sa.Text(), nullable=False),
        sa.Column(
            "active", sa.Boolean(), server_default=sa.text("true"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "domain IN ('electrical_motor', 'plumbing', 'hvac_ac', 'civil_safety')",
            name="ck_sop_domain",
        ),
        sa.CheckConstraint("chunk_index >= 0", name="ck_sop_chunk_index"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "sop_key", "version", "section_anchor", "chunk_index", name="uq_sop_chunk"
        ),
    )
    op.create_index(
        "ix_sop_domain_active", "sop_chunks", ["domain", "active"], unique=False
    )
    op.create_table(
        "technicians",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("trade", sa.Text(), nullable=False),
        sa.Column(
            "active", sa.Boolean(), server_default=sa.text("true"), nullable=False
        ),
        sa.Column(
            "on_duty", sa.Boolean(), server_default=sa.text("true"), nullable=False
        ),
        sa.CheckConstraint(
            "trade IN ('electrical_motor', 'plumbing', 'hvac_ac', 'civil_safety')",
            name="ck_technician_trade",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_technician_dispatch",
        "technicians",
        ["trade", "active", "on_duty", "id"],
        unique=False,
    )
    op.create_table(
        "zones",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("building_code", sa.Text(), nullable=False),
        sa.Column("floor_code", sa.Text(), nullable=False),
        sa.Column("zone_code", sa.Text(), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("svg_element_id", sa.Text(), nullable=False),
        sa.Column("view_state", sa.Text(), server_default="clear", nullable=False),
        sa.Column("view_version", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column(
            "projection_dirty",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "view_state IN ('clear', 'routine', 'urgent', 'critical', 'escalated')",
            name="ck_zone_state",
        ),
        sa.CheckConstraint("view_version >= 0", name="ck_zone_version"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "building_code", "floor_code", "svg_element_id", name="uq_zone_svg"
        ),
        sa.UniqueConstraint(
            "building_code", "floor_code", "zone_code", name="uq_zone_location"
        ),
    )
    op.create_index(
        "ix_zone_dirty",
        "zones",
        ["id"],
        unique=False,
        postgresql_where=sa.text("projection_dirty"),
    )
    op.create_table(
        "work_orders",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("zone_id", sa.Uuid(), nullable=False),
        sa.Column("reporter_ref", sa.Text(), nullable=False),
        sa.Column(
            "evidence_revision", sa.Integer(), server_default="0", nullable=False
        ),
        sa.Column("evidence", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("run_id", sa.Uuid(), nullable=True),
        sa.Column("run_lease_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.Text(), server_default="reported", nullable=False),
        sa.Column("domain", sa.Text(), nullable=True),
        sa.Column("priority", sa.Text(), nullable=True),
        sa.Column(
            "assessment",
            postgresql.JSONB(none_as_null=True, astext_type=sa.Text()),
            nullable=True,
        ),
        sa.Column(
            "parts",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "dispatch_ready",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column("technician_id", sa.Uuid(), nullable=True),
        sa.Column("triaged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ack_due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("escalated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "reported_at",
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
        sa.CheckConstraint(
            "domain IN ('electrical_motor', 'plumbing', 'hvac_ac', 'civil_safety')",
            name="ck_work_order_domain",
        ),
        sa.CheckConstraint(
            "priority IN ('P1', 'P2', 'P3')", name="ck_work_order_priority"
        ),
        sa.CheckConstraint(
            "status IN ('reported', 'needs_retake', 'needs_review', 'open', 'assigned', 'acknowledged', 'resolved', 'dismissed')",
            name="ck_work_order_status",
        ),
        sa.CheckConstraint(
            "evidence_revision >= 0", name="ck_work_order_evidence_revision"
        ),
        sa.CheckConstraint(
            "issued_at IS NULL OR (priority IS NOT NULL AND ack_due_at IS NOT NULL)",
            name="ck_work_order_issued_fields",
        ),
        sa.ForeignKeyConstraint(
            ["technician_id"],
            ["technicians.id"],
        ),
        sa.ForeignKeyConstraint(
            ["zone_id"],
            ["zones.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_work_order_due_p1",
        "work_orders",
        ["ack_due_at", "id"],
        unique=False,
        postgresql_where=sa.text(
            "issued_at IS NOT NULL AND acknowledged_at IS NULL AND escalated_at IS NULL AND priority = 'P1' AND status IN ('open', 'assigned')"
        ),
    )
    op.create_index(
        "ix_work_order_intake",
        "work_orders",
        ["status", "run_lease_until"],
        unique=False,
    )
    op.create_index(
        "ix_work_order_zone_status", "work_orders", ["zone_id", "status"], unique=False
    )
    op.create_table(
        "agent_traces",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("incident_id", sa.Uuid(), nullable=False),
        sa.Column("run_id", sa.Uuid(), nullable=True),
        sa.Column("event", sa.Text(), nullable=False),
        sa.Column("tool_name", sa.Text(), nullable=True),
        sa.Column("idempotency_key", sa.Uuid(), nullable=True),
        sa.Column("request_hash", sa.Text(), nullable=True),
        sa.Column("details", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["incident_id"],
            ["work_orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_trace_incident_id", "agent_traces", ["incident_id", "id"], unique=False
    )
    op.create_index(
        "ix_trace_run_event",
        "agent_traces",
        ["incident_id", "run_id", "event"],
        unique=False,
    )
    op.create_index(
        "uq_trace_idempotency",
        "agent_traces",
        ["incident_id", "event", "idempotency_key"],
        unique=True,
        postgresql_where=sa.text("idempotency_key IS NOT NULL"),
    )

    op.execute("""
        CREATE FUNCTION sitetwin_reject_trace_mutation() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'agent_traces is append-only';
        END;
        $$
    """)
    op.execute("""
        CREATE TRIGGER agent_traces_append_only
        BEFORE UPDATE OR DELETE OR TRUNCATE ON agent_traces
        FOR EACH STATEMENT EXECUTE FUNCTION sitetwin_reject_trace_mutation()
    """)


def downgrade() -> None:
    op.drop_table("agent_traces")
    op.drop_table("work_orders")
    op.drop_table("zones")
    op.drop_table("technicians")
    op.drop_table("sop_chunks")
    op.execute("DROP FUNCTION sitetwin_reject_trace_mutation()")
