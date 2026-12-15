"use client";

import { Building2, ChevronDown, ChevronLeft, ChevronRight, Droplets, Wind, Zap } from "lucide-react";
import {useEffect, useRef, useState} from "react";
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

function shorten(text:string, limit:number) {
  return text.length > limit ? text.slice(0,limit-1)+"\u2026" : text;
}

function wing(zone:Zone) {
  const floor = zone.floor_code.toLowerCase().replace(/[ _-]/g,"");
  if (floorRank(floor)<0 || /^(basement|service|utility|parking)/.test(floor)) return "service";
  if (floor==="t" || /^(terrace|roof)/.test(floor)) return "roof";
  return "main";
}

// Each pair of room banks faces a shared passage. Rebalance the last
// bank instead of leaving empty cells when a floor has an odd room count.
function blueprint(zones:Zone[], compact:boolean) {
  const width = compact ? 400 : 714;
  const service = zones.filter(z=>wing(z)==="service");
  const roof = zones.filter(z=>wing(z)==="roof");
  const main = zones.filter(z=>wing(z)==="main");
  const rooms: {zone:Zone;x:number;y:number;w:number;h:number;door:"top"|"bottom"|"left"|"right"}[] = [];
  const passages: {x:number;y:number;w:number;label:string}[] = [];
  const single = zones.length===1;
  // A large service or roof group needs its own passage instead of
  // stretching a small adjacent group to the full height of the plan.
  const longestWing = Math.max(service.length,roof.length);
  const sideWings = !compact && main.length>0 && longestWing>0 && longestWing<=Math.max(2,Math.ceil(main.length/2));
  const paired = !sideWings && service.length>0 && roof.length>0 && longestWing<=2*Math.min(service.length,roof.length);
  const core = single ? (compact ? 88 : 154) : 0;
  const left = sideWings && service.length ? 182 : 20;
  const right = width - (sideWings && roof.length ? 182 : 20) - core;
  let y = 36;

  function banks(group:Zone[], label:string) {
    if (!group.length) return;
    const span = right-left;
    const columns = Math.max(1,Math.floor(span/158));
    const rows = Math.ceil(group.length/columns);
    const count = Math.max(group.length>1 ? 2 : 1, rows);
    const wingHeight = sideWings ? 40+152*longestWing : 0;
    const h = Math.max(group.length===1 ? 178 : 138, (wingHeight-36*Math.ceil(count/2))/count);
    let start = 0;
    for (let row=0;row<count;row++) {
      const size = Math.ceil((group.length-start)/(count-row));
      const pitch = span/size;
      for(let i=0;i<size;i++) {
        rooms.push({zone:group[start++],x:left+i*pitch+5,y:y+5,w:pitch-10,h:h-10,door:row%2 ? "top" : "bottom"});
      }
      y+=h;
      if (row%2===0) {
        passages.push({x:left,y:y+18,w:span,label:row===0 ? label : "COMMON CORRIDOR"});
        y+=36;
      }
    }
  }
  if (!sideWings && !paired) banks(service,"SERVICE WING");
  banks(main,"COMMON CORRIDOR");
  if (!sideWings && !paired) banks(roof,"ROOF WING");

  // On phones, put both wings across the end of the main passage.
  const setback = paired ? y+34 : 76;
  const wingWidth = paired ? (width-40)/2 : 162;
  if (paired) y = setback+152*longestWing;
  function side(group:Zone[], x:number, door:"left"|"right") {
    const pitch = (y-setback)/group.length;
    group.forEach((zone,i)=>rooms.push({zone,x:x+5,y:setback+i*pitch+5,w:wingWidth-10,h:pitch-10,door}));
  }
  if (sideWings || paired) {
    if (service.length) side(service,20,"right");
    if (roof.length) side(roof,width-20-wingWidth,"left");
  }
  const wall = paired ? `M20 36H${width-20}V${y}H20Z` : `M20 ${setback}H${left}V36H${right}V${setback}H${width-20}V${y}H20Z`;
  return {width,height:y+20,wall,rooms,passages,core,setback,wingWidth};
}

