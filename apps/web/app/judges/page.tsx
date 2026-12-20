import Image from "next/image";
import Link from "next/link";
import twinPreview from "@/public/images/Digital-Twin.png";
import reportPreview from "@/public/images/Report a sample fault.png";
import tracePreview from "@/public/images/inspect trace.png";
import { ArrowRight, CheckCircle2, CirclePlay, Clock, Database, FileText, FolderGit2, Layers3, Server, Smartphone, Sparkles, Wrench } from "lucide-react";
import { DemoVideo } from "@/components/demo-video";
import { JudgeDemo } from "@/components/judge-demo";
import { Wordmark } from "@/components/public-controls";
import { apkUrl, apkVersion, repo } from "@/lib/product-links";
import { preferredDemoRole } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Judge overview | SiteTwin" };

const stats = [
  ["15", "golden fault cases"],
  ["5", "MCP tools"],
  ["4", "fault domains"],
  ["8", "lifecycle stages"],
] as const;

const mcpTools = [
  "search_facility_sops",
  "create_work_order",
  "assign_technician",
  "update_digital_twin",
  "escalate_sla",
] as const;

const architectureFlow = [
  {kind: "neutral", icon: Smartphone, title: "Phone report", detail: "Photo, sound & zone"},
  {kind: "neutral", icon: Server, title: "FastAPI", detail: "Policy & dispatch API"},
  {kind: "neutral", icon: Database, title: "Hybrid retrieval", detail: "Postgres + pgvector, RRF"},
  {kind: "ai", icon: Sparkles, title: "PydanticAI assessment", detail: "SOP-grounded triage"},
  {kind: "neutral", icon: Wrench, title: "MCP tools (5)", detail: "Authenticated calls"},
  {kind: "neutral", icon: Layers3, title: "Live digital twin", detail: "SSE floorplan & SLA"},
] as const;

const stages = [
  ["Understand", "Identify where fault reports get lost between shifts."],
  ["Plan", "Define service boundaries, policy and acceptance criteria."],
  ["Build", "Connect phone capture to triage, dispatch and the live floorplan."],
  ["Test", "Evaluate 15 Golden Fault cases and exercise the service contracts."],
  ["Review", "Track findings and add regression coverage for fixes."],
  ["Document", "Publish the walkthrough and service guides."],
  ["Ship", "Deploy and verify the production workflow."],
  ["Automate", "Run CI, auto-deploy to AWS EC2, and schedule 15-min SLA sweeps."],
];

const bottomLinks = [
  {icon: FileText, title: "README.md", desc: "Setup, architecture, and local commands.", href: repo + "/blob/main/README.md"},
  {icon: CheckCircle2, title: "CODEX_EVIDENCE.md", desc: "Proof of each lifecycle stage", href: repo + "/blob/main/CODEX_EVIDENCE.md"},
  {icon: FolderGit2, title: "GitHub repository", desc: "Source code, workflows, and releases.", href: repo},
];

