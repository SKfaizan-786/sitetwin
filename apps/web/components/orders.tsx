"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock3, FileText, RefreshCw } from "lucide-react";
import type { Role, Trace, WorkOrder, ZoneTag } from "@/lib/contracts";
import { acknowledge, api, confirmZone, reviewIncident } from "@/lib/api";
import { sopSource, zoneSeeds } from "@/lib/zones";
import { Button } from "./ui/button";

const active = new Set(["open", "assigned", "acknowledged"]);
export const readable = (value: string) => value.replace(/[_.]/g, " ").replace(/^./, (first) => first.toUpperCase());

export function countdown(order: Pick<WorkOrder, "ack_due_at" | "sla_state">, now: number) {
  if (order.sla_state === "acknowledged") return "Acknowledged";
  if (order.sla_state === "escalated") return "Escalated";
  if (order.sla_state === "inactive" || !order.ack_due_at) return "No active SLA";
  const seconds = Math.ceil((Date.parse(order.ack_due_at) - now) / 1000);
  if (seconds <= 0) return "Overdue";
  return [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
}

export function Countdown({order, offset = 0}: {order: WorkOrder; offset?: number}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="sla"><Clock3 size={15}/>{countdown(order, now + offset)}</span>;
}

export function OrderActions({order, tag, role, onChanged}: {
  order: WorkOrder; tag?: ZoneTag; role: Role; onChanged?: (order?: WorkOrder) => void;
}) {
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  const pending = useRef(false);
  const reviewIds = useRef<Partial<Record<"rerun" | "dismiss" | "resolve", string>>>({});
  const [confirming, setConfirming] = useState<"dismiss" | "resolve" | null>(null);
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

  async function run(action: "confirm" | "rerun" | "dismiss" | "resolve" | "acknowledge") {
    if (pending.current) return;
    pending.current = true;
    setBusy(action); setFeedback("");
    try {
      if (action === "acknowledge") {
        const updated = await acknowledge(order.id);
        onChanged?.(updated);
        setFeedback("Acknowledgment recorded.");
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
    </div>
    {confirming && <div className="confirm-box">
      <p>{confirming === "resolve" ? "Mark this work order resolved?" : "Dismiss this report?"}</p>
      <div className="button-row">
        <Button variant="danger" disabled={!!busy} onClick={() => run(confirming)}>{confirming === "resolve" ? "Confirm resolution" : "Confirm dismissal"}</Button>
        <Button variant="ghost" disabled={!!busy} onClick={() => setConfirming(null)}>Cancel</Button>
      </div>
    </div>}
    {(feedback || busy) && <small role="status">{busy ? "Updating incident…" : feedback}</small>}
  </div>;
}

function TraceTimeline({id}: {id: string}) {
  const [traces, setTraces] = useState<Trace[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const rows = await api<Trace[]>("incidents/" + id + "/traces", {signal: abort.signal});
        if (!abort.signal.aborted) { setTraces(rows); setError(""); }
      } catch {
        if (!abort.signal.aborted) setError("Agent traces unavailable. Retrying…");
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(refresh, 2000);
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [id]);
  return <section className="trace-section">
    <h3><FileText size={17}/> Agent traces</h3>
    {error && <p role="status" className="muted">{error}</p>}
    {!error && traces.length === 0 && <p className="muted">Waiting for agent steps…</p>}
    <ol className="trace-list">
      {[...traces].sort((a, b) => a.id - b.id).map((trace) => {
        const headline = trace.tool_name && !trace.event.endsWith(trace.tool_name)
          ? readable(trace.event) + " · " + readable(trace.tool_name) : readable(trace.event);
        return <li key={trace.id}><details>
          <summary>{headline}<time dateTime={trace.created_at}>{new Date(trace.created_at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit", second: "2-digit"})}</time></summary>
          <pre>{JSON.stringify(trace.details, null, 2)}</pre>
        </details></li>;
      })}
    </ol>
  </section>;
}

export function OrderDetail({order, role, tag, offset, onChanged}: {
  order: WorkOrder; role: Role; tag?: ZoneTag; offset?: number; onChanged?: (order?: WorkOrder) => void;
}) {
  return <div className="order-detail">
    <div className="row"><div className="button-row">
      {order.priority && <strong className={"priority priority-" + order.priority}>{order.priority}</strong>}
      <strong>{readable(order.status)}</strong>
    </div><Countdown order={order} offset={offset}/></div>
    <p className="mono muted">{order.id}</p>
    {order.domain && <p><strong>{readable(order.domain)}</strong></p>}
    {order.immediate_danger && <p className="priority priority-P1">Reported hazard · {readable(order.immediate_danger)}</p>}
    {order.immediate_danger && !order.dispatch_ready && active.has(order.status) &&
      <p className="muted">Dispatch held for on-site verification.</p>}
    {order.assessment && <>
      <p>{readable(order.assessment.reason)}{order.assessment.confidence !== null && " · " + Math.round(order.assessment.confidence * 100) + "% confidence"}</p>
      {order.assessment.observations.length > 0 && <p className="muted">{order.assessment.observations.map(readable).join(" · ")}</p>}
    </>}
    <OrderActions order={order} tag={tag} role={role} onChanged={onChanged}/>
    <div className="evidence-sections">
      <section><h3>Grounded SOPs</h3>
        {order.assessment?.citations.length ? <ul>{order.assessment.citations.map((citation) => {
          const file = sopSource(citation.citation_id);
          const text = citation.citation_id + " · v" + citation.version;
          return <li key={citation.chunk_id}>{file ? <a target="_blank" rel="noreferrer" href={
            "https://github.com/SKfaizan-786/sitetwin/blob/main/data/sops/" + file + "#" + encodeURIComponent(citation.section_anchor)
          }>{text}</a> : text}</li>;
        })}</ul> : <p className="muted">No approved citation</p>}
      </section>
      <section><h3>Spare parts</h3>
        {order.parts.length ? <ul>{order.parts.map((part, index) => <li key={part.evidence_chunk_id + index}>
          {part.name}{part.part_number && " · " + part.part_number}
        </li>)}</ul> : <p className="muted">{order.part_disposition === "verify_on_site" ? "Verify on site" : "No parts recommended"}</p>}
      </section>
    </div>
    {role === "manager" && <TraceTimeline key={order.id} id={order.id}/>}
  </div>;
}

export function TechnicianOrders() {
  const [orders, setOrders] = useState<WorkOrder[]>([]);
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
  return <section className="tech-orders">
    {loading && <p role="status">Loading your assignments…</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {!loading && !error && !orders.length && <div className="panel empty">No work orders are assigned to this technician.</div>}
    {orders.map((order) => <article className="panel" key={order.id}>
      <h2>{zoneSeeds.find(({id}) => id === order.zone_id)?.label ?? "Assigned zone"}</h2>
      <OrderDetail order={order} role="technician" onChanged={(next) => {
        if (next) setOrders((current) => current.map((row) => row.id === next.id ? next : row));
      }}/>
    </article>)}
  </section>;
}
