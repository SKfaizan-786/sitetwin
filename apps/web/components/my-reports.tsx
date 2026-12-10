"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { ReporterIncident } from "@/lib/contracts";
import { Button } from "./ui/button";

const statusLabels: Record<ReporterIncident["status"], string> = {
  reported: "Reported",
  assigned: "Assigned",
  acknowledged: "Acknowledged",
  repair_complete: "Repair Complete",
  resolved: "Resolved",
  closed: "Closed",
};
const pageSize = 25;

export function MyReports() {
  const [page, setPage] = useState(0);
  const [reports, setReports] = useState<ReporterIncident[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const query = `reports/mine?limit=${pageSize + 1}&offset=${page * pageSize}`;
        const rows = await api<ReporterIncident[]>(query, {signal: abort.signal});
        if (!abort.signal.aborted) { setReports(rows); setFailed(false); }
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(refresh, 4000);
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [page]);

  function showPage(next: number) {
    setReports(null);
    setFailed(false);
    setPage(next);
  }

  return <section className="panel my-reports" aria-label="Your submitted incidents">
    {failed && <p role="alert" className="error">Could not refresh your reports. Retrying shortly.</p>}
    {!reports && !failed && <p role="status">Loading your reports…</p>}
    {reports?.length === 0 && <p className="muted">No reports submitted yet.</p>}
    {!!reports?.length && <ul aria-live="polite">{reports.slice(0, pageSize).map(report => <li key={report.incident_id}>
      <div><strong>{report.location.label}</strong>
        <small>{report.location.building_code} · {report.location.floor_code} · WO-{report.incident_id.slice(0, 8).toUpperCase()}</small>
        <time dateTime={report.reported_at}>{new Date(report.reported_at).toLocaleString([], {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"})}</time>
      </div>
      <span className="code-badge">{statusLabels[report.status]}</span>
    </li>)}</ul>}
    {(page > 0 || (reports?.length ?? 0) > pageSize) && <div className="button-row">
      <Button variant="outline" disabled={page === 0} onClick={() => showPage(page - 1)}>Newer</Button>
      <Button variant="outline" disabled={(reports?.length ?? 0) <= pageSize} onClick={() => showPage(page + 1)}>Older</Button>
    </div>}
  </section>;
}
