"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Activity, Camera, CheckCircle2, Clock3, RefreshCw, Timer, Wrench } from "lucide-react";
import type { AcousticProfile, Incident, Priority, Role, WorkOrder, WorkOrderDetail, ZoneTag } from "@/lib/contracts";
import { acknowledge, api, completeWork, confirmZone, reviewIncident, simulateSlaBreach } from "@/lib/api";
import { acousticPatternLabels } from "@/lib/audio";
import { floorLabels, zoneSeeds } from "@/lib/zones";
import { AgentTrace } from "./agent-trace";
import { Button } from "./ui/button";

const active = new Set(["open", "assigned", "acknowledged"]);
export const readable = (value: string) => value.replace(/[_.]/g, " ").replace(/^./, (first) => first.toUpperCase());
const priorityLabels: Record<Priority, string> = {P1: "P1 Critical", P2: "P2 Urgent", P3: "P3 Routine"};
const trades: Record<string, string> = {electrical_motor: "Electrical", plumbing: "Plumbing", hvac_ac: "HVAC", civil_safety: "Civil safety"};

export function countdown(order: Pick<Incident, "ack_due_at" | "sla_state">, now: number, compact = false) {
  if (order.sla_state === "acknowledged") return "Acknowledged";
  if (order.sla_state === "escalated") return "Escalated";
  if (order.sla_state === "inactive" || !order.ack_due_at) return "No active SLA";
  const difference = Date.parse(order.ack_due_at) - now;
  if (difference <= 0) {
    const minutes = Math.floor(-difference / 60000);
    return compact ? "Overdue" : "Overdue by " + (minutes ? minutes + "m" : "<1m");
  }
  const minutes = Math.ceil(difference / 60000);
  const duration = minutes >= 60
    ? String(Math.floor(minutes / 60)).padStart(2, "0") + "h " + String(minutes % 60).padStart(2, "0") + "m"
    : difference < 60000 ? Math.ceil(difference / 1000) + "s" : minutes + "m";
  return compact ? duration : duration + " remaining";
}

export function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Countdown({order, offset = 0}: {order: WorkOrder; offset?: number}) {
  const text = countdown(order, useClock() + offset);
  if (order.status === "resolved") return <span className="resolved-pill"><CheckCircle2 size={14}/>Resolved</span>;
  const late = text.startsWith("Overdue") || order.sla_state === "escalated";
  return <span className={"sla" + (late ? " sla-late" : "")}><Clock3 size={15}/>{text}</span>;
}

export function RepairVerification({order}: {order: WorkOrder}) {
  if (!order.repair_completed_at) return null;
  return <span className="repair-verification">
    {order.status === "acknowledged" && <span className="verification-pill"><CheckCircle2 size={14} aria-hidden="true"/>Ready for verification</span>}
    {order.repair_note && <span className="repair-note">{order.repair_note}</span>}
  </span>;
}

