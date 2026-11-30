"use client";

import { statusLabels, zoneSeeds } from "@/lib/zones";
import type { Incident, Zone } from "@/lib/contracts";
import { countdown, useClock } from "./orders";

const rooms = [
  { label: "Pump room", xy: [34, 263, 158, 123] },
  { label: "Ground lobby", xy: [201, 197, 214, 189] },
  { label: "Electrical", xy: [34, 105, 158, 149] },
  { label: "Level 1 common", xy: [201, 29, 158, 119] },
  { label: "Level 2 common", xy: [370, 29, 158, 119] },
  { label: "Level 3", xy: [426, 197, 102, 189] },
  { label: "Terrace tank", xy: [538, 105, 142, 281] },
] as const;

function leadingIncident(incidents: Incident[]) {
  return [...incidents].sort((a, b) =>
    Number(Boolean(b.escalated_at)) - Number(Boolean(a.escalated_at)) ||
    (a.priority ?? "P9").localeCompare(b.priority ?? "P9") ||
    Number(!a.ack_due_at || Boolean(a.acknowledged_at)) - Number(!b.ack_due_at || Boolean(b.acknowledged_at)) ||
    (a.ack_due_at ?? "").localeCompare(b.ack_due_at ?? ""),
  )[0];
}

export function FloorPlan({zones, selected, floors, offset = 0, onSelect}: {
  zones: Zone[]; selected?: string | null; floors?: readonly string[]; offset?: number; onSelect: (id: string) => void;
}) {
  const now = useClock() + offset;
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
      const incident = leadingIncident(zone?.active_incidents ?? []);
      const hidden = Boolean(floors && !floors.includes(seed.floor_code));
      const sla = incident && countdown(incident, now, true);
      const status = state ? statusLabels[state] : "Awaiting live state";
      const tooltip = count ? count + " " + status + (count === 1 ? " Work Order" : " Work Orders") + " · Click to inspect"
        : status + (state ? " · 0 active issues" : "");
      const activate = () => onSelect(id);
      return <g key={seed.svg_element_id} id={seed.svg_element_id} role={hidden ? undefined : "button"} tabIndex={hidden ? undefined : 0}
        aria-label={hidden ? undefined : seed.label + " · " + tooltip} aria-hidden={hidden || undefined}
        aria-pressed={hidden ? undefined : selected === id} className={"plan-room state-" + (state ?? "unknown") + (hidden ? " room-filtered" : "")}
        onClick={hidden ? undefined : activate} onKeyDown={(e) => {
          if (hidden) return;
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
        }}>
        <title>{tooltip}</title>
        <rect className="room-outline" x={x} y={y} width={w} height={h} />
        {count ? <g transform={`translate(${x + 12} ${y + 14})`} className="room-fault" aria-hidden="true">
          <path d="M10 1 19 17H1L10 1Z M10 7v4 M10 14h.01"/>
        </g> : <path className="room-detail" d={`M${x+12} ${y+33}v-17h24v17z M${x+19} ${y+16}v17 M${x+26} ${y+16}v17 M${x+12} ${y+24}h24`} />}
        <text x={x + 12} y={y + 64} className="room-label">{label}</text>
        {count > 0 && <g aria-hidden="true" transform={`translate(${x + 16} ${y + 81})`}>
          <circle r="5" className="room-radar"/><circle r="3.6" className="room-dot"/>
        </g>}
        <text x={x + (count ? 25 : 12)} y={y + 85} className="room-status">{state ? statusLabels[state] : "Awaiting data"}</text>
        {count > 0 && <g><circle cx={x+w-17} cy={y+20} r="11" className="room-count"/><text x={x+w-17} y={y+24} textAnchor="middle" className="room-count-label">{count}</text></g>}
        {sla && sla !== "No active SLA" && <g transform={`translate(${x + 12} ${y + 93})`} className="room-sla">
          <rect width={Math.min(w - 24, 78)} height="16" rx="5"/><text x="6" y="11">{sla}</text>
        </g>}
      </g>;
    })}
  </svg>;
}
