"""Scope operations to a facility and add accounts and queued email."""

import sqlalchemy as sa
from alembic import op

revision = "0003_facility_tenants"
down_revision = "0002_zone_active_incidents"
branch_labels = None
depends_on = None

DEMO_ID = "c4a30003a4574fc297686779b0c7a3da"
SOP_KEY = ["sop_key", "version", "section_anchor", "chunk_index"]
ZONE_KEYS = {
    "uq_zone_location": ["building_code", "floor_code", "zone_code"],
    "uq_zone_svg": ["building_code", "floor_code", "svg_element_id"],
}


def upgrade() -> None:
    op.create_table(
        "facilities",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("slug", sa.Text(), unique=True, nullable=False),
        sa.Column("address_label", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.execute(
        "INSERT INTO facilities (id, name, slug, address_label) "
        f"VALUES ('{DEMO_ID}', 'Demo Building', 'demo-building', 'Demo Building')"
    )
    for table in ("zones", "technicians", "work_orders", "sop_chunks"):
        global_sops = table == "sop_chunks"
        op.add_column(
            table,
            sa.Column(
                "facility_id",
                sa.Uuid(),
                nullable=global_sops,
                server_default=None if global_sops else DEMO_ID,
            ),
        )
        op.create_foreign_key(
            f"{table}_facility_id_fkey", table, "facilities", ["facility_id"], ["id"]
        )

    for name, columns in ZONE_KEYS.items():
        op.drop_constraint(name, "zones", type_="unique")
        op.create_unique_constraint(name, "zones", ["facility_id", *columns])
    op.create_unique_constraint("uq_zone_facility_id", "zones", ["facility_id", "id"])
    op.create_unique_constraint(
        "uq_technician_facility_id", "technicians", ["facility_id", "id"]
    )
    op.add_column("technicians", sa.Column("email", sa.Text()))
    op.drop_index("ix_technician_dispatch", table_name="technicians")
    op.create_index(
        "ix_technician_scope_dispatch",
        "technicians",
        ["facility_id", "trade", "active", "on_duty", "id"],
    )

    for column, target, name in (
        ("zone_id", "zones", "fk_order_facility_zone"),
        ("technician_id", "technicians", "fk_order_facility_technician"),
    ):
        op.drop_constraint(
            f"work_orders_{column}_fkey", "work_orders", type_="foreignkey"
        )
        op.create_foreign_key(
            name, "work_orders", target, ["facility_id", column], ["facility_id", "id"]
        )
    op.create_index(
        "ix_work_order_facility_reported",
        "work_orders",
        ["facility_id", "reported_at", "id"],
    )

    op.drop_constraint("uq_sop_chunk", "sop_chunks", type_="unique")
    op.create_unique_constraint(
        "uq_sop_facility_chunk", "sop_chunks", ["facility_id", *SOP_KEY]
    )
    op.create_index(
        "uq_sop_global_chunk",
        "sop_chunks",
        SOP_KEY,
        unique=True,
        postgresql_where=sa.text("facility_id IS NULL"),
    )
    op.drop_index("ix_sop_domain_active", table_name="sop_chunks")
    op.create_index(
        "ix_sop_scope_domain_active", "sop_chunks", ["facility_id", "domain", "active"]
    )

    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "facility_id", sa.Uuid(), sa.ForeignKey("facilities.id"), nullable=False
        ),
        sa.Column("email", sa.Text(), unique=True, nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("technician_id", sa.Uuid(), unique=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "role IN ('manager', 'technician', 'resident', 'guard')",
            name="ck_user_role",
        ),
        sa.CheckConstraint(
            "(role = 'technician') = (technician_id IS NOT NULL)",
            name="ck_user_technician_role",
        ),
        sa.ForeignKeyConstraint(
            ["facility_id", "technician_id"],
            ["technicians.facility_id", "technicians.id"],
            name="fk_user_facility_technician",
        ),
    )
    op.create_index("ix_user_facility_role", "users", ["facility_id", "role"])
    op.create_table(
        "email_notifications",
        sa.Column(
            "incident_id", sa.Uuid(), sa.ForeignKey("work_orders.id"), primary_key=True
        ),
        sa.Column("kind", sa.Text(), primary_key=True),
        sa.Column("run_id", sa.Uuid()),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "kind IN ('assignment', 'sla_escalation')", name="ck_email_kind"
        ),
    )
    op.create_index(
        "ix_email_pending",
        "email_notifications",
        ["created_at"],
        postgresql_where=sa.text("completed_at IS NULL"),
    )


def downgrade() -> None:
    op.execute(f"""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM facilities WHERE id <> '{DEMO_ID}') THEN
                RAISE EXCEPTION 'Cannot downgrade a database with separate facilities';
            END IF;
        END;
        $$
    """)
    op.drop_table("email_notifications")
    op.drop_table("users")
    op.drop_index("ix_work_order_facility_reported", table_name="work_orders")
    for column, target, name in (
        ("zone_id", "zones", "fk_order_facility_zone"),
        ("technician_id", "technicians", "fk_order_facility_technician"),
    ):
        op.drop_constraint(name, "work_orders", type_="foreignkey")
        op.create_foreign_key(
            f"work_orders_{column}_fkey", "work_orders", target, [column], ["id"]
        )
    op.drop_index("ix_technician_scope_dispatch", table_name="technicians")
    op.create_index(
        "ix_technician_dispatch", "technicians", ["trade", "active", "on_duty", "id"]
    )
    op.drop_constraint("uq_technician_facility_id", "technicians", type_="unique")
    op.drop_column("technicians", "email")
    op.drop_constraint("uq_zone_facility_id", "zones", type_="unique")
    for name, columns in ZONE_KEYS.items():
        op.drop_constraint(name, "zones", type_="unique")
        op.create_unique_constraint(name, "zones", columns)
    op.drop_index("ix_sop_scope_domain_active", table_name="sop_chunks")
    op.create_index("ix_sop_domain_active", "sop_chunks", ["domain", "active"])
    op.drop_index("uq_sop_global_chunk", table_name="sop_chunks")
    op.drop_constraint("uq_sop_facility_chunk", "sop_chunks", type_="unique")
    op.create_unique_constraint("uq_sop_chunk", "sop_chunks", SOP_KEY)
    for table in ("work_orders", "technicians", "zones", "sop_chunks"):
        op.drop_column(table, "facility_id")
    op.drop_table("facilities")