export default function JudgesPage() {
  const role = preferredDemoRole();

  return <main className="public-shell judges-page">
    <header className="public-nav">
      <Wordmark/>
      <div className="nav-actions">
        <nav aria-label="Judge navigation">
          <Link href="/">Back to home</Link>
          <a href={repo}>GitHub repository</a>
        </nav>
        <JudgeDemo role={role} label="Try the demo" value="judge-nav"/>
      </div>
    </header>

    <section className="quickstart">
      <p className="eyebrow">For hackathon judges · about 30 seconds</p>
      <div className="quickstart-heading">
        <h1>Judge Quickstart</h1>
        <div className="button-row">
          <DemoVideo className="button button-outline">
            <CirclePlay size={17} aria-hidden="true"/>Watch 5-min Demo
          </DemoVideo>
          <a className="button button-ghost" href={apkUrl}>
            <Smartphone size={16} aria-hidden="true"/>Android APK ({apkVersion})
          </a>
        </div>
      </div>
      <ol className="judge-steps">
        <li>
          <div className="step-top">
            <span className="step-big-num" aria-hidden="true">1</span>
            <span className="step-time-chip"><Clock size={12} aria-hidden="true"/>~5s</span>
          </div>
          <div className="step-thumb">
            <Image src={twinPreview} width={1554} height={981} sizes="(max-width: 900px) 100vw, 480px" alt="Live Demo Building Digital Twin floorplan"/>
          </div>
          <h2>Enter the demo building</h2>
          <p>Opens the shared Demo Building as a Facility Manager, with the live floorplan ready to explore.</p>
          <div className="step-cta"><JudgeDemo role={role} label="Open demo" value="judge-step-1" showStatus/></div>
        </li>
        <li>
          <div className="step-top">
            <span className="step-big-num" aria-hidden="true">2</span>
            <span className="step-time-chip"><Clock size={12} aria-hidden="true"/>~15s</span>
          </div>
          <div className="step-thumb">
            <Image src={reportPreview} width={1281} height={2260} sizes="(max-width: 900px) 100vw, 367px" alt="Report Incident form with sample fault options"/>
          </div>
          <h2>Report a sample fault</h2>
          <p>Open Report Incident, pick a sample fault, confirm the zone and submit.</p>
          <div className="step-cta"><JudgeDemo role={role} view="intake" label="Open Report Incident" value="judge-step-2" className="button button-outline" showStatus/></div>
        </li>
        <li>
          <div className="step-top">
            <span className="step-big-num" aria-hidden="true">3</span>
            <span className="step-time-chip"><Clock size={12} aria-hidden="true"/>~10s</span>
          </div>
          <div className="step-thumb">
            <Image src={tracePreview} width={766} height={747} sizes="(max-width: 900px) 100vw, 480px" alt="Work order drawer showing visual evidence, acoustic signature, and AI diagnosis"/>
          </div>
          <h2>Inspect the trace</h2>
          <p>Check the latest incident’s cited procedure and dispatch outcome in Agent &amp; MCP Trace.</p>
          <div className="step-cta"><JudgeDemo role={role} view="trace" label="View Agent & MCP Trace" value="judge-step-3" className="button button-outline" showStatus/></div>
        </li>
      </ol>
      <div className="judge-stats" aria-label="Evaluation coverage">
        {stats.map(([value, label]) => (
          <div className="stat-tile" key={label}>
            <strong>{value}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
    </section>

    <section className="judge-architecture">
      <h2>Architecture</h2>
      <div className="arch-diagram">
        <ol className="arch-flow" aria-label="Architecture pipeline">
          {architectureFlow.map((item, index) => {
            const Icon = item.icon;
            return <li key={item.title} className="arch-node-wrap">
              <div className={"arch-node arch-node-" + item.kind}>
                <span className="arch-node-head"><Icon size={15} aria-hidden="true"/><strong>{item.title}</strong></span>
                <span className="arch-node-detail">{item.detail}</span>
              </div>
              {index < architectureFlow.length - 1 && (
                <span className="arch-arrow" aria-hidden="true"><ArrowRight size={16}/></span>
              )}
            </li>;
          })}
        </ol>
        <div className="arch-feedback-loop" aria-label="SLA escalation feedback loop">
          <svg className="arch-elbow" viewBox="0 0 920 44" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <marker id="sla-arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M2 1L8 5l-6 4" fill="none" stroke="#d46e1c" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
              </marker>
            </defs>
            <path d="M844 2v16a12 12 0 0 1-12 12H620" fill="none" stroke="#d46e1c" strokeWidth="1.8" markerEnd="url(#sla-arrow)"/>
          </svg>
          <span className="arch-feedback-pill">
            Overdue SLA feedback from Live digital twin → <code>escalate_sla</code>
          </span>
        </div>
        <div className="mcp-tools-row">
          <span className="mcp-tools-label">MCP tools</span>
          <ul className="mcp-tool-chips" aria-label="MCP tools">
            {mcpTools.map((tool) => <li key={tool}>{tool}</li>)}
          </ul>
        </div>
      </div>
      <p className="arch-caption">FastAPI coordinates PydanticAI assessment, hybrid PostgreSQL + pgvector RRF retrieval, and five authenticated MCP tools feeding the live digital twin.</p>
    </section>

    <section className="judge-lifecycle">
      <h2>Eight-stage Codex lifecycle</h2>
      <ol className="lifecycle-grid">
        {stages.map(([name, summary], index) => (
          <li key={name}>
            <span className="stage-badge">{String(index + 1).padStart(2, "0")}</span>
            <h3>{name}</h3>
            <p>{summary}</p>
          </li>
        ))}
      </ol>
    </section>

    <footer className="public-footer judge-footer">
      {bottomLinks.map(({icon: Icon, title, desc, href}) => (
        <article className="judge-link-card" key={title}>
          <span className="badge-icon" aria-hidden="true"><Icon size={18} strokeWidth={1.6}/></span>
          <div className="judge-link-copy">
            <h3><a href={href}>{title}</a></h3>
            <p>{desc}</p>
          </div>
          <ArrowRight className="judge-link-arrow" size={17} aria-hidden="true"/>
        </article>
      ))}
    </footer>
  </main>;
}
