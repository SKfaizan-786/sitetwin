import type { ReactNode } from "react";
import { Check, Layers3 } from "lucide-react";
import { BadgeIcon, Wordmark } from "./public-controls";

export function AuthLayout({children}: {children: ReactNode}) {
  return <main className="auth-shell">
    <aside className="auth-story"><Wordmark/><div className="story-copy"><h2>Turn every smartphone into a zero-cost facility sensor</h2>
      <ul>{["SOP-grounded AI triage", "Standalone MCP dispatch", "Autonomous SLA escalation"].map(text =>
        <li key={text}><BadgeIcon icon={Check}/>{text}</li>)}</ul></div>
      <div className="twin-preview"><BadgeIcon icon={Layers3}/> Digital Twin <span>Preview</span></div>
    </aside>
    <section className="auth-content"><div className="auth-mobile-brand"><Wordmark/></div>{children}</section>
  </main>;
}
