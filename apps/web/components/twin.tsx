"use client";

import { SelectField } from "./ui/select-field";

import { Activity, ClipboardCheck, Layers3, Radio, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useTwin, streamTwin } from "@/lib/twin-store";
import { floorLabels, statusLabels, zoneSeeds } from "@/lib/zones";
import { CustomPlan, FloorPlan, FloorSummary } from "./floor-plan";
import { Sheet } from "./ui/sheet";
import { OrderDetail, RepairVerification, readable } from "./orders";

const connectionLabels = {
  connecting: "Connecting", live: "Live feed", reconnecting: "Reconnecting", unavailable: "Feed unavailable",
};
const floorFilters = [
  {label: "All Floors", codes: undefined},
  {label: "Ground & Service", codes: ["B", "G"]},
  {label: "Levels 1–3", codes: ["1", "2", "3"]},
  {label: "Terrace", codes: ["T"]},
];

export function Twin({facilityName = "Demo Building", demo = true, onSetup,target}: {facilityName?: string; demo?: boolean; onSetup?:()=>void;target?:{incident:string;zone:string}|null}) {
  const {zones, orders, activity, selectedZone, selectZone, clockOffset, connection} = useTwin();
  const [orderId, setOrderId] = useState<string | null>(target?.incident ?? null);
  const [floorFilter, setFloorFilter] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    useTwin.getState().reset();
    if(target) useTwin.getState().selectZone(target.zone);
    void streamTwin(controller.signal);
    return () => controller.abort();
  }, [target]);

  const zone = zones.find((row) => row.id === selectedZone) ?? (demo ? zoneSeeds.find((row) => row.id === selectedZone) : undefined);
  const zoneOrders = orders.filter((order) => order.zone_id === zone?.id);
  const selectedOrder = zoneOrders.find((row) => row.id === orderId) ?? (orderId ? undefined : zoneOrders[0]);
  const waiting = orders.filter((order) => ["reported", "needs_review", "needs_retake"].includes(order.status)
    || (order.status === "open" && !order.technician_id) || order.repair_completed_at);
  const live = zones.length > 0 || connection === "live";
  const counts = [
    {label: "Monitored zones", value: live ? zones.length : "—", Icon: Layers3},
    {label: "Active work orders", value: live ? orders.filter((row) => row.issued_at).length : "—", Icon: ClipboardCheck},
    {label: "Awaiting review", value: live ? waiting.length : "—", Icon: Activity},
    {label: "Critical zones", value: live ? zones.filter((row) => ["critical", "escalated"].includes(row.view_state)).length : "—", Icon: ShieldAlert},
  ];

  function visit(zoneId: string, incidentId?: string) {
    setOrderId(incidentId ?? null); selectZone(zoneId);
  }
  return <>
    <div className="metrics">{counts.map(({label, value, Icon}) => <div className="metric panel" key={label}>
      <Icon size={19}/><strong>{value}</strong><span>{label}</span>
    </div>)}</div>
    <div className="dashboard-grid">
      <section className="panel map-panel">
        <div className="panel-heading row"><div><h2>Building overview</h2><p>{facilityName}</p></div>
          <span className={"connection " + connection}><Radio size={15}/>{connectionLabels[connection]}</span></div>
        {demo ? <><div className="floor-filters" role="group" aria-label="Filter floor plan">
          {floorFilters.map(({label}, index) => <button key={label} type="button" aria-pressed={index === floorFilter}
            onClick={() => setFloorFilter(index)}>{label}</button>)}
        </div>
        {floorFilter>0 && <FloorSummary label={floorFilters[floorFilter].label} zones={zones.filter(z=>floorFilters[floorFilter].codes?.includes(z.floor_code))}/>}
        <FloorPlan zones={zones} selected={selectedZone} floors={floorFilters[floorFilter].codes} offset={clockOffset} onSelect={visit}/>
        </> : zones.length ? <CustomPlan zones={zones} selected={selectedZone} offset={clockOffset} onSelect={visit}/> :
          live && <div className="empty"><h3>Add your first zone</h3><p>Your floor plan takes shape as you add locations.</p>
          <button className="button button-primary" onClick={onSetup}>Open Facility Setup</button></div>}
        <div className="legend">{(["clear","routine","urgent","critical","escalated"] as const).map((state) =>
          <span key={state}><i className={"dot state-" + state}/>{statusLabels[state]}</span>
        )}</div>
      </section>
      <aside className="dashboard-rail"><section className="panel queue-panel">
        <h2>Incident queue</h2>
        {!live ? <p className="muted" role="status">{connection === "unavailable" ? "Choose a manager session to view the feed." : "Waiting for the site feed…"}</p>
          : orders.length === 0 ? <p className="muted">No active incidents or review drafts.</p> : null}
        <div className="queue-list">{[...orders].sort((a, b) => {
          if (Boolean(a.escalated_at) !== Boolean(b.escalated_at)) return a.escalated_at ? -1 : 1;
          return (a.priority ?? "P9").localeCompare(b.priority ?? "P9") || b.reported_at.localeCompare(a.reported_at);
        }).map((order) => <button key={order.id} onClick={() => visit(order.zone_id, order.id)} className="queue-item">
          <span className={"priority " + (order.priority ? "priority-" + order.priority : "")}>{order.priority ?? "Draft"}</span>
          <span><strong>{zones.find((entry) => entry.id === order.zone_id)?.label ?? "Incident"}</strong>
          <small>{order.escalated_at ? "Escalated" : readable(order.status)}</small>{order.sla_state!=="inactive" && <span className="code-badge">{readable(order.sla_state)}</span>}
          <RepairVerification order={order}/></span>
        </button>)}</div>
      </section><section className="panel activity-feed"><h2>Recent activity &amp; MCP feed</h2>
        {activity.length ? <ul>{activity.map((message,index)=><li key={index}>{message}</li>)}</ul>
          : <p className="muted">{connection==="live"?"Live standby · Waiting for the first event.":connectionLabels[connection]}</p>}
      </section></aside>
    </div>
    {zone && <Sheet title={zone.label} description={demo ? (floorLabels[zone.floor_code] ?? zone.floor_code) + " · " + facilityName : zone.building_code + " / " + zone.floor_code + " · " + facilityName} onClose={() => selectZone(null)}>
      {!selectedOrder && <p className="muted">No active work orders or reports in this zone.</p>}
      {zoneOrders.length > 1 && <label>Incident<SelectField label="Incident" value={selectedOrder?.id} onValueChange={(value) => setOrderId(value)}>
        {zoneOrders.map((entry) => <option key={entry.id} value={entry.id}>{entry.priority ?? "Draft"} · {readable(entry.status)} · {entry.display_code}</option>)}
      </SelectField></label>}
      {selectedOrder && <OrderDetail key={selectedOrder.id} order={selectedOrder} role="manager" tag={zone} offset={clockOffset}/>}
    </Sheet>}
  </>;
}