export function OrderActions({order, tag, role, simulationEnabled, onChanged}: {
  order: WorkOrder; tag?: ZoneTag; role: Role; simulationEnabled?: boolean; onChanged?: (order?: WorkOrder) => void;
}) {
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  const [repairNote, setRepairNote] = useState("");
  const pending = useRef(false);
  const reviewIds = useRef<Partial<Record<"rerun" | "dismiss" | "resolve", string>>>({});
  const [confirming, setConfirming] = useState<"dismiss" | "resolve" | null>(null);
  const resolutionBox=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(confirming==="resolve"){
      resolutionBox.current?.focus({preventScroll:true});
      resolutionBox.current?.scrollIntoView?.({block:"center",behavior:window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
    }
  },[confirming]);
  const isManager = role === "manager";
  const review = order.status === "needs_review";
  const issued = Boolean(order.issued_at) && active.has(order.status);
  const heldP1 = issued && order.priority === "P1" && !order.dispatch_ready &&
    (order.status === "open" || order.status === "acknowledged");
  const zoneHoldOnly = order.zone_confirmation_required && !!order.domain &&
    !!order.assessment?.citations.length && order.assessment.photo_assessment === "usable";
  const canConfirm = isManager && tag && order.zone_confirmation_required &&
    order.assessment?.reason === "zone_confirmation_required" &&
    (review || heldP1);
  const canRerun = isManager && (review || (heldP1 && !zoneHoldOnly));
  const canAck = issued && !order.acknowledged_at && (isManager || role === "technician");
  const canComplete = role === "technician" && order.status === "acknowledged" && !order.repair_completed_at;
  const canSimulate = isManager && simulationEnabled && canAck && order.priority === "P1" && !order.escalated_at;

  async function run(action: "confirm" | "rerun" | "dismiss" | "resolve" | "acknowledge" | "complete" | "simulate") {
    if (pending.current) return;
    pending.current = true;
    setBusy(action); setFeedback("");
    try {
      if (action === "acknowledge") {
        const updated = await acknowledge(order.id);
        onChanged?.(updated);
        setFeedback("Acknowledgment recorded.");
      } else if (action === "complete") {
        const updated = await completeWork(order.id, repairNote);
        onChanged?.(updated);
        setRepairNote("");
        setFeedback("Repair submitted for manager verification.");
      } else if (action === "simulate") {
        const result = await simulateSlaBreach(order.id);
        onChanged?.();
        setFeedback(result.escalated ? "SLA breach recorded and escalated." : "Work order updated. Check its current SLA status.");
      } else if (action === "confirm" && tag) {
        await confirmZone(order.id, tag);
        onChanged?.();
        setFeedback("Zone confirmation recorded.");
      } else if (action !== "confirm") {
        const requestId = reviewIds.current[action] ??= crypto.randomUUID();
        await reviewIncident(order.id, action, requestId);
        delete reviewIds.current[action];
        onChanged?.();
        setFeedback(action === "rerun" ? "Triage rerun accepted." : "Incident closed.");
      }
      setConfirming(null);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Could not update the incident.");
    } finally { setBusy(""); pending.current = false; }
  }

  return <div className="order-actions">
    <div className="button-row">
      {canConfirm && <Button disabled={!!busy} onClick={() => run("confirm")}>Confirm Zone</Button>}
      {canRerun && <Button variant="outline" disabled={!!busy} onClick={() => run("rerun")}><RefreshCw size={15}/>Rerun Review</Button>}
      {isManager && review && <Button variant="outline" disabled={!!busy} onClick={() => setConfirming("dismiss")}>Dismiss Review</Button>}
      {canAck && <Button disabled={!!busy} onClick={() => run("acknowledge")}><CheckCircle2 size={16}/>Acknowledge</Button>}
      {isManager && issued && <Button variant="outline" disabled={!!busy} onClick={() => setConfirming("resolve")}>Resolve</Button>}
      {canSimulate && <Button variant="ghost" disabled={!!busy} onClick={() => run("simulate")}><Timer size={15}/>Simulate SLA Breach</Button>}
    </div>
    {canComplete && <form className="repair-form" onSubmit={(event) => {event.preventDefault(); void run("complete");}}>
      <label>Repair note (optional)
        <input type="text" value={repairNote} maxLength={240} disabled={!!busy} onChange={(event) => setRepairNote(event.target.value)}/>
      </label>
      <Button type="submit" disabled={!!busy}><CheckCircle2 size={16}/>Mark Repair Complete</Button>
    </form>}
    {confirming && <div ref={resolutionBox} tabIndex={-1} role="group" aria-label="Confirm incident action" className={"confirm-box "+(confirming==="resolve"?"resolution-box":"")}>
      <p>{confirming === "resolve" ? "Resolve Work Order & Clear Zone Alert?" : "Dismiss this report?"}</p>
      <div className="button-row">
        <Button variant={confirming==="resolve"?"default":"danger"} disabled={!!busy} onClick={() => run(confirming)}>{confirming === "resolve" ? "Confirm Resolution" : "Confirm dismissal"}</Button>
        <Button variant="ghost" disabled={!!busy} onClick={() => setConfirming(null)}>Cancel</Button>
      </div>
    </div>}
    {(feedback || busy) && <small role="status">{busy ? "Updating incident…" : feedback}</small>}
  </div>;
}

