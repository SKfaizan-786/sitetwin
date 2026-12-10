import type { Report, ReviewAction, WorkOrder, ZoneTag } from "./contracts";

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch("/api/backend/" + path, {cache: "no-store", ...init});
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof data?.detail === "string" ? data.detail : "Request failed (" + response.status + ")");
  }
  return data as T;
}

function postJson(value: unknown): RequestInit {
  return {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(value)};
}

export const submitReport = (body: FormData) => api<Report>("reports", {method: "POST", body});
export const confirmZone = (id: string, tag: ZoneTag) =>
  api<Report>("incidents/" + id + "/confirm-zone", postJson({
    building_code: tag.building_code, floor_code: tag.floor_code, zone_code: tag.zone_code,
  }));
export const reviewIncident = (id: string, action: ReviewAction, requestId: string) =>
  api<Report>("incidents/" + id + "/review", postJson({action, request_id: requestId}));
export const acknowledge = (id: string) =>
  api<WorkOrder>("work-orders/" + id + "/acknowledge", {method: "POST"});
export const assignTechnician = (id: string, technicianId: string, safetyCleared: boolean) =>
  api<WorkOrder>("work-orders/" + id + "/assign", postJson({technician_id: technicianId, safety_cleared: safetyCleared}));
export const completeWork = (id: string, note: string) =>
  api<WorkOrder>("work-orders/" + id + "/complete-work", postJson({repair_note: note.trim() || null}));
export const simulateSlaBreach = (id: string) =>
  api<{checked: number; escalated: number; failures: number}>("work-orders/" + id + "/simulate-sla-breach", {method: "POST"});
