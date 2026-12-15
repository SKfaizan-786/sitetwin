import { AlertCircle, Check, Circle, ClipboardCheck, LoaderCircle, Minus } from "lucide-react";
import type { StepState, TriageProgress } from "@/lib/contracts";

const steps = [
  ["sensors", "Analyzing visual & acoustic sensor telemetry"],
  ["sops", "Querying facility SOPs (pgvector)"],
  ["work_order", "Executing MCP work-order tools"],
  ["twin", "Updating Digital Twin & SLA timer"],
] as const;

const status = {
  waiting: ["Waiting", Circle],
  active: ["In progress", LoaderCircle],
  complete: ["Complete", Check],
  skipped: ["Skipped", Minus],
  failed: ["Unavailable", AlertCircle],
} as const;

export function TriageStepper({progress, issued = false, needsReview = false, reason}: {
  progress: TriageProgress | null; issued?: boolean; needsReview?: boolean; reason?: string | null;
}) {
  if (needsReview || progress?.report.status === "needs_review") {
    return <section className="triage-steps panel triage-review" aria-label="Triage progress" role="status">
      <ClipboardCheck size={20} aria-hidden="true"/>
      <div><h2>Saved for manager review</h2>
        <p>Your report was received and queued for verification.</p></div>
    </section>;
  }
  const emergency = (progress?.report.reason ?? reason) === "critical_reported";
  const completed = steps.filter(([key]) => progress?.[key] === "complete" || (key === "sensors" && emergency));
  const percent = issued ? 100 : completed.length / steps.length * 100;
  return <section className="triage-steps panel" aria-label="Triage progress" aria-live="polite">
    <h2>Triage progress</h2>
    <div className="triage-track" role="progressbar" aria-label="Triage complete" aria-valuenow={percent}><i style={{width:percent+"%"}}/></div>
    <ol>

      {steps.map(([key, label]) => {
        const bypassed = key === "sensors" && emergency;
        const state: StepState = bypassed ? "skipped" : issued ? "complete" : progress?.[key] ?? (key==="sensors" ? "active" : "waiting");
        const [text, Icon] = status[state];
        return <li key={key} className={"step-" + state}>
          <Icon size={16} aria-hidden="true"/><span>{label}</span><small>{bypassed ? "Bypassed (P1 emergency fast-path)" : text}</small>
        </li>;
      })}
    </ol>
  </section>;
}