function PhotoThumbnail({id}: {id: string}) {
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="muted">Photo no longer available.</p>;
  // eslint-disable-next-line @next/next/no-img-element -- The same-origin thumbnail requires the signed browser session.
  return <img className="incident-photo" src={"/api/backend/work-orders/" + id + "/thumbnail"} alt="Reported facility fault" onError={() => setFailed(true)}/>;
}

export function AcousticSignature({profile}: {profile: AcousticProfile | null | undefined}) {
  return <div className="acoustic-signature">
    <h4><Activity size={16}/> Acoustic Signature</h4>
    {profile ? <>
      <dl className="acoustic-metrics">
        <div><dt>Peak</dt><dd>{profile.peak_dbfs == null ? "—" : profile.peak_dbfs.toFixed(1) + " dBFS"}</dd></div>
        <div><dt>RMS</dt><dd>{profile.rms_dbfs.toFixed(1)} dBFS</dd></div>
      </dl>
      {profile.band_energy && <div className="acoustic-bands" aria-label="Frequency band energy">
        {profile.band_energy.map((energy, index) => <label key={index}>
          <span>{["Low", "Mid", "High"][index]}</span>
          <meter min={0} max={1} value={energy}/><small>{Math.round(energy * 100)}%</small>
        </label>)}
      </div>}
      {profile.pattern && <span className="code-badge">{acousticPatternLabels[profile.pattern]}</span>}
    </> : <p className="muted">No acoustic capture.</p>}
  </div>;
}

export function whatsAppLink(order: Pick<WorkOrder, "id"|"display_code"|"priority">, zone: (ZoneTag & {label?:string}) | undefined, issue: string, sopIds: string[], origin: string) {
  const job = new URL("/jobs/"+encodeURIComponent(order.id), origin);
  const location = zone ? (zone.label || readable(zone.zone_code))+" ("+
    (floorLabels[zone.floor_code] ?? readable(zone.floor_code))+" · "+
    (zone.building_code==="demo" ? "Demo Building" : readable(zone.building_code))+")" : "Location unavailable";
  const priority = order.priority ? priorityLabels[order.priority].split(" ").slice(1).join(" ")+" ("+order.priority+")" : "Priority pending";
  const lines = ["SiteTwin Maintenance Alert ("+order.display_code+")", "Location: "+location,
    "Issue & Priority: "+issue+" · "+priority, ...(sopIds.length ? ["SOP Guide: "+sopIds.join(", ")] : []), "Open job: "+job.href];
  return "https://wa.me/?text="+encodeURIComponent(lines.join("\n"));
}

