from datetime import datetime
from typing import ClassVar
from uuid import UUID

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    JSON,
    BigInteger,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Identity,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.types import DateTime, TypeEngine

EMBEDDING_DIMENSIONS = 1536
DOMAINS = ("electrical_motor", "plumbing", "hvac_ac", "civil_safety")
DEMO_FACILITY_ID = UUID("c4a30003-a457-4fc2-9768-6779b0c7a3da")
DEMO_FACILITY_DEFAULT = str(DEMO_FACILITY_ID.hex)
JSON_VALUE = JSON().with_variant(JSONB(), "postgresql")
NULLABLE_JSON_VALUE = JSON(none_as_null=True).with_variant(
    JSONB(none_as_null=True), "postgresql"
)


class Base(DeclarativeBase):
    type_annotation_map: ClassVar[dict[type, TypeEngine]] = {
        str: Text(),
        datetime: DateTime(timezone=True),
    }


class Facility(Base):
    __tablename__ = "facilities"

    id: Mapped[UUID] = mapped_column(primary_key=True)
    name: Mapped[str]
    slug: Mapped[str] = mapped_column(unique=True)
    address_label: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class SopChunk(Base):
    __tablename__ = "sop_chunks"
    __table_args__ = (
        UniqueConstraint(
            "facility_id",
            "sop_key",
            "version",
            "section_anchor",
            "chunk_index",
            name="uq_sop_facility_chunk",
        ),
        Index(
            "uq_sop_global_chunk",
            "sop_key",
            "version",
            "section_anchor",
            "chunk_index",
            unique=True,
            postgresql_where=text("facility_id IS NULL"),
            sqlite_where=text("facility_id IS NULL"),
        ),
        CheckConstraint(f"domain IN {DOMAINS}", name="ck_sop_domain"),
        CheckConstraint("chunk_index >= 0", name="ck_sop_chunk_index"),
        Index("ix_sop_scope_domain_active", "facility_id", "domain", "active"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    facility_id: Mapped[UUID | None] = mapped_column(ForeignKey("facilities.id"))
    sop_key: Mapped[str]
    version: Mapped[str]
    domain: Mapped[str]
    source_path: Mapped[str]
    section_anchor: Mapped[str]
    chunk_index: Mapped[int]
    body: Mapped[str]
    embedding: Mapped[list[float]] = mapped_column(Vector(EMBEDDING_DIMENSIONS))
    embedding_model: Mapped[str]
    active: Mapped[bool] = mapped_column(server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Zone(Base):
    __tablename__ = "zones"
    __table_args__ = (
        UniqueConstraint(
            "facility_id",
            "building_code",
            "floor_code",
            "zone_code",
            name="uq_zone_location",
        ),
        UniqueConstraint(
            "facility_id",
            "building_code",
            "floor_code",
            "svg_element_id",
            name="uq_zone_svg",
        ),
        UniqueConstraint("facility_id", "id", name="uq_zone_facility_id"),
        CheckConstraint(
            "view_state IN ('clear', 'routine', 'urgent', 'critical', 'escalated')",
            name="ck_zone_state",
        ),
        CheckConstraint("view_version >= 0", name="ck_zone_version"),
        Index("ix_zone_dirty", "id", postgresql_where=text("projection_dirty")),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    facility_id: Mapped[UUID] = mapped_column(
        ForeignKey("facilities.id"), server_default=DEMO_FACILITY_DEFAULT
    )
    building_code: Mapped[str]
    floor_code: Mapped[str]
    zone_code: Mapped[str]
    label: Mapped[str]
    svg_element_id: Mapped[str]
    view_state: Mapped[str] = mapped_column(server_default="clear")
    view_version: Mapped[int] = mapped_column(BigInteger, server_default="0")
    projection_dirty: Mapped[bool] = mapped_column(server_default=text("false"))
    active_incident_ids: Mapped[list[str]] = mapped_column(
        JSON_VALUE, server_default=text("'[]'")
    )
    updated_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Technician(Base):
    __tablename__ = "technicians"
    __table_args__ = (
        CheckConstraint(f"trade IN {DOMAINS}", name="ck_technician_trade"),
        UniqueConstraint("facility_id", "id", name="uq_technician_facility_id"),
        Index(
            "ix_technician_scope_dispatch",
            "facility_id",
            "trade",
            "active",
            "on_duty",
            "id",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    facility_id: Mapped[UUID] = mapped_column(
        ForeignKey("facilities.id"), server_default=DEMO_FACILITY_DEFAULT
    )
    email: Mapped[str | None]
    display_name: Mapped[str]
    trade: Mapped[str]
    active: Mapped[bool] = mapped_column(server_default=text("true"))
    on_duty: Mapped[bool] = mapped_column(server_default=text("true"))
    last_assigned_at: Mapped[datetime | None]


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(
            "role IN ('manager', 'technician', 'resident', 'guard')",
            name="ck_user_role",
        ),
        CheckConstraint(
            "(role = 'technician') = (technician_id IS NOT NULL)",
            name="ck_user_technician_role",
        ),
        ForeignKeyConstraint(
            ["facility_id", "technician_id"],
            ["technicians.facility_id", "technicians.id"],
            name="fk_user_facility_technician",
        ),
        Index("ix_user_facility_role", "facility_id", "role"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    facility_id: Mapped[UUID] = mapped_column(ForeignKey("facilities.id"))
    email: Mapped[str] = mapped_column(unique=True)
    name: Mapped[str]
    password_hash: Mapped[str]
    reset_token_hash: Mapped[str | None] = mapped_column(unique=True)
    reset_expires_at: Mapped[datetime | None]
    session_version: Mapped[int] = mapped_column(server_default="0")
    role: Mapped[str]
    technician_id: Mapped[UUID | None] = mapped_column(unique=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class PendingSignup(Base):
    __tablename__ = "pending_signups"
    __table_args__ = (
        Index("ix_pending_signup_email_sent", "email", "sent_at"),
        Index("ix_pending_signup_created", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    email: Mapped[str]
    kind: Mapped[str]
    details: Mapped[dict] = mapped_column(JSON_VALUE)
    password_hash: Mapped[str]
    otp_hash: Mapped[str]
    otp_expires_at: Mapped[datetime]
    attempts: Mapped[int] = mapped_column(server_default="0")
    sends: Mapped[int] = mapped_column(server_default="1")
    created_at: Mapped[datetime]
    sent_at: Mapped[datetime]


class WorkOrder(Base):
    __tablename__ = "work_orders"
    __table_args__ = (
        CheckConstraint(
            "status IN ('reported', 'needs_retake', 'needs_review', 'open', 'assigned',"
            " 'acknowledged', 'resolved', 'dismissed')",
            name="ck_work_order_status",
        ),
        CheckConstraint(f"domain IN {DOMAINS}", name="ck_work_order_domain"),
        CheckConstraint(
            "priority IN ('P1', 'P2', 'P3')", name="ck_work_order_priority"
        ),
        CheckConstraint(
            "evidence_revision >= 0", name="ck_work_order_evidence_revision"
        ),
        CheckConstraint(
            "issued_at IS NULL OR (priority IS NOT NULL AND ack_due_at IS NOT NULL)",
            name="ck_work_order_issued_fields",
        ),
        Index("ix_work_order_zone_status", "zone_id", "status"),
        Index("ix_work_order_facility_reported", "facility_id", "reported_at", "id"),
        Index(
            "ix_work_order_technician_load",
            "facility_id",
            "technician_id",
            "status",
            postgresql_where=text("issued_at IS NOT NULL"),
            sqlite_where=text("issued_at IS NOT NULL"),
        ),
        ForeignKeyConstraint(
            ["facility_id", "zone_id"],
            ["zones.facility_id", "zones.id"],
            name="fk_order_facility_zone",
        ),
        ForeignKeyConstraint(
            ["facility_id", "technician_id"],
            ["technicians.facility_id", "technicians.id"],
            name="fk_order_facility_technician",
        ),
        Index("ix_work_order_intake", "status", "run_lease_until"),
        Index(
            "ix_work_order_due_p1",
            "ack_due_at",
            "id",
            postgresql_where=text(
                "issued_at IS NOT NULL AND acknowledged_at IS NULL AND escalated_at IS NULL"
                " AND priority = 'P1' AND status IN ('open', 'assigned')"
            ),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    facility_id: Mapped[UUID] = mapped_column(
        ForeignKey("facilities.id"), server_default=DEMO_FACILITY_DEFAULT
    )
    zone_id: Mapped[UUID]
    reporter_ref: Mapped[str]
    reporter_role: Mapped[str | None]
    evidence_revision: Mapped[int] = mapped_column(server_default="0")
    evidence: Mapped[dict] = mapped_column(JSON_VALUE)
    run_id: Mapped[UUID | None]
    run_lease_until: Mapped[datetime | None]
    status: Mapped[str] = mapped_column(server_default="reported")
    domain: Mapped[str | None]
    priority: Mapped[str | None]
    assessment: Mapped[dict | None] = mapped_column(NULLABLE_JSON_VALUE)
    parts: Mapped[list] = mapped_column(JSON_VALUE, server_default=text("'[]'"))
    dispatch_ready: Mapped[bool] = mapped_column(server_default=text("false"))
    technician_id: Mapped[UUID | None]
    triaged_at: Mapped[datetime | None]
    issued_at: Mapped[datetime | None]
    ack_due_at: Mapped[datetime | None]
    acknowledged_at: Mapped[datetime | None]
    repair_completed_at: Mapped[datetime | None]
    repair_note: Mapped[str | None] = mapped_column(String(240))
    escalated_at: Mapped[datetime | None]
    reported_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(server_default=func.now())


class EmailNotification(Base):
    __tablename__ = "email_notifications"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('assignment', 'sla_escalation', 'incident_reported', 'repair_completed')",
            name="ck_email_kind",
        ),
        Index(
            "ix_email_pending",
            "created_at",
            postgresql_where=text("completed_at IS NULL"),
            sqlite_where=text("completed_at IS NULL"),
        ),
    )

    incident_id: Mapped[UUID] = mapped_column(
        ForeignKey("work_orders.id"), primary_key=True
    )
    kind: Mapped[str] = mapped_column(primary_key=True)
    run_id: Mapped[UUID | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    completed_at: Mapped[datetime | None]


class AgentTrace(Base):
    __tablename__ = "agent_traces"
    __table_args__ = (
        Index("ix_trace_incident_id", "incident_id", "id"),
        Index("ix_trace_run_event", "incident_id", "run_id", "event"),
        Index(
            "uq_trace_idempotency",
            "incident_id",
            "event",
            "idempotency_key",
            unique=True,
            postgresql_where=text("idempotency_key IS NOT NULL"),
        ),
        Index(
            "uq_trace_write_request",
            "event",
            "idempotency_key",
            unique=True,
            postgresql_where=text(
                "idempotency_key IS NOT NULL AND tool_name IS NOT NULL"
            ),
            sqlite_where=text("idempotency_key IS NOT NULL AND tool_name IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(
        BigInteger().with_variant(Integer(), "sqlite"),
        Identity(always=True),
        primary_key=True,
    )
    incident_id: Mapped[UUID] = mapped_column(ForeignKey("work_orders.id"))
    run_id: Mapped[UUID | None]
    event: Mapped[str]
    tool_name: Mapped[str | None]
    idempotency_key: Mapped[UUID | None]
    request_hash: Mapped[str | None]
    details: Mapped[dict] = mapped_column(JSON_VALUE)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
