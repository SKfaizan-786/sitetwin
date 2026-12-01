"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, AudioLines, BookOpenCheck, Building2, Layers3 } from "lucide-react";
import { useRouter } from "next/navigation";
import type { Role } from "@/lib/contracts";

function BuildingDrawing() {
  return <svg viewBox="0 0 560 400" className="building-drawing" role="img" aria-label="Exploded architectural drawing of three connected facility floors">
    <defs><pattern id="draft-grid" width="18" height="18" patternUnits="userSpaceOnUse"><path d="M18 0H0V18" fill="none" stroke="#41645a" strokeWidth=".45"/></pattern></defs>
    <rect width="560" height="400" fill="url(#draft-grid)"/>
    <g stroke="#83ad97" strokeDasharray="3 6"><path d="M70 187v120m205-206v120m175-49v120m-205-36v120"/></g>
    {[120,60,0].map((dy,i) => <g key={dy} transform={"translate(0 "+dy+")"}>
      <path d="M70 175l205-86 175 70-205 89z" fill={i===2?"#e0eccf":"#91ac95"} stroke="#d3e5c6"/>
      <path d="M70 175l175 73 205-89v8l-205 89-175-73z" fill="#527463" stroke="#b2c9a8"/>
      <g transform="matrix(1 -.42 .94 .39 78 173)" fill="none" stroke="#365c49" strokeWidth="3">
        <rect width="194" height="171"/><path d="M0 76h194m-194 21h194M64 0v76m64-76v76m-36 21v74m48-74v74"/>
        <path d="M0 68h16V0m116 108h52v47h-52z" strokeWidth="1"/>
      </g>
    </g>)}
    <g stroke="#e4ab64"><circle cx="303" cy="166" r="14" fill="none"/><circle cx="303" cy="166" r="5" fill="#ffce7f"/><path d="M316 158l46-43h109" fill="none"/></g>
    <text x="363" y="106" fill="#f8dec0" fontSize="11">Electrical shaft</text>
    <text x="34" y="368" fill="#ceddcd" fontSize="12">DEMO BUILDING</text>
  </svg>;
}

export function Landing({demoRole}: {demoRole?: Role}) {
  const router = useRouter();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  async function enterDemo() {
    setBusy(true); setError("");
    try {
      const reply = await fetch("/api/session", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({role:demoRole})});
      if (!reply.ok) throw new Error();
      router.push("/workspace"); router.refresh();
    } catch { setError("The demo could not open. Please try again."); setBusy(false); }
  }
  return <main className="public-shell">
    <header className="public-nav"><span className="wordmark"><Building2/> SiteTwin</span><Link href="/login">Sign In <ArrowRight size={16}/></Link></header>
    <section className="landing-hero"><div><h1>From field report to <em>assigned repair.</em></h1>
      <p>Turn a photo and a few seconds of sound into a work order grounded in your facility’s SOPs. Follow the response across every floor.</p>
      <div className="button-row"><button className="button button-primary" disabled={busy || !demoRole} onClick={enterDemo}>Try Live Demo Complex <ArrowRight size={16}/></button>
        <Link className="button button-outline" href="/register">Create Your Facility Account</Link></div>
      {!demoRole && <small>Demo access is unavailable on this deployment.</small>}{error && <p role="alert">{error}</p>}</div>
      <figure className="drawing-panel"><BuildingDrawing/><figcaption><Layers3 size={16}/> Facility digital twin <span>Section view</span></figcaption></figure>
    </section>
    <section className="workflow" aria-label="How SiteTwin works">{[
      {Icon:AudioLines,title:"Capture in the field",body:"A phone becomes a facility sensor. Capture the fault, acoustic readings, and its indoor location."},
      {Icon:BookOpenCheck,title:"Ground the diagnosis",body:"AI retrieves the relevant SOP section and flags uncertain evidence for human review."},
      {Icon:Layers3,title:"Dispatch and track",body:"MCP assigns eligible technicians. The live 2D twin shows each incident, priority, and SLA deadline."}
    ].map(({Icon,title,body})=><article key={title}><Icon/><h2>{title}</h2><p>{body}</p></article>)}</section>
    <section className="facility-use"><h2>Four fault domains, one facility team</h2>
      <ul className="domain-list">{["Electrical & Motor","Plumbing & Water","HVAC & AC","Civil & Safety"].map(domain =>
        <li key={domain}>{domain}</li>)}</ul>
      <dl><dt>Residents</dt><dd>Report a fault with a photo, sound sample, and location.</dd>
        <dt>Facility Managers</dt><dd>Review evidence and track response times across blocks and floors.</dd>
        <dt>Technicians</dt><dd>Open assigned jobs, check the cited SOP, and acknowledge the work.</dd></dl>
      <footer><strong>Set up your facility</strong><Link href="/register">Create an account →</Link></footer>
    </section>
  </main>;
}
