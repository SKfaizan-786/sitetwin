import type { Role } from "./contracts";

const id = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const facilityZone = new RegExp("^facility/zones/" + id + "$");
const incident = new RegExp("^incidents/" + id + "/(traces|confirm-zone|review|progress)$");
const workOrder = new RegExp("^work-orders/" + id + "/(acknowledge|assign|assignment-options|complete-work|detail|thumbnail|simulate-sla-breach)$");

export function allowed(role: Role, method: string, path: string) {
  const reporter = role === "resident" || role === "guard" || role === "manager";
  const orders = role === "manager" || role === "technician";
  const action = incident.exec(path)?.[1];
  const orderAction = workOrder.exec(path)?.[1];
  if (method === "DELETE") return path === "auth/me" || (role === "manager" && facilityZone.test(path));
  if (method === "PATCH") return path === "auth/me";
  if (method === "GET") {
    if (path === "reports/mine") return role === "resident" || role === "guard";
    if (path === "facility/locations") return reporter;
    if (path === "facility/technicians" || path === "facility/members" || orderAction === "assignment-options") return role === "manager";
    if (path === "work-orders" || orderAction === "detail" || orderAction === "thumbnail") return orders;
    if (action === "progress") return reporter;
    return role === "manager" && (path === "twin/stream" || path === "twin/zones" || path === "twin/activity" || action === "traces");
  }
  if (method === "POST") {
    if (path === "facility/transfer-management" || path === "facility/zones" || path === "facility/technicians") return role === "manager";
    if (path === "reports" || action === "confirm-zone") return reporter;
    if (action === "review" || orderAction === "assign" || orderAction === "simulate-sla-breach") return role === "manager";
    if (orderAction === "complete-work") return role === "technician";
    return orders && orderAction === "acknowledge";
  }
  return false;
}
