"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ArrowRight, AudioLines, BookOpenCheck, Building2, ClipboardList, Droplets, Fan, Layers3, ScanLine, Smartphone, Wrench, Zap } from "lucide-react";
import type { Role } from "@/lib/contracts";
import { BadgeIcon, useDemoEntry, Wordmark } from "./public-controls";
import { MobileApp } from "./mobile-app";
import { PendingLabel } from "./ui/button";

function BuildingDrawing({incident}: {incident: boolean}) {
  return <svg viewBox="0 0 560 400" className="building-drawing" role="img" aria-label="Exploded architectural drawing of three connected facility floors">
    <defs><pattern id="draft-grid" width="18" height="18" patternUnits="userSpaceOnUse"><path d="M18 0H0V18" fill="none" stroke="#41645a" strokeWidth=".45"/></pattern></defs>
    <rect width="560" height="400" fill="url(#draft-grid)"/>
    <g className="floating-floors"><g stroke="#83ad97" strokeDasharray="3 6"><path d="M70 187v120m205-206v120m175-49v120m-205-36v120"/></g>
    {[120,60,0].map((dy,i) => <g key={dy} transform={"translate(0 "+dy+")"}>
      <path d="M70 175l205-86 175 70-205 89z" fill={i===2?"#e0eccf":"#91ac95"} stroke="#d3e5c6"/>
      <path d="M70 175l175 73 205-89v8l-205 89-175-73z" fill="#527463" stroke="#b2c9a8"/>
      <g transform="matrix(1 -.42 .94 .39 78 173)" fill="none" stroke="#365c49" strokeWidth="3">
        <rect width="194" height="171"/><path d="M0 76h194m-194 21h194M64 0v76m64-76v76m-36 21v74m48-74v74"/>
        <path d="M0 68h16V0m116 108h52v47h-52z" strokeWidth="1"/>
      </g>
    </g>)}
    <g stroke={incident ? "#ff9a67" : "#e4ab64"}>{incident && <circle className="shaft-ping" cx="303" cy="166" r="16" fill="#b33440" fillOpacity=".4" strokeWidth="3"/>}<circle cx="303" cy="166" r="14" fill="none"/><circle cx="303" cy="166" r="5" fill="#ffce7f"/><path d="M316 158l46-43h109" fill="none"/></g>
    <text x="363" y="106" fill="#f8dec0" fontSize="11">Electrical shaft</text></g>
  </svg>;
}


const personas = [
  {name: "Residents & Guards", icon: Smartphone, title: "Report a fault from your phone", body: "Capture a photo (plus an optional 3-second sound sample), pick the nearest zone, and submit the incident to your facility team."},
  {name: "Facility Managers", icon: Building2, title: "Coordinate the response across floors", body: "Report incidents, review evidence, configure blocks and teams, and track SLAs across floors."},
  {name: "Technicians", icon: Wrench, title: "Take an assigned repair into the field", body: "Open the work order, check the cited SOP and zone, and acknowledge the job."},
];

function PersonaPreview() {
  const [active, setActive] = useState(0);
  const persona = personas[active];
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const next = {ArrowRight: (active + 1) % 3, ArrowLeft: (active + 2) % 3, Home: 0, End: 2}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
    document.getElementById("persona-" + next)?.focus();
  }
  return <div className="persona-preview">
    <div role="tablist" aria-label="Facility roles">{personas.map(({name}, i) =>
      <button key={name} id={"persona-" + i} role="tab" aria-selected={active === i} aria-controls="persona-panel"
        tabIndex={active === i ? 0 : -1} onClick={() => setActive(i)} onKeyDown={navigate}>{name}</button>)}</div>
    <article role="tabpanel" id="persona-panel" aria-labelledby={"persona-" + active} tabIndex={0}>
      <BadgeIcon icon={persona.icon}/><div><h3>{persona.title}</h3><p>{persona.body}</p></div>
    </article>
  </div>;
}

const workflow = [
  {icon: AudioLines, title: "Capture in the field", body: "Capture the fault, acoustic readings, and indoor location with a phone."},
  {icon: BookOpenCheck, title: "Ground the diagnosis", body: "AI retrieves the relevant SOP section and flags uncertain evidence for review."},
  {icon: Layers3, title: "Dispatch and track", body: "MCP assigns eligible technicians. The live twin shows each incident, priority, and SLA deadline."},
];
const telemetry = ["P1 Electrical Arcing · 1.8s Triage", "Terrace Tank Overflow · SOP-PLUMB-01", "HVAC Compressor Vibration · Auto-Dispatched", "Structural Crack · SLA Escalated"];
const domains = [
  {icon: Zap, name: "Electrical & Motor"}, {icon: Droplets, name: "Plumbing & Water"},
  {icon: Fan, name: "HVAC & AC"}, {icon: Building2, name: "Civil & Safety"},
];
const repo = "https://github.com/SKfaizan-786/sitetwin";