export function OrderDetail({order, role, tag, offset, onChanged}: {
  order: WorkOrder; role: Role; tag?: ZoneTag; offset?: number; onChanged?: (order?: WorkOrder) => void;
}) {
  const [detail, setDetail] = useState<WorkOrderDetail | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [tab, setTab] = useState<"operations" | "trace">("operations");
  const tabId = useId();
  useEffect(() => {
    const abort = new AbortController();
    api<WorkOrderDetail>("work-orders/" + order.id + "/detail", {signal: abort.signal}).then((next) => {
      if (!abort.signal.aborted) { setDetail(next); setError(""); }
    }).catch(() => {
      if (!abort.signal.aborted) setError("Incident details unavailable.");
    });
    return () => abort.abort();
  }, [order.id, order.updated_at, refresh]);
  const live = detail && Date.parse(detail.updated_at) >= Date.parse(order.updated_at) ? detail : order;
  const sops = detail?.grounded_sops ?? [];
  const observations = live.assessment?.observations ?? [];
  const title = observations.length ? observations.map(readable).join(" · ") : live.immediate_danger
    ? readable(live.immediate_danger) : live.assessment ? readable(live.assessment.reason) : "Awaiting triage";
  return <div className="order-detail">
    <div className="row incident-summary"><div className="button-row">
      <strong className="code-badge">{live.display_code}</strong>
      {live.priority && <strong className={"priority priority-" + live.priority}>{priorityLabels[live.priority]}</strong>}
      <span className="muted">{readable(live.status)}</span>
    </div><Countdown order={live} offset={offset}/></div>
    {role === "manager" && <div className="incident-tabs" role="tablist" aria-label="Incident detail">
      {(["operations", "trace"] as const).map((item) => <button key={item} type="button"
        role="tab" id={tabId + item} aria-selected={tab === item} aria-controls={tabId + "panel-" + item}
        tabIndex={tab === item ? 0 : -1} onClick={() => setTab(item)}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "operations" : event.key === "End" ? "trace" : item === "operations" ? "trace" : "operations";
          setTab(next);
          document.getElementById(tabId + next)?.focus();
        }}>{item === "operations" ? "Operations" : "Agent & MCP Trace"}</button>)}
    </div>}
    {error && <p role="status" className="muted">{error} <button className="inline-action" onClick={() => setRefresh((n) => n + 1)}>Retry</button></p>}
    {tab === "operations" ? <div className="operation-sections" role={role === "manager" ? "tabpanel" : undefined}
      id={tabId + "panel-operations"} aria-labelledby={role === "manager" ? tabId + "operations" : undefined}>
      <RepairVerification order={live}/>
      <section className="incident-card">
        <h3><Camera size={17}/> Visual Evidence</h3>
        <div className="incident-evidence">
          {detail?.has_photo_thumbnail ? <PhotoThumbnail key={live.updated_at} id={live.id}/>
            : <p className="muted">{detail ? "No retained photo." : "Loading evidence…"}</p>}
          <AcousticSignature profile={detail?.acoustic_profile}/>
          {detail?.reporter_note && <div className="reporter-note"><h4>Field note</h4><p>{detail.reporter_note}</p></div>}
        </div>
      </section>
      <section className="incident-card diagnosis">
        <h3><Wrench size={17}/> AI Diagnosis &amp; Action Plan</h3>
        <div className="diagnosis-grid">
          <div><h4>Suspected Root Cause</h4><p>{title}</p>
            {observations.length > 0 && live.assessment && <small className="muted">{readable(live.assessment.reason)}
              {live.assessment.confidence != null && " · " + Math.round(live.assessment.confidence * 100) + "% confidence"}</small>}
          </div>
          <div><h4>Assigned Technician</h4><p>{detail?.technician ? detail.technician.name + " · " + (trades[detail.technician.trade] ?? readable(detail.technician.trade))
            : live.technician_id ? "Assignment details unavailable" : "Unassigned"}</p></div>
        </div>
        {live.priority === "P1" && !live.dispatch_ready && active.has(live.status) &&
          <p className="priority priority-P1">Dispatch held for verification.</p>}
        <div><h4>SOP Safety Checklist</h4>
          {sops.some((sop) => sop.safety.length) ? <ul className="safety-checklist">{sops.flatMap((sop) => sop.safety.map((item, index) =>
            <li key={sop.chunk_id + index}><CheckCircle2 size={15}/><span>{item}</span></li>,
          ))}</ul> : <p className="muted">No grounded safety checklist.</p>}
        </div>
        <div><h4>Suggested Spares to Carry</h4>
          {sops.some((sop) => sop.common_spares.length) && <ul>{sops.flatMap((sop) => sop.common_spares.map((item, index) =>
            <li key={sop.chunk_id + index}>{item}</li>,
          ))}</ul>}
          {live.parts.length > 0 && <ul>{live.parts.map((part, index) => <li key={part.evidence_chunk_id + index}>
            {part.name}{part.part_number && " · " + part.part_number}
          </li>)}</ul>}
          {live.part_disposition === "verify_on_site" && !sops.some(sop=>sop.common_spares.some(line=>/verify (suitability|compatibility) on site/i.test(line))) ? <p className="muted">Verify compatibility on site.</p>
            : !sops.some((sop) => sop.common_spares.length) && !live.parts.length && <p className="muted">No spares recommended.</p>}
        </div>
      </section>
      <div className="job-action-bar">
      <OrderActions order={live} tag={tag} role={role} simulationEnabled={detail?.can_simulate_sla_breach} onChanged={(next) => {
        setRefresh((n) => n + 1);
        onChanged?.(next);
      }}/>
      {detail && (tag || role==="technician") && live.issued_at && <a className="button button-outline share-action" target="_blank" rel="noopener noreferrer"
        href={whatsAppLink(live, detail.location ?? tag ?? zoneSeeds.find(z=>z.id===live.zone_id), title, sops.map(sop=>sop.citation_id), window.location.origin)}>Share via WhatsApp ↗</a>}
      </div>{role==="technician" && <small className="muted">The facility manager verifies the completed work and closes the order.</small>}
    </div> : <div role="tabpanel" id={tabId + "panel-trace"} aria-labelledby={tabId + "trace"}>
      <AgentTrace key={live.id} id={live.id} model={detail?.model_name} sops={sops}/>
    </div>}
  </div>;
}

