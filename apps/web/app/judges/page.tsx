import { JudgeDemo } from "@/components/judge-demo";
import { Wordmark } from "@/components/public-controls";
import { repo } from "@/lib/product-links";
import { preferredDemoRole } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Judge overview | SiteTwin" };

const stages = [
  ["Understand", "Identify where fault reports get lost between shifts."],
  ["Plan", "Define service boundaries, policy and acceptance criteria."],
  ["Build", "Connect phone capture to triage, dispatch and the live floorplan."],
  ["Test", "Evaluate 15 Golden Fault cases and exercise the service contracts."],
  ["Review", "Track findings and add regression coverage for fixes."],
  ["Document", "Publish the walkthrough and service guides."],
  ["Ship", "Deploy and verify the production workflow."],
  ["Automate", "Run CI and schedule an overdue-incident sweep."],
];

export default function JudgesPage() {
  return <main className="public-shell judges-page">
    <header className="public-nav"><Wordmark/><a href={repo}>GitHub repository</a></header>
    <section className="quickstart"><h1>Judge Quickstart</h1>
      <ol>
        <li>Enter the shared Demo Building.<JudgeDemo role={preferredDemoRole()}/></li>
        <li>Open Report Incident, pick a sample fault, confirm the zone and submit.</li>
        <li>Open the incident on the floorplan. Inspect Agent &amp; MCP Trace for the cited procedure and dispatch outcome.</li>
      </ol></section>
    <section className="problem"><h2>Architecture</h2><p>FastAPI coordinates PydanticAI assessment and deterministic dispatch policy.
      Hybrid retrieval combines PostgreSQL text search and pgvector similarity using reciprocal rank fusion (RRF).
      Five authenticated MCP tools search procedures, create work orders, assign technicians, update the digital twin and escalate overdue incidents.</p></section>
    <section className="quickstart"><h2>Eight-stage Codex lifecycle</h2><ol>{stages.map(([name, summary], index) =>
      <li key={name}><strong>{index + 1}. {name}</strong><p>{summary}</p></li>)}</ol></section>
    <footer className="public-footer"><a href={repo + "/blob/main/README.md"}>README.md</a>
      <a href={repo + "/blob/main/CODEX_EVIDENCE.md"}>CODEX_EVIDENCE.md</a><a href={repo}>GitHub repository</a></footer>
  </main>;
}
