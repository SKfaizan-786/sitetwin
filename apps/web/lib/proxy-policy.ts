import type { Role } from "./contracts";

const id = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const incident = new RegExp("^incidents/" + id + "/(traces|confirm-zone|review)$", "i");
const acknowledge = new RegExp("^work-orders/" + id + "/acknowledge$", "i");

export function allowed(role: Role, method: string, path: string) {
  const reporter = role === "resident" || role === "guard" || role === "manager";
  const orders = role === "manager" || role === "technician";
  const action = incident.exec(path)?.[1];
  if (method === "GET") {
    if (path === "work-orders") return orders;
    return role === "manager" && (path === "twin/stream" || path === "twin/zones" || action === "traces");
  }
  if (method === "POST") {
    if (path === "reports" || action === "confirm-zone") return reporter;
    if (action === "review") return role === "manager";
    return orders && acknowledge.test(path);
  }
  return false;
}
