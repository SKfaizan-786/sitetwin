"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Terminal } from "lucide-react";
import { api } from "@/lib/api";
import type { GroundedSop, Trace } from "@/lib/contracts";

type TraceGroup = { rows: Trace[]; tool?: string; finished?: boolean };

export function groupTraces(traces: Trace[]): TraceGroup[] {
  const groups: TraceGroup[] = [];
  const pending = new Map<string, TraceGroup>();
  for (const row of [...traces].sort((a, b) => a.id - b.id)) {
    const tool = row.tool_name;
    if (!tool) {
      groups.push({rows: [row]});
      continue;
    }
    const key = JSON.stringify([row.run_id, tool]);
    let group = pending.get(key);
    if (!group) {
      group = {tool, rows: []};
      pending.set(key, group);
      groups.push(group);
    }
    group.rows.push(row);
    if (row.event === "tool.returned") {
      group.finished = true;
      pending.delete(key);
    }
  }
  return groups;
}

export function SopSnippets({sops}: {sops: GroundedSop[]}) {
  return <div className="sop-snippets">{sops.length ? sops.map((sop) =>
    <details key={sop.chunk_id}>
      <summary><span className="code-badge">{sop.citation_id} v{sop.version}</span> {sop.title}</summary>
      <pre>{sop.excerpt}</pre>
    </details>,
  ) : <p className="muted">No grounded SOP excerpt available.</p>}</div>;
}

export function AgentTrace({id, model, sops}: {id: string; model?: string | null; sops: GroundedSop[]}) {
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
        if (!abort.signal.aborted) timer = setTimeout(refresh, 1500);
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [id]);
  const runtimeModel = [...traces].reverse().find((row) =>
    row.event === "assessment.completed" && typeof row.details.model_name === "string",
  )?.details.model_name as string | undefined;
  return <section className="trace-section">
    <div className="row"><h3><Terminal size={17}/> MCP tool timeline</h3>
      {(runtimeModel || model) && <span className="code-badge">{runtimeModel ?? model}</span>}
    </div>
    {error && <p role="status" className="muted">{error}</p>}
    {!error && !traces.length && <p className="muted">Waiting for agent steps…</p>}
    <ol className="trace-list">
      {groupTraces(traces).map(({rows, tool, finished}) => {
        const first = rows[0];
        const retries = rows.filter((row) => row.event === "tool.failed").length;
        const receipt = tool && rows.find((row) => row.event === "tool." + tool);
        const completed = Boolean(finished || receipt);
        const outcome = receipt ? receipt.details.outcome : undefined;
        const state = completed
          ? finished && retries
            ? "Retried & succeeded (" + retries + (retries === 1 ? " retry)" : " retries)")
            : String(outcome ?? (finished ? "Succeeded" : "Receipt saved")).replaceAll("_", " ")
          : retries ? "Failed" : "Requested";
        return <li key={first.id}><details>
          <summary><span className={tool ? "mono" : ""}>{tool ?? first.event.replaceAll(".", " ").replaceAll("_", " ")}</span>
            {tool && <span className={"trace-pill " + (completed ? "success" : retries ? "failed" : "")}>
              {completed && <CheckCircle2 size={13}/>} {state}
            </span>}
            <time dateTime={first.created_at}>{new Date(first.created_at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit", second: "2-digit"})}</time>
          </summary>
          <pre>{JSON.stringify(rows.map(({event, run_id, idempotency_key, details, created_at}) =>
            ({event, run_id, idempotency_key, details, created_at})), null, 2)}</pre>
        </details></li>;
      })}
    </ol>
    <h3>Grounded SOP excerpts</h3>
    <SopSnippets sops={sops}/>
  </section>;
}
