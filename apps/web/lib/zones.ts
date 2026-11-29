import type { Zone } from "./contracts";

export const floorLabels: Record<string, string> = {
  B: "Basement", G: "Ground", "1": "Level 1", "2": "Level 2", "3": "Level 3", T: "Terrace",
};
export const zoneSeeds: Zone[] = [
  ["B", "pump-room", "Basement Pump Room", "54ef78c7-c59a-5c4a-9fd4-07db0651bc78"],
  ["G", "lobby", "Ground Lobby", "3700fe19-9877-5e66-ab26-9d87f0c2780f"],
  ["G", "electrical-panel", "Ground Electrical Panel", "f4328958-358d-5a8b-9be9-e8106b833393"],
  ["1", "common-area", "Floor 1 Common Area", "ebfea6c5-e293-5f68-824f-57aa59a45978"],
  ["2", "common-area", "Floor 2 Common Area", "d8c3df87-6adc-51b2-8c64-4deb3f03b087"],
  ["3", "common-area", "Floor 3 Common Area", "4bbafd6b-4512-5f02-a4f2-f79902ef24ae"],
  ["T", "water-tank", "Terrace Water Tank", "51c9a04f-af50-588c-8318-acc6a8bb857b"],
].map(([floor, code, label, id]) => ({
  id, building_code: "demo", floor_code: floor, zone_code: code, label,
  svg_element_id: "zone-" + floor.toLowerCase() + "-" + code,
  view_state: "clear", view_version: 0, updated_at: "", active_incidents: [],
}));

export const statusLabels = {
  clear: "Healthy", routine: "Routine", urgent: "Urgent", critical: "Critical", escalated: "Escalated",
};

export const sopSource = (id: string) => ({
  ELEC: "electrical-motor.md", PLUMB: "plumbing-water.md", HVAC: "hvac-ac.md", CIVIL: "civil-safety.md",
}[id.split("-")[1]]);
