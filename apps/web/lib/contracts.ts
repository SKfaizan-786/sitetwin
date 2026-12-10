export const roles = ["resident", "guard", "manager", "technician"] as const;
export type Role = (typeof roles)[number];
export const roleLabels: Record<Role, string> = {
  resident: "Resident", guard: "Guard", manager: "Facility Manager", technician: "Technician",
};

export type ZoneTag = { building_code: string; floor_code: string; zone_code: string };
export type Location = ZoneTag & {id: string; label: string};
export type ZoneState = "clear" | "routine" | "urgent" | "critical" | "escalated";
export type OrderStatus = "reported" | "needs_retake" | "needs_review" | "open" | "assigned" | "acknowledged" | "resolved" | "dismissed";
export type Priority = "P1" | "P2" | "P3";
export type Danger = "smoke_at_motor" | "smoke_at_air_handler" | "flooding_near_electrical" | "falling_material";
export type AcousticPattern = "quiet" | "steady" | "rattling" | "hiss";
export type AcousticProfile = {
  duration_seconds: number; rms_dbfs: number; dominant_frequency_hz: number | null;
  spectral_centroid_hz: number | null; clipping_ratio: number;
  peak_dbfs?: number | null; band_energy?: [number, number, number] | null; pattern?: AcousticPattern | null;
};
export type GPS = { lat: number; lng: number };
export type Report = {
  incident_id: string; evidence_revision: number; status: OrderStatus; priority: Priority | null;
  branch: "processing" | "needs_retake" | "manager_review" | "work_order" | "closed";
  reason: string | null; zone_confirmation_required: boolean;
};
export type ReporterIncident = {
  incident_id: string; location: Location; reported_at: string;
  status: "reported" | "assigned" | "acknowledged" | "repair_complete" | "resolved" | "closed";
};
export type Incident = {
  id: string; status: OrderStatus; priority: Priority | null; ack_due_at: string | null;
  acknowledged_at: string | null; escalated_at: string | null;
  sla_state: "inactive" | "awaiting_ack" | "overdue" | "acknowledged" | "escalated";
};
export type Citation = { chunk_id: string; citation_id: string; version: string; section_anchor: string };
export type WorkOrder = Incident & {
  repair_completed_at: string | null; repair_note: string | null;
  display_code: string;
  zone_id: string; zone_confirmation_required: boolean; domain: string | null;
  technician_id: string | null; reported_at: string; issued_at: string | null; updated_at: string;
  dispatch_ready: boolean; immediate_danger: string | null;
  assessment: {
    reason: string; citations: Citation[]; observations: string[]; confidence: number | null;
    photo_assessment?: "usable" | "blurry" | "dark" | "irrelevant" | "contradictory" | null;
  } | null;
  parts: { name: string; part_number: string | null; evidence_chunk_id: string }[];
  part_disposition: "supported" | "verify_on_site" | null;
};
export type GroundedSop = Citation & { title: string; safety: string[]; common_spares: string[]; excerpt: string };
export type WorkOrderDetail = WorkOrder & {
  reporter_note?: string | null;
  location?: (ZoneTag & {label:string}) | null;
  technician: { name: string; trade: string } | null; grounded_sops: GroundedSop[];
  acoustic_profile: AcousticProfile | null; model_name: string | null;
  has_photo_thumbnail: boolean; can_simulate_sla_breach: boolean;
};
export type StepState = "waiting" | "active" | "complete" | "skipped" | "failed";
export type TriageProgress = {
  report: Report; sensors: StepState; sops: StepState; work_order: StepState; twin: StepState; finished: boolean;
};
export type Zone = ZoneTag & {
  id: string; label: string; svg_element_id: string; view_state: ZoneState;
  view_version: number; updated_at: string; active_incidents: Incident[];
};
export type Snapshot = { server_time: string; zones: Zone[]; work_orders: WorkOrder[] };
export type ActivityItem = {
  id: number; order_id: string; zone_id: string; message: string; created_at: string;
};
export type Trace = {
  id: number; incident_id: string; run_id: string | null; event: string;
  tool_name: string | null; idempotency_key: string | null; details: Record<string, unknown>; created_at: string;
};
export type ReviewAction = "rerun" | "dismiss" | "resolve";
