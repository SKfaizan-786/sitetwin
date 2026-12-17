"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Activity, Camera, CheckCircle2, Clock3, MessageCircle, RefreshCw, ShieldCheck, Timer, Wrench } from "lucide-react";
import type { AcousticProfile, Incident, Priority, Role, WorkOrder, WorkOrderDetail, ZoneTag } from "@/lib/contracts";
import { acknowledge, api, assignTechnician, completeWork, confirmZone, reviewIncident, simulateSlaBreach } from "@/lib/api";
import { acousticPatternLabels } from "@/lib/audio";
import { floorLabels, zoneSeeds } from "@/lib/zones";
import { AgentTrace } from "./agent-trace";
import { Button } from "./ui/button";
import { SelectField } from "./ui/select-field";

const active = new Set(["open", "assigned", "acknowledged"]);
export const readable = (value: string) => value.replace(/[_.]/g, " ").replace(/^./, (first) => first.toUpperCase());
const priorityLabels: Record<Priority, string> = {P1: "P1 Critical", P2: "P2 Urgent", P3: "P3 Routine"};
const trades: Record<string, string> = {electrical_motor: "Electrical", plumbing: "Plumbing", hvac_ac: "HVAC", civil_safety: "Civil safety"};
type TechnicianOption = {id: string; display_name: string; trade: string; on_duty: boolean};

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
  const [roster, setRoster] = useState<TechnicianOption[] | null>(null);
  const [rosterFailed, setRosterFailed] = useState(false);
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const [technicianId, setTechnicianId] = useState("");
  const [safetyCleared, setSafetyCleared] = useState(false);
  const pending = useRef(false);
  const reviewIds = useRef<Partial<Record<"rerun" | "dismiss" | "resolve", string>>>({});
  const [confirming, setConfirming] = useState<"dismiss" | "resolve" | null>(null);
  const resolutionBox=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(confirming){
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
    (heldP1 || (review && order.assessment?.reason === "zone_confirmation_required"));
  const canRerun = isManager && (review || (heldP1 && !zoneHoldOnly));
  const canAck = issued && !order.acknowledged_at && (isManager || role === "technician");
  const canComplete = role === "technician" && order.status === "acknowledged" && !order.repair_completed_at;
  const canSimulate = isManager && simulationEnabled && canAck && order.priority === "P1" && !order.escalated_at;
  const needsAssignment = isManager && issued && !order.technician_id &&
    (order.status === "open" || order.status === "acknowledged");
  const canAssign = needsAssignment && !order.zone_confirmation_required;
  const chosen = roster?.some(tech => tech.id === technicianId) ? technicianId : "";
  useEffect(() => {
    if (!canAssign) return;
    const abort = new AbortController();
    api<TechnicianOption[]>("work-orders/" + order.id + "/assignment-options", {signal: abort.signal})
      .then(rows => {
        if (abort.signal.aborted) return;
        if (Array.isArray(rows)) setRoster(rows);
        else setRosterFailed(true);
      })
      .catch(() => { if (!abort.signal.aborted) setRosterFailed(true); });
    return () => abort.abort();
  }, [canAssign, order.id, order.domain, rosterAttempt]);

  async function run(action: "assign" | "confirm" | "rerun" | "dismiss" | "resolve" | "acknowledge" | "complete" | "simulate") {
    if (pending.current) return;
    pending.current = true;
    setBusy(action); setFeedback("");
    try {
      if (action === "assign") {
        const updated = await assignTechnician(order.id, chosen, heldP1 && safetyCleared);
        onChanged?.(updated);
        setFeedback("Technician assigned.");
      } else if (action === "acknowledge") {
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
    {needsAssignment && <div className="manual-assignment">
      {order.zone_confirmation_required ? <p className="muted">Confirm the incident location before assigning a technician.</p>
        : rosterFailed ? <p className="error" role="alert">Could not load the technician roster. <button type="button" className="inline-action" onClick={() => {
          setRosterFailed(false); setRosterAttempt(attempt => attempt + 1);
        }}>Retry</button></p>
        : !roster ? <p role="status" className="muted">Loading technicians…</p>
        : roster.length === 0 ? <p className="muted">No eligible active technicians for this work order.</p>
        : <>
          <label>Technician<SelectField label="Technician" required value={chosen} disabled={!!busy} onValueChange={setTechnicianId}>
            <option value="">Select a technician</option>
            {roster.map(tech => <option key={tech.id} value={tech.id}>{tech.display_name} · {trades[tech.trade] ?? readable(tech.trade)}{tech.on_duty ? "" : " · Off duty"}</option>)}
          </SelectField></label>
          {heldP1 && <label className="safety-clearance"><input type="checkbox" checked={safetyCleared} disabled={!!busy}
            onChange={event => setSafetyCleared(event.target.checked)}/> I confirm safety clearance for technician entry.</label>}
          <Button disabled={!!busy || !chosen || (heldP1 && !safetyCleared)} onClick={() => void run("assign")}>Assign Technician</Button>
        </>}
    </div>}
    {!confirming && <div className="button-row">
      {canConfirm && <Button disabled={!!busy} onClick={() => run("confirm")}>Confirm Zone</Button>}
      {canRerun && <Button variant="outline" disabled={!!busy} onClick={() => run("rerun")}><RefreshCw size={15}/>Rerun Review</Button>}
      {isManager && review && <Button variant="outline" disabled={!!busy} onClick={() => {setFeedback(""); setConfirming("dismiss");}}>Dismiss Review</Button>}
      {canAck && <Button disabled={!!busy} onClick={() => run("acknowledge")}><CheckCircle2 size={16}/>Acknowledge</Button>}
      {isManager && issued && <Button variant="outline" disabled={!!busy} onClick={() => {setFeedback(""); setConfirming("resolve");}}>Resolve</Button>}
      {canSimulate && <Button variant="ghost" disabled={!!busy} onClick={() => run("simulate")}><Timer size={15}/>Simulate SLA Breach</Button>}
    </div>}
    {canComplete && <form className="repair-form" onSubmit={(event) => {event.preventDefault(); void run("complete");}}>
      <label>Repair note (optional)
        <input type="text" placeholder="What did you fix?" value={repairNote} maxLength={240} disabled={!!busy} onChange={(event) => setRepairNote(event.target.value)}/>
      </label>
      <Button type="submit" disabled={!!busy}><CheckCircle2 size={16}/>Mark Repair Complete</Button>
    </form>}
    {confirming && <div ref={resolutionBox} tabIndex={-1} role="group" aria-label="Confirm incident action" className={"confirm-box "+(confirming==="resolve"?"resolution-box":"")}>
      <p>{confirming === "resolve" ? "Resolve Work Order & Clear Zone Alert?" : "Dismiss this report?"}</p>
      <div className="button-row">
        <Button variant={confirming==="resolve"?"default":"danger"} disabled={!!busy} aria-busy={!!busy} onClick={() => run(confirming)}>
          {busy ? <span role="status">{confirming === "resolve" ? "Resolving work order…" : "Dismissing report…"}</span>
            : confirming === "resolve" ? "Confirm Resolution" : "Confirm dismissal"}
        </Button>
        <Button variant="ghost" disabled={!!busy} onClick={() => setConfirming(null)}>Cancel</Button>
      </div>
    </div>}
    {(feedback || (busy && !confirming)) && <small role="status">{busy ? "Updating incident…" : feedback}</small>}
  </div>;
}

function PhotoThumbnail({id}: {id: string}) {
  const [failed, setFailed] = useState(false);
  if (failed) return <small className="photo-note muted"><ShieldCheck size={14}/>Photo no longer available.</small>;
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

export type DetailTab = "operations" | "trace";

function suggestedSpares(sopLines: string[], proposed: WorkOrder["parts"]) {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const bullets = new Map<string, {text: string; numbers: Map<string, string>}>();
  for (const text of sopLines) {
    const key = normalize(text);
    if (key && !bullets.has(key)) bullets.set(key, {text, numbers: new Map()});
  }
  const groundedLines = [...bullets.keys()];
  for (const {name, part_number: number} of proposed) {
    const nameKey = normalize(name);
    const key = groundedLines.find(line => line.includes(nameKey)) ?? nameKey;
    if (!key) continue;
    const bullet = bullets.get(key) ?? {text: name, numbers: new Map()};
    if (number && !key.includes(normalize(number))) bullet.numbers.set(normalize(number), number);
    bullets.set(key, bullet);
  }
  return [...bullets.values()];
}

export function OrderDetail({order, role, tag, offset, onChanged, initialTab = "operations"}: {
  order: WorkOrder; role: Role; initialTab?: DetailTab; tag?: ZoneTag; offset?: number; onChanged?: (order?: WorkOrder) => void;
}) {
  const [detail, setDetail] = useState<WorkOrderDetail | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [actionOrder, setActionOrder] = useState<WorkOrder>();
  const [tab, setTab] = useState<DetailTab>(initialTab);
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
  const live = [order, detail, actionOrder].reduce<WorkOrder>((latest, candidate) =>
    candidate && Date.parse(candidate.updated_at) >= Date.parse(latest.updated_at) ? candidate : latest, order);
  const sops = detail?.grounded_sops ?? [];
  const spares = suggestedSpares(sops.flatMap(sop => sop.common_spares), live.parts);
  const location = detail?.location;
  const demoLocation = location?.building_code === "demo" && zoneSeeds.some(zone => zone.id === live.zone_id);
  const observations = live.assessment?.observations ?? [];
  const title = observations.length ? observations.map(readable).join(" · ") : live.immediate_danger
    ? readable(live.immediate_danger) : live.assessment ? readable(live.assessment.reason) : "Awaiting triage";
  return <div className="order-detail">
    <div className="row incident-summary"><div className="button-row">
      <strong className="code-badge">{live.display_code}</strong>
      {live.priority && <strong className={"priority priority-" + live.priority}>{priorityLabels[live.priority]}</strong>}
      {live.status !== "resolved" && <span className={role === "technician" ? "code-badge" : "muted"}>{readable(live.status)}</span>}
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
      <div className="operation-body">
      <RepairVerification order={live}/>
      <section className="incident-card">
        <h3><Camera size={17}/> Visual Evidence</h3>
        <div className="incident-evidence">
          {detail?.has_photo_thumbnail ? <PhotoThumbnail key={live.updated_at} id={live.id}/>
            : <small className="photo-note muted"><ShieldCheck size={14} aria-hidden="true"/>{detail ? "Photo auto-purged after 24h (privacy policy)" : "Loading evidence…"}</small>}
          <AcousticSignature profile={detail?.acoustic_profile}/>
          {role !== "technician" && detail?.reporter_note && <div className="reporter-note"><h4>Field note</h4><p>{detail.reporter_note}</p></div>}
        </div>
      </section>
      <section className="incident-card diagnosis">
        <h3><Wrench size={17}/> {role === "technician" ? "Field Repair Brief" : "AI Diagnosis & Action Plan"}</h3>
        {role === "technician" && <div className="field-brief">
          <div><h4>Location</h4><p>{location ? [
            demoLocation ? "Demo Building" : location.building_code,
            demoLocation ? floorLabels[location.floor_code] ?? location.floor_code : location.floor_code,
            location.label,
          ].join(" · ") : detail ? "Location unavailable" : "Loading location…"}</p></div>
          {detail?.reporter_note && <div><h4>Reporter Field Note</h4><p>{detail.reporter_note}</p></div>}
        </div>}
        <div className="diagnosis-grid">
          <div><h4>Suspected Root Cause</h4><p>{title}</p>
            {observations.length > 0 && live.assessment && <small className="muted">{readable(live.assessment.reason)}
              {live.assessment.confidence != null && " · " + Math.round(live.assessment.confidence * 100) + "% confidence"}</small>}
          </div>
          {role !== "technician" && <div><h4>Assigned Technician</h4><p>{detail?.technician ? detail.technician.name + " · " + (trades[detail.technician.trade] ?? readable(detail.technician.trade))
            : live.technician_id ? "Updating assignment details…" : "Unassigned"}</p></div>}
        </div>
        {live.priority === "P1" && !live.dispatch_ready && active.has(live.status) &&
          <p className="priority priority-P1">Dispatch held — P1 safety clearance required before technician entry.</p>}
        <div><h4>SOP Safety Checklist</h4>
          {sops.some((sop) => sop.safety.length) ? <ul className="safety-checklist">{sops.flatMap((sop) => sop.safety.map((item, index) =>
            <li key={sop.chunk_id + index}><CheckCircle2 size={15}/><span>{item}</span></li>,
          ))}</ul> : <p className="muted">No grounded safety checklist.</p>}
        </div>
        <div><h4>Suggested Spares to Carry</h4>
          {spares.length > 0 && <ul>{spares.map(({text, numbers}) =>
            <li key={text}>{text}{numbers.size > 0 && " · " + [...numbers.values()].join(", ")}</li>,
          )}</ul>}
          {live.part_disposition === "verify_on_site" && !spares.some(({text}) => /verify (suitability|compatibility) on site/i.test(text)) ? <p className="muted">Verify compatibility on site.</p>
            : !spares.length && <p className="muted">No spares recommended.</p>}
        </div>
      </section>
      </div>
      <div className={role === "manager" ? "job-action-bar manager-actions" : "job-action-bar"}>
      <OrderActions order={live} tag={tag} role={role} simulationEnabled={detail?.can_simulate_sla_breach} onChanged={(next) => {
        if (next) setActionOrder(next);
        setRefresh((n) => n + 1);
        onChanged?.(next);
      }}/>
      {detail && (tag || role==="technician") && live.issued_at && <a className="button button-outline share-action" target="_blank" rel="noopener noreferrer"
        href={whatsAppLink(live, detail.location ?? tag ?? zoneSeeds.find(z=>z.id===live.zone_id), title, sops.map(sop=>sop.citation_id), window.location.origin)}>
        <MessageCircle size={16} aria-hidden="true"/>Share via WhatsApp
      </a>}
      </div>
    </div> : <div role="tabpanel" id={tabId + "panel-trace"} aria-labelledby={tabId + "trace"}>
      <AgentTrace key={live.id} id={live.id} model={detail?.model_name} sops={sops}/>
    </div>}
  </div>;
}

export function TechnicianOrders({specialty}:{specialty?:string} = {}) {
  const panel = useRef<HTMLElement>(null);
  function selectJob(id: string, button: HTMLButtonElement) {
    select(id);
    const queue = button.parentElement;
    if (queue) queue.scrollTop += button.getBoundingClientRect().top - queue.getBoundingClientRect().top;
    if (window.matchMedia?.("(width < 1024px)").matches) {
      requestAnimationFrame(() => {
        panel.current?.focus({preventScroll: true});
        panel.current?.scrollIntoView?.({block: "start"});
      });
    }
  }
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
    <aside className="technician-rail"><section className="panel job-list"><h2>Job queue</h2>
      {loading && <p role="status">Loading your assignments…</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="floor-filters" role="group" aria-label="Job status">
        <button aria-pressed={!completed} onClick={()=>setCompleted(false)}>Active ({activeJobs.length})</button>
        <button aria-pressed={completed} onClick={()=>setCompleted(true)}>Completed ({completedJobs.length})</button>
      </div>
      {!loading && !error && !jobs.length && <p className="muted">{completed?"No completed jobs.":"No active jobs assigned."}</p>}
      {jobs.length > 0 && <div className="job-queue-scroll" key={completed ? "completed" : "active"}
        role="region" aria-label="Jobs in queue" tabIndex={0}>
      {jobs.map((job) => <button type="button" className="queue-item" key={job.id}
        aria-pressed={job.id === selected.id} onClick={event => selectJob(job.id, event.currentTarget)}>
        <span className={"priority priority-" + job.priority}>{job.priority}</span>
        <span><strong>{zoneSeeds.find(({id}) => id === job.zone_id)?.label ?? "Assigned zone"}</strong>
          <small>{job.display_code} · {readable(job.status)}</small>
          <time className="job-time" dateTime={job.reported_at} title="Reported">
            {new Date(job.reported_at).toLocaleDateString("en-US",{month:"short",day:"numeric"})} · {new Date(job.reported_at).toLocaleTimeString("en-US",{hour:"2-digit",minute:"2-digit"})}
          </time></span>
      </button>)}</div>}</section>
      <section className="panel shift-summary"><h2>My Shift Summary</h2><dl>
        <div><dt>Active Jobs</dt><dd>{activeJobs.length}</dd></div>
        <div><dt>Acknowledged / Completed</dt><dd>{activeJobs.filter(job=>job.acknowledged_at).length} / {completedJobs.length}</dd></div>
        {specialty && <div><dt>Specialty Domain</dt><dd>{trades[specialty] ?? (specialty==="Civil"?"Civil safety":specialty)}</dd></div>}
      </dl></section></aside>
      {!loading && !error && !jobs.length && <article className="panel technician-empty">
        {completed ? <Clock3 size={24}/> : <CheckCircle2 size={24}/>}
        {completed ? <p>Resolved jobs will appear here with their repair details.</p>
          : <p>{completedJobs.length > 0 ? "All caught up" : "Standing by"} — new jobs for your trade will appear here automatically.</p>}
      </article>}
      {selected && <article className="panel job-detail" ref={panel} tabIndex={-1} aria-label="Selected job">
      <h2>{zoneSeeds.find(({id}) => id === selected.zone_id)?.label ?? "Assigned zone"}</h2>
      <OrderDetail tag={zoneSeeds.find(z=>z.id===selected.zone_id)} key={selected.id} order={selected} role="technician" onChanged={(next) => {
        if (next) setOrders((current) => current.map((row) => row.id === next.id ? next : row));
      }}/>
      </article>}
  </section>;
}