function FloorTabs({floors, active, onChange}: {
  floors:string[]; active:string|null; onChange:(floor:string|null)=>void;
}) {
  const rail=useRef<HTMLDivElement>(null);
  const viewport=useRef<HTMLDivElement>(null);
  const [overflow,setOverflow]=useState(false);
  const [edges,setEdges]=useState({start:true,end:true});

  function updateEdges() {
    const el=viewport.current!;
    const start=el.scrollLeft<=1;
    const end=el.scrollLeft+el.clientWidth>=el.scrollWidth-1;
    setEdges(prev=>prev.start===start && prev.end===end ? prev : {start,end});
  }

  useEffect(()=>{
    const el=viewport.current!;
    const space=rail.current!;
    const strip=el.firstElementChild!;
    function measure() {
      // Compare with the entire rail so controls cannot keep themselves visible.
      setOverflow(strip.scrollWidth>space.clientWidth+1);
      updateEdges();
    }
    measure();
    if(typeof ResizeObserver==="undefined") return;
    const observer=new ResizeObserver(measure);
    [space,el,strip].forEach(node=>observer.observe(node));
    return ()=>observer.disconnect();
  },[]);

  function select(floor:string|null) {
    onChange(floor);
    const el=viewport.current!;
    const tab=floor && el.querySelectorAll("button")[floors.indexOf(floor)];
    if (overflow) el.scrollTo({left:tab ? tab.offsetLeft+(tab.offsetWidth-el.clientWidth)/2 : 0});
  }

  function slide(direction:number) {
    const el=viewport.current!;
    el.scrollBy({left:direction*el.clientWidth*.8});
  }

  return <div className="floor-filters floor-tabs" role="group" aria-label="Filter floor plan">
    <button aria-pressed={!active} onClick={()=>select(null)}>All Floors</button>
    <div className="floor-rail" ref={rail}>
      {overflow && <button className="floor-arrow" aria-label="Previous floors" disabled={edges.start}
        onClick={()=>slide(-1)}><ChevronLeft size={17}/></button>}
      <div className="floor-viewport" ref={viewport} onScroll={updateEdges}>
        <div className="floor-strip">
          {floors.map(floor=><button key={floor} aria-pressed={active===floor} onClick={()=>select(floor)}>{floor}</button>)}
        </div>
      </div>
      {overflow && <button className="floor-arrow" aria-label="Next floors" disabled={edges.end}
        onClick={()=>slide(1)}><ChevronRight size={17}/></button>}
      {overflow && floors.length>12 && <div className="floor-jump">
        <ChevronDown size={17} aria-hidden="true"/>
        <select aria-label="Jump to floor" value={active ?? ""} onChange={e=>select(e.target.value || null)}>
          <option value="">All Floors</option>
          {floors.map(floor=><option key={floor} value={floor}>{floor}</option>)}
        </select>
      </div>}
    </div>
  </div>;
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
  const container=useRef<HTMLDivElement>(null);
  const [compact,setCompact]=useState(false);
  useEffect(()=>{
    if (!container.current || typeof ResizeObserver==="undefined") return;
    const observer=new ResizeObserver(([entry])=>setCompact(entry.contentRect.width<535));
    observer.observe(container.current);
    return ()=>observer.disconnect();
  },[]);
  const {width,height,wall,rooms:plan,passages,core,setback,wingWidth}=blueprint(rooms,compact);
  return <>{blocks.length>1 && <div className="block-tabs" role="group" aria-label="Choose block">
    {blocks.map(code=><button key={code} aria-pressed={block===code} onClick={()=>{setBlock(code);setFilter(null);}}>{code.replace(/[-_]/g," ")}</button>)}</div>}
    <FloorTabs key={block} floors={floors} active={active} onChange={setFilter}/>
    {active && <FloorSummary label={active} zones={blockZones.filter(z=>z.floor_code===active)}/>}<div className="plan-scroll" ref={container}>
    <svg className="floor-plan custom-plan" viewBox={`0 0 ${width} ${height}`} aria-label="Facility floor plan">
      <defs><pattern id="facility-grid" width="14" height="14" patternUnits="userSpaceOnUse"><path d="M14 0H0V14" fill="none" stroke="#dce6df"/></pattern></defs>
      <rect width={width} height={height} fill="url(#facility-grid)"/>
      <path d={wall} fill="#fcfdf9" stroke="#899f96" strokeWidth="2.5"/>
      <text x="22" y="23" className="svg-note">{shorten((block ?? "").replace(/[-_]/g," ").toUpperCase(),35)}</text>
      <text x={width-52} y="23" className="svg-note">N &uarr;</text>
      {plan.some(r=>r.door==="right") && <text x="40" y={setback-14} className="svg-note">SERVICE WING</text>}
      {plan.some(r=>r.door==="left") && <text x={width-wingWidth} y={setback-14} className="svg-note">ROOF WING</text>}
      {core>0 && <g transform={`translate(${width-20-core} 76)`} fill="none" stroke="#9bafa4" aria-hidden="true">
        <rect x="6" y="6" width={core-12} height="126"/>
        {Array.from({length:11},(_,i)=><path key={i} d={`M6 ${14+i*10}h${core-12}`}/>)}
        <path d={`M${core/2} 124V26l-6 9m6 -9l6 9`} stroke="#57716a" strokeWidth="2"/>
      </g>}
      {passages.map(({x,y,w,label})=><g key={y} transform={`translate(${x} ${y})`}>
        <path d={`M0 -4H${w}M0 4H${w}`} stroke="#b6c8be" strokeWidth="1.5" strokeDasharray="6 5"/>
        <rect x={w/2-68} y="-10" width="136" height="20" fill="#fcfdf9"/>
        <text x={w/2} y="3" textAnchor="middle" className="svg-note">{label}</text>
      </g>)}
      {plan.map(({zone:room,x,y,w,h,door})=>{
        const location=room.building_code+" / "+room.floor_code;
        const swing = door==="left" ? `translate(${x} ${y+h-6}) rotate(-90)`
          : door==="right" ? `translate(${x+w} ${y+h-25}) rotate(90)`
          : `translate(${x+w-52} ${door==="top" ? y : y+h}) scale(1 ${door==="top" ? 1 : -1})`;
        return <g key={room.id} aria-label={location}>
          <PlanRoom zone={room} fallbackId={room.id} elementId={"room-"+room.id}
            label={shorten(room.label,Math.floor((w-24)/8.5))} fullLabel={room.label}
            hidden={Boolean(active && active!==room.floor_code)} xy={[x,y,w,h]} selected={selected} now={now} onSelect={onSelect}/>
          <g pointerEvents="none" aria-hidden="true">
            <text x={x+44} y={y+27} className="svg-note">{shorten(room.floor_code.replace(/[-_]/g," "),Math.floor((w-80)/7))}</text>
            <path transform={swing} d="M0 0V19A19 19 0 0 0 19 0" fill="none" stroke="#81988b" strokeWidth="1.4"/>
          </g>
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
