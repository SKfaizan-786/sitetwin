"use client";

import { Building2, Droplets, Wind, Zap } from "lucide-react";
import {useState} from "react";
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

export const zoneIcons = {electrical:Zap, water:Droplets, hvac:Wind, common:Building2};
export function zoneDomain(name: string) {
  if (/electrical|panel|shaft/i.test(name)) return "electrical";
  if (/pump|water|tank/i.test(name)) return "water";
  if (/hvac|ahu|\bac\b/i.test(name.replaceAll("_", " "))) return "hvac";
  return "common";
}

export function FloorSummary({label,zones}: {label:string; zones:Zone[]}) {
  const issues=zones.reduce((sum,z)=>sum+z.active_incidents.length,0);
  return <p className="floor-summary">{label} · {zones.length} {zones.length===1?"zone":"zones"} monitored · {issues} active {issues===1?"issue":"issues"}</p>;
}

function PlanRoom({zone, label, fullLabel, elementId, fallbackId, xy: [x,y,w,h], selected, hidden=false, now, onSelect}: {
  zone?:Zone; label:string; fullLabel:string; elementId:string; fallbackId:string;
  xy:readonly number[]; selected?:string|null; hidden?:boolean; now:number; onSelect:(id:string)=>void;
}) {
  const Icon = zoneIcons[zoneDomain(fullLabel+" "+(zone?.zone_code ?? ""))];
  const state = zone?.view_state;
  const id = zone?.id ?? fallbackId;
  const count = zone?.active_incidents.length ?? 0;
  const incident = leadingIncident(zone?.active_incidents ?? []);
  const sla = incident && countdown(incident, now, true);
  const status = state ? statusLabels[state] : "Awaiting live state";
  const tooltip = count ? count + " " + status + (count === 1 ? " Work Order" : " Work Orders") + " · Click to inspect"
    : status + (state ? " · 0 active issues" : "");
  const activate = () => onSelect(id);
  return <g id={elementId} role={hidden ? undefined : "button"} tabIndex={hidden ? undefined : 0}
    aria-label={hidden ? undefined : fullLabel + " · " + tooltip} aria-hidden={hidden || undefined}
    aria-pressed={hidden ? undefined : selected === id} className={"plan-room state-" + (state ?? "unknown") + (hidden ? " room-filtered" : "")}
    onClick={hidden ? undefined : activate} onKeyDown={(e) => {
      if (hidden) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
    }}>
    <title>{fullLabel + " · " + tooltip}</title>
    <rect className="room-outline" x={x} y={y} width={w} height={h} />
    <Icon x={x+12} y={y+12} size={24} strokeWidth={1.5} aria-hidden="true"/>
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
}

function floorRank(code:string) {
  const floor=code.toLowerCase().replace(/[ _-]/g,"");
  if (/^(b|basement)\d*$/.test(floor)) return -Number(floor.match(/\d+/)?.[0] || 1);
  if (/^(g|gf|ground|groundfloor)$/.test(floor)) return 0;
  if (/^(floor|level|f)?\d+$/.test(floor)) return Number(floor.match(/\d+/)![0]);
  return /^(terrace|roof|t)$/.test(floor) ? Infinity : Number.MAX_SAFE_INTEGER;
}

export function CustomPlan({zones, selected, offset, onSelect}:{
  zones:Zone[]; selected:string|null; offset:number; onSelect:(id:string)=>void;
}) {
  const now=useClock()+offset;
  const [filter,setFilter]=useState<string|null>(null);
  const [selectedBlock,setBlock]=useState<string|null>(null);
  const blocks=[...new Set(zones.map(zone=>zone.building_code))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
  const block=selectedBlock && blocks.includes(selectedBlock)?selectedBlock:blocks[0];
  const blockZones=zones.filter(zone=>zone.building_code===block);
  const floors=[...new Set(blockZones.map(zone=>zone.floor_code))].sort((a,b)=>floorRank(a)-floorRank(b) || a.localeCompare(b,undefined,{numeric:true}));
  const active=filter && floors.includes(filter)?filter:null;
  const rooms=blockZones.sort((a,b)=>
    floors.indexOf(a.floor_code)-floors.indexOf(b.floor_code) || a.building_code.localeCompare(b.building_code,undefined,{numeric:true}) || a.label.localeCompare(b.label));
  const columns=rooms.length<=4 ? 2 : 3;
  const rows=Math.ceil(rooms.length/columns);
  const height=60+rows*150;
  return <>{blocks.length>1 && <div className="block-tabs" role="group" aria-label="Choose block">
    {blocks.map(code=><button key={code} aria-pressed={block===code} onClick={()=>{setBlock(code);setFilter(null);}}>{code.replace(/[-_]/g," ")}</button>)}</div>}
    <div className="floor-filters" role="group" aria-label="Filter floor plan">
    <button aria-pressed={!active} onClick={()=>setFilter(null)}>All Floors</button>
    {floors.map(floor=><button key={floor} aria-pressed={active===floor} onClick={()=>setFilter(floor)}>{floor}</button>)}
    </div>{active && <FloorSummary label={active} zones={blockZones.filter(z=>z.floor_code===active)}/>}<div className="plan-scroll"><svg className="floor-plan custom-plan" viewBox={`0 0 714 ${height}`} aria-label="Facility floor plan">
      <defs><pattern id="facility-grid" width="14" height="14" patternUnits="userSpaceOnUse"><path d="M14 0H0V14" fill="none" stroke="#dce6df"/></pattern></defs>
      <rect width="714" height={height} fill="url(#facility-grid)"/>
      <rect x="15" y="32" width="684" height={height-46} fill="#fcfdf9" stroke="#99aaa4" strokeWidth="2"/>
      <text x="655" y="23" className="svg-note">N &uarr;</text>
      {rooms.map((room,index)=>{
        const row=Math.floor(index/columns);
        const width=660/columns;
        const x=27+index%columns*width, y=42+row*150;
        const location=room.building_code+" / "+room.floor_code;
        return <g key={room.id} aria-label={location}>
          <text x={x+4} y={y+13} className="svg-note"><title>{location}</title>{location.length>26?location.slice(0,25)+"…":location}</text>
          <PlanRoom zone={room} fallbackId={room.id} elementId={"room-"+room.id} label={room.label.slice(0,23)} fullLabel={room.label}
            hidden={Boolean(active && active!==room.floor_code)} xy={[x,y+20,width-8,116]} selected={selected} now={now} onSelect={onSelect}/>
          <path pointerEvents="none" d={`M${x+width-46} ${y+136}v-16a16 16 0 0 1 16 16`} fill="none" stroke="#9aae9e"/>
          <path d={`M${x} ${y+143}h${width}`} stroke="#b9c8bd" strokeDasharray="5 4"/>
        </g>;
      })}
    </svg></div></>;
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
      return <PlanRoom key={seed.id} zone={zone} label={label} fullLabel={seed.label} elementId={seed.svg_element_id}
        fallbackId={seed.id} xy={[x,y,w,h]} selected={selected} hidden={Boolean(floors && !floors.includes(seed.floor_code))}
        now={now} onSelect={onSelect}/>;
    })}
  </svg>;
}
