"use client";

import { statusLabels, zoneSeeds } from "@/lib/zones";
import type { Zone } from "@/lib/contracts";

const rooms = [
  { label: "Pump room", xy: [34, 263, 158, 123] },
  { label: "Ground lobby", xy: [201, 197, 214, 189] },
  { label: "Electrical", xy: [34, 105, 158, 149] },
  { label: "Level 1 common", xy: [201, 29, 158, 119] },
  { label: "Level 2 common", xy: [370, 29, 158, 119] },
  { label: "Level 3", xy: [426, 197, 102, 189] },
  { label: "Terrace tank", xy: [538, 105, 142, 281] },
] as const;

export function FloorPlan({zones, selected, onSelect}: {
  zones: Zone[]; selected?: string | null; onSelect: (id: string) => void;
}) {
  return <svg className="floor-plan" viewBox="0 0 714 426" aria-label="Demo building schematic with seven interactive zones">
    <defs>
      <pattern id="blueprint-grid" width="14" height="14" patternUnits="userSpaceOnUse">
        <path d="M14 0H0V14" fill="none" stroke="#dce6df" strokeWidth=".7" />
      </pattern>
    </defs>
    <rect width="714" height="426" rx="10" fill="url(#blueprint-grid)" />
    <path d="M29 100H195V24H534V100H685V391H29Z" fill="#fcfdf9" stroke="#99aaa4" strokeWidth="2" />
    <path d="M195 171H534M195 179H534M36 259H194M202 391H414" stroke="#c4cfca" strokeWidth="2" strokeDasharray="6 6" fill="none" />
    <path d="M214 385v-27a27 27 0 0 1 27 27M414 210h-26a26 26 0 0 0 26 26M196 274h22a22 22 0 0 1-22 22" fill="none" stroke="#899e95" />
    <text x="40" y="80" className="svg-note">SERVICE WING</text>
    <text x="251" y="173" className="svg-note">COMMON CORRIDOR</text>
    <text x="591" y="75" className="svg-note">N ↑</text>
    {rooms.map(({label, xy: [x,y,w,h]}, index) => {
      const seed = zoneSeeds[index];
      const zone = zones.find((entry) => entry.svg_element_id === seed.svg_element_id);
      const state = zone?.view_state;
      const id = zone?.id ?? seed.id;
      const count = zone?.active_incidents.length ?? 0;
      const activate = () => onSelect(id);
      return <g key={seed.svg_element_id} id={seed.svg_element_id} role="button" tabIndex={0}
        aria-label={seed.label + " · " + (state ? statusLabels[state] : "Awaiting live state")}
        aria-pressed={selected === id} className={"plan-room state-" + (state ?? "unknown")}
        onClick={activate} onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
        }}>
        <rect className="room-outline" x={x} y={y} width={w} height={h} />
        <path className="room-detail" d={`M${x+12} ${y+33}v-17h24v17z M${x+19} ${y+16}v17 M${x+26} ${y+16}v17 M${x+12} ${y+24}h24`} />
        <title>{seed.label}</title>
        <text x={x + 12} y={y + 64} className="room-label">{label}</text>
        <text x={x + 12} y={y + 85} className="room-status">{state ? statusLabels[state] : "Awaiting data"}</text>
        {count > 0 && <g><circle cx={x+w-17} cy={y+20} r="11" className="room-count"/><text x={x+w-17} y={y+24} textAnchor="middle" className="room-count-label">{count}</text></g>}
      </g>;
    })}
  </svg>;
}
