import { AlertCircle, Check, Circle, LoaderCircle, Minus } from "lucide-react";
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

export function TriageStepper({progress}: {progress: TriageProgress | null}) {
  return <section className="triage-steps panel" aria-label="Triage progress" aria-live="polite">
    <h2>Triage progress</h2>
    <ol>
      {!progress && <li className="step-active"><LoaderCircle size={16}/><span>Submitting site evidence</span></li>}
      {steps.map(([key, label]) => {
        const state: StepState = progress?.[key] ?? "waiting";
        const [text, Icon] = status[state];
        return <li key={key} className={"step-" + state}>
          <Icon size={16} aria-hidden="true"/><span>{label}</span><small>{text}</small>
        </li>;
      })}
    </ol>
  </section>;
}
