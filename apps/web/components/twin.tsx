"use client";

import { SelectField } from "./ui/select-field";

import { Activity, ClipboardCheck, Layers3, Radio, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { ActivityItem, WorkOrder, WorkOrderDetail } from "@/lib/contracts";
import { useTwin, streamTwin } from "@/lib/twin-store";
import { floorLabels, statusLabels, zoneSeeds } from "@/lib/zones";
import { CustomPlan, FloorPlan, FloorSummary } from "./floor-plan";
import { Sheet } from "./ui/sheet";
import { type DetailTab, OrderDetail, RepairVerification, readable } from "./orders";

const connectionLabels = {
  connecting: "Connecting", live: "Live feed", reconnecting: "Reconnecting", unavailable: "Feed unavailable",
};
const floorFilters = [
  {label: "All Floors", codes: undefined},
  {label: "Ground & Service", codes: ["B", "G"]},
  {label: "Levels 1–3", codes: ["1", "2", "3"]},
  {label: "Terrace", codes: ["T"]},
];

export function activityTime(timestamp: string, today = new Date()) {
  const event = new Date(timestamp);
  const time = event.toLocaleTimeString("en-US", {hour: "2-digit", minute: "2-digit"});
  if (event.toDateString() === today.toDateString()) return time;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const date = event.toDateString() === yesterday.toDateString() ? "Yesterday"
    : event.toLocaleDateString("en-US", {month: "short", day: "numeric",
      year: event.getFullYear() === today.getFullYear() ? undefined : "numeric"});
  return date + " · " + time;
}

export function Twin({facilityName = "Demo Building", demo = true, onSetup, target, openLatestTrace = false}: {
  facilityName?: string; demo?: boolean; onSetup?:()=>void; target?:{incident:string;zone:string}|null; openLatestTrace?: boolean;
}) {
  const {zones, orders, selectedZone, selectZone, clockOffset, connection} = useTwin();
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [activityError, setActivityError] = useState(false);
  const [initialTab, setInitialTab] = useState<DetailTab>("operations");
  const [orderId, setOrderId] = useState<string | null>(target?.incident ?? null);
  const [floorFilter, setFloorFilter] = useState(0);
  const [archivedOrder, setArchivedOrder] = useState<WorkOrderDetail | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [orderAttempt, setOrderAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    useTwin.getState().reset();
    if(target) useTwin.getState().selectZone(target.zone);
    void streamTwin(controller.signal);
    return () => controller.abort();
  }, [target]);

  useEffect(() => {
    if (!demo || !openLatestTrace) return;
    const abort = new AbortController();
    // The manager list is newest first and includes incidents already off the live map.
    api<WorkOrder[]>("work-orders?limit=1&offset=0", {signal: abort.signal})
      .then(([latest]) => {
        if (abort.signal.aborted || !latest || useTwin.getState().selectedZone) return;
        setInitialTab("trace");
        setOrderId(latest.id);
        selectZone(latest.zone_id);
      })
      .catch(() => { /* The live twin remains usable if the lookup fails. */ });
    return () => abort.abort();
  }, [demo, openLatestTrace, selectZone]);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const feed = await api<{items: ActivityItem[]}>("twin/activity", {signal: abort.signal});
        if (!abort.signal.aborted && Array.isArray(feed?.items)) { setActivity(feed.items.slice(0, 12)); setActivityError(false); }
      } catch {
        if (!abort.signal.aborted) setActivityError(true);
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(refresh, 4000);
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, []);

  const zone = zones.find((row) => row.id === selectedZone) ?? (demo ? zoneSeeds.find((row) => row.id === selectedZone) : undefined);
  const zoneOrders = orders.filter((order) => order.zone_id === zone?.id);
  const liveOrder = zoneOrders.find((row) => row.id === orderId);
  const archived = archivedOrder?.id === orderId ? archivedOrder : null;
  const selectedOrder = liveOrder ?? (orderId ? archived : zoneOrders[0]);
  const drawerOrders = archived && !liveOrder ? [...zoneOrders, archived] : zoneOrders;
  useEffect(() => {
    if (!selectedZone || !orderId || liveOrder) return;
    const abort = new AbortController();
    api<WorkOrderDetail>("work-orders/" + orderId + "/detail", {signal: abort.signal})
      .then(detail => { if (!abort.signal.aborted) setArchivedOrder(detail); })
      .catch(() => { if (!abort.signal.aborted) setOrderError(orderId); });
    return () => abort.abort();
  }, [liveOrder, orderId, selectedZone, orderAttempt]);
  const waiting = orders.filter((order) => ["reported", "needs_review", "needs_retake"].includes(order.status)
    || (order.status === "open" && !order.technician_id) || order.repair_completed_at);
  const live = zones.length > 0 || connection === "live";
  const counts = [
    {label: "Monitored zones", value: live ? zones.length : "—", Icon: Layers3},
    {label: "Active work orders", value: live ? orders.filter((row) => row.issued_at).length : "—", Icon: ClipboardCheck},
    {label: "Awaiting review", value: live ? waiting.length : "—", Icon: Activity},
    {label: "Critical zones", value: live ? zones.filter((row) => ["critical", "escalated"].includes(row.view_state)).length : "—", Icon: ShieldAlert},
  ];

  function visit(zoneId: string, incidentId?: string, tab: DetailTab = "operations") {
    setInitialTab(tab);
    setOrderError(null);
    if (orderId !== incidentId) setArchivedOrder(null);
    if (orderError === incidentId) setOrderAttempt(attempt => attempt + 1);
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
        {activityError && <p className="muted" role="status">Could not refresh activity. Retrying shortly.</p>}
        {activity.length ? <ul>{activity.map(item => <li key={item.id}>
          <button className="activity-item" type="button" onClick={() => visit(item.zone_id, item.order_id,
            item.message.startsWith("Triage result") || item.message.endsWith("via MCP") ? "trace" : "operations")}>
            <span><strong>{item.message}</strong><small>{zones.find(entry => entry.id === item.zone_id)?.label ?? "Incident"} · WO-{item.order_id.slice(0, 8).toUpperCase()}</small></span>
            <time dateTime={item.created_at} title={new Date(item.created_at).toLocaleString()}>{activityTime(item.created_at)}</time>
          </button>
        </li>)}</ul>
          : !activityError && <p className="muted">{connection==="live"?"Live standby · Waiting for the first event.":connectionLabels[connection]}</p>}
      </section></aside>
    </div>
    {zone && <Sheet title={zone.label} description={demo ? (floorLabels[zone.floor_code] ?? zone.floor_code) + " · " + facilityName : zone.building_code + " / " + zone.floor_code + " · " + facilityName} onClose={() => selectZone(null)}>
      {!selectedOrder && <p className="muted" role="status">{orderId ? (orderError === orderId ? "Could not open this incident." : "Loading incident…") : "No active work orders or reports in this zone."}</p>}
      {drawerOrders.length > 1 && <label>Incident<SelectField label="Incident" value={selectedOrder?.id ?? ""} onValueChange={setOrderId}>
        {drawerOrders.map((entry) => <option key={entry.id} value={entry.id}>{entry.priority ?? "Draft"} · {readable(entry.status)} · {entry.display_code}</option>)}
      </SelectField></label>}
      {selectedOrder && <OrderDetail key={selectedOrder.id + initialTab} initialTab={initialTab} order={selectedOrder} role="manager" tag={zone} offset={clockOffset}/>}
    </Sheet>}
  </>;
}