export function TechnicianOrders({specialty}:{specialty?:string} = {}) {
  const [completed,setCompleted]=useState(false);
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [selection, select] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const results: WorkOrder[] = [];
        while (!abort.signal.aborted) {
          const page = await api<WorkOrder[]>("work-orders?limit=200&offset=" + results.length, {signal: abort.signal});
          results.push(...page);
          if (page.length < 200) break;
        }
        if (!abort.signal.aborted) { setOrders(results); setError(""); }
      } catch (err) {
        if (!abort.signal.aborted) setError(err instanceof Error ? err.message : "Work orders unavailable.");
      } finally {
        if (!abort.signal.aborted) { setLoading(false); timer = setTimeout(refresh, 4000); }
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, []);
  const activeJobs=orders.filter(order=>active.has(order.status));
  const completedJobs=orders.filter(order=>order.status==="resolved");
  const jobs = (completed ? completedJobs : activeJobs).sort((a, b) =>
    Number(Boolean(b.escalated_at)) - Number(Boolean(a.escalated_at)) ||
    (a.priority ?? "P9").localeCompare(b.priority ?? "P9") ||
    (a.ack_due_at ?? "").localeCompare(b.ack_due_at ?? ""),
  );
  const selected = jobs.find((order) => order.id === selection) ?? jobs[0];
  return <section className="tech-orders" aria-label="Current technician assignments">
    {loading && <p role="status">Loading your assignments…</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <aside className="technician-rail"><section className="panel job-list"><h2>Job queue</h2>
      <div className="floor-filters" role="group" aria-label="Job status">
        <button aria-pressed={!completed} onClick={()=>setCompleted(false)}>Active ({activeJobs.length})</button>
        <button aria-pressed={completed} onClick={()=>setCompleted(true)}>Completed ({completedJobs.length})</button>
      </div>
      {!loading && !error && !jobs.length && <p className="muted">{completed?"No completed jobs.":"No active jobs assigned."}</p>}
      {jobs.map((job) => <button type="button" className="queue-item" key={job.id}
        aria-pressed={job.id === selected.id} onClick={() => select(job.id)}>
        <span className={"priority priority-" + job.priority}>{job.priority}</span>
        <span><strong>{zoneSeeds.find(({id}) => id === job.zone_id)?.label ?? "Assigned zone"}</strong>
          <small>{job.display_code} · {readable(job.status)}</small></span>
      </button>)}</section>
      <section className="panel shift-summary"><h2>My Shift Summary</h2><dl>
        <div><dt>Active Jobs</dt><dd>{activeJobs.length}</dd></div>
        <div><dt>Acknowledged / Completed</dt><dd>{activeJobs.filter(job=>job.acknowledged_at).length} / {completedJobs.length}</dd></div>
        {specialty && <div><dt>Specialty Domain</dt><dd>{trades[specialty] ?? (specialty==="Civil"?"Civil safety":specialty)}</dd></div>}
      </dl></section></aside>
      {!loading && !error && !completed && !activeJobs.length && <article className="panel technician-empty"><CheckCircle2 size={24}/><p>{completedJobs.length > 0 ? "All caught up" : "Standing by"} — new jobs for your trade will appear here automatically.</p></article>}
      {selected && <article className="panel">
      <h2>{zoneSeeds.find(({id}) => id === selected.zone_id)?.label ?? "Assigned zone"}</h2>
      <OrderDetail tag={zoneSeeds.find(z=>z.id===selected.zone_id)} key={selected.id} order={selected} role="technician" onChanged={(next) => {
        if (next) setOrders((current) => current.map((row) => row.id === next.id ? next : row));
      }}/>
      </article>}
  </section>;
}
