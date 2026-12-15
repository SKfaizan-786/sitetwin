"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { demoReportPage } from "@/lib/demo-reports";
import { Check } from "lucide-react";
import { floorLabels } from "@/lib/zones";
import type { Priority, ReporterIncident } from "@/lib/contracts";
import { Button } from "./ui/button";

type ReportCard = ReporterIncident & {priority?: Priority | null; domain?: string | null};
const stages = ["Reported", "Assigned", "Repair Complete", "Resolved"];
const stageIndex = {reported:0, assigned:1, acknowledged:1, repair_complete:2, resolved:3, closed:0};

function readable(code:string) {
  return code.replace(/[-_]+/g," ").replace(/\b[a-z]/g,letter=>letter.toUpperCase());
}

function ReportItem({report}:{report:ReportCard}) {
  const {location, status, priority, domain} = report;
  const building = location.building_code==="demo" ? "Demo Building" : readable(location.building_code);
  const floor = location.floor_code;
  const level = floorLabels[floor] ?? (/^\d+$/.test(floor) ? "Level "+floor : readable(floor));
  const current = stageIndex[status];
  const domainLabel = domain && (/^hvac(_ac)?$/i.test(domain) ? "HVAC" : readable(domain));
  return <li className="panel submitted-report">
    <div className="report-card-heading">
      <strong>{location.label}</strong>
      <time dateTime={report.reported_at}>{new Date(report.reported_at).toLocaleString([], {month:"short", day:"numeric", hour:"2-digit", minute:"2-digit"})}</time>
    </div>
    <div className="report-meta">
      <span>{building} &middot; {level}</span>
      <span className="code-badge">WO-{report.incident_id.slice(0,8).toUpperCase()}</span>
      {priority && <span className={"priority priority-"+priority}>{priority}</span>}
      {domainLabel && <span>{domainLabel}</span>}
      {status==="acknowledged" && <span className="code-badge">Acknowledged</span>}
      {status==="closed" && <span className="code-badge">Closed</span>}
    </div>
    <ol className="report-stages" aria-label="Report progress">
      {stages.map((stage,i)=><li key={stage} data-reached={i<=current}
        aria-current={i===current && status!=="closed" ? "step" : undefined}>
        <span aria-hidden="true">{(i<current || status==="resolved" || status==="closed" && i===0) && <Check size={12}/>}</span>
        {stage}
      </li>)}
    </ol>
  </li>;
}

const pageSize = 25;

export function MyReports({demoRole}: {demoRole?: "resident" | "guard"}) {
  const [page, setPage] = useState(0);
  const [reports, setReports] = useState<ReportCard[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [older, setOlder] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const offset = page * pageSize;
        if (demoRole) {
          const result = await demoReportPage(demoRole, offset, pageSize, abort.signal);
          if (!abort.signal.aborted) { setReports(result.rows); setOlder(result.older); setFailed(result.failed); }
        } else {
          const rows = await api<ReportCard[]>(`reports/mine?limit=${pageSize + 1}&offset=${offset}`, {signal: abort.signal});
          if (!abort.signal.aborted) { setReports(rows.slice(0, pageSize)); setOlder(rows.length > pageSize); setFailed(false); }
        }
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(refresh, 4000);
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [page, demoRole]);

  function showPage(next: number) {
    setReports(null);
    setOlder(false);
    setFailed(false);
    setPage(next);
  }

  return <section className="my-reports" aria-label="Your submitted incidents">
    {failed && <p role="alert" className="error">Could not refresh your reports. Retrying shortly.</p>}
    {!reports && !failed && <p role="status">Loading your reports…</p>}
    {!failed && reports?.length === 0 && <p className="panel muted">No reports submitted yet.</p>}
    {!!reports?.length && <ul aria-live="polite">
      {reports.map(report => <ReportItem key={report.incident_id} report={report}/>)}
    </ul>}
    {(page > 0 || older) && <div className="button-row">
      <Button variant="outline" disabled={page === 0} onClick={() => showPage(page - 1)}>Newer</Button>
      <Button variant="outline" disabled={!older} onClick={() => showPage(page + 1)}>Older</Button>
    </div>}
  </section>;
}