export function Landing({demoRole}: {demoRole?: Role}) {
  const demo = useDemoEntry(demoRole);
  const pending = <PendingLabel label="Opening demo..."/>;
  const [incident, setIncident] = useState(false);
  const scrollFrame = useRef(0);

  useEffect(() => {
    const stopScroll = () => cancelAnimationFrame(scrollFrame.current);
    window.addEventListener("wheel", stopScroll, {passive: true});
    window.addEventListener("touchstart", stopScroll, {passive: true});
    window.addEventListener("popstate", stopScroll);
    return () => {
      stopScroll();
      window.removeEventListener("wheel", stopScroll);
      window.removeEventListener("touchstart", stopScroll);
      window.removeEventListener("popstate", stopScroll);
    };
  }, []);

  function scrollToSection(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const hash = event.currentTarget.hash;
    const section = document.getElementById(hash.slice(1));
    if (!section) return;
    event.preventDefault();
    cancelAnimationFrame(scrollFrame.current);
    if (window.location.hash !== hash) window.history.pushState(window.history.state, "", hash);

    const start = window.scrollY;
    const margin = parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
    const limit = document.documentElement.scrollHeight - window.innerHeight;
    const end = Math.max(0, Math.min(start + section.getBoundingClientRect().top - margin, limit));
    const distance = end - start;
    const duration = Math.min(1100, Math.max(650, Math.abs(distance) * 0.6));
    const began = performance.now();

    function animate(now: number) {
      const progress = Math.min(1, (now - began) / duration);
      const eased = (1 - Math.cos(Math.PI * progress)) / 2;
      window.scrollTo({top: start + distance * eased, behavior: "instant"});
      if (progress < 1) scrollFrame.current = requestAnimationFrame(animate);
      else section?.focus({preventScroll: true});
    }

    scrollFrame.current = requestAnimationFrame(animate);
  }
  return <main className="public-shell">
    <header className="public-nav"><Wordmark onClick={event => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      cancelAnimationFrame(scrollFrame.current);
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({top: 0, behavior: reducedMotion ? "instant" : "smooth"});
    }}/>
      <nav aria-label="Page sections"><a href="#how-it-works" onClick={scrollToSection}>How It Works</a><a href="#domains" onClick={scrollToSection}>Domains</a><a href="#judge-quickstart" onClick={scrollToSection}>Judge Quickstart</a></nav>
      <div className="nav-actions"><Link className="button button-ghost" href="/login">Sign In</Link>
        <button className="button button-primary" {...demo.buttonProps("nav")}>{demo.opening === "nav" ? pending : "Launch Live Demo"}</button></div>
    </header>
    {demo.message && <aside className="demo-notice" role="status">{demo.message}</aside>}
    <section className="landing-hero"><div><h1>From field report to <em>assigned repair.</em></h1>
      <p>Turn a photo and a few seconds of sound into a work order grounded in your facility’s SOPs. Follow the response across every floor.</p>
      <div className="button-row"><button className="button button-primary" {...demo.buttonProps("hero")}>{demo.opening === "hero" ? pending : <>Try Live Demo Complex <ArrowRight size={16} strokeWidth={1.5}/></>}</button>
        <Link className="button button-outline" href="/register">Create Your Facility Account</Link></div></div>
      <figure className="drawing-panel"><figcaption><BadgeIcon icon={Layers3}/> Facility digital twin <small>Section view</small></figcaption>
        <div className="hero-plan"><BuildingDrawing incident={incident}/><span className="drawing-label">DEMO BUILDING</span></div>
        <div className="simulation"><button type="button" aria-pressed={incident} onClick={() => setIncident(!incident)}>
          <span className="switch-track" aria-hidden="true"/>Simulate Incident</button>
          <span className="simulation-status" role="status">{incident && <span className="incident-toast">WO-1042 · P1 Arcing · SOP-ELEC-01 · Dispatched</span>}</span>
        </div></figure>
    </section>
    <section id="how-it-works" className="workflow" aria-label="How SiteTwin works" tabIndex={-1}>{workflow.map(({icon,title,body}, index) =>
      <article key={title}><span className="step-number">{String(index + 1).padStart(2, "0")}</span><BadgeIcon icon={icon}/><h2>{title}</h2><p>{body}</p></article>)}</section>
    <aside className="telemetry" aria-label="Sample facility telemetry">
      <span className="ticker-label"><AudioLines size={16} strokeWidth={1.5}/>Demo telemetry</span>
      <div className="ticker-window" tabIndex={0}><div className="ticker-track">{[false,true].map(copy =>
        <ul key={String(copy)} aria-hidden={copy || undefined}>{telemetry.map(event => <li key={event}>{event}</li>)}</ul>)}</div></div>
    </aside>
    <section id="domains" className="facility-use" tabIndex={-1}><div><h2>Four fault domains,<br/> one facility team</h2>
      <ul className="domain-list">{domains.map(({name,icon}) => <li key={name}><BadgeIcon icon={icon}/>{name}</li>)}</ul></div>
      <PersonaPreview/></section>
    <section id="judge-quickstart" className="quickstart" tabIndex={-1}><h2>30-second judge quickstart</h2>
      <ol>{[
        {icon:Building2, title:"Open Live Demo Complex (No Login)", subtitle:"Enter the shared demo workspace."},
        {icon:ScanLine, title:"Scan or Pick a Sample Fault", subtitle:"Capture evidence or use a sample photo."},
        {icon:ClipboardList, title:"Inspect Live MCP & SOP Trace", subtitle:"Follow the tool calls and cited SOP."},
      ].map(({icon,title,subtitle},i) => {
        const content = <><BadgeIcon icon={icon}/><span><strong>{i+1}. {title}</strong><small>{subtitle}</small></span></>;
        return <li key={title}><button className="quick-step" {...demo.buttonProps(title)}>{demo.opening === title ? pending : content}</button></li>;
      })}</ol></section>
    <footer className="public-footer"><div><Wordmark/><p>From field report to assigned repair.</p></div>
      <div><h3>Explore</h3><button {...demo.buttonProps("footer")}>{demo.opening === "footer" ? pending : "Live Demo Complex"}</button><MobileApp/><a href={repo}>GitHub Repo</a><a href={repo+"/blob/main/CODEX_EVIDENCE.md"}>CODEX_EVIDENCE.md</a></div>
      <div><h3>Set up your facility</h3><Link className="button cream-cta" href="/register">Create an account <ArrowRight size={16} strokeWidth={1.5}/></Link></div>
    </footer>
  </main>;
}
