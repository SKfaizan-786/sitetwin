"use client";

import * as Dialog from "@radix-ui/react-dialog";
import workOrderPreview from "@/public/images/landing-work-order.png";
import workOrderEvidencePreview from "@/public/images/landing-work-order1.png";
import phonePreview from "@/public/images/landing-phone-capture.png";
import twinPreview from "@/public/images/Digital-Twin.png";
import technicianPreview from "@/public/images/Technician.png";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from "react";
import { ArrowRight, BookOpenCheck, Building2, Droplets, Fan, Layers3, Menu, Play, Smartphone, Wrench, X, Zap } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import type { Role } from "@/lib/contracts";
import { BadgeIcon, useDemoEntry, Wordmark } from "./public-controls";
import { apkUrl, apkVersion, mobileAppUrl, repo } from "@/lib/product-links";
import { DemoVideo } from "./demo-video";
import { MobileApp } from "./mobile-app";
import { PendingLabel } from "./ui/button";

function BuildingDrawing({incident}: {incident: boolean}) {
  return <svg viewBox="0 0 560 400" className="building-drawing" role="img" aria-label="Exploded architectural drawing of three connected facility floors">
    <defs><pattern id="draft-grid" width="18" height="18" patternUnits="userSpaceOnUse"><path d="M18 0H0V18" fill="none" stroke="#41645a" strokeWidth=".45"/></pattern></defs>
    <rect width="560" height="400" fill="url(#draft-grid)"/>
    <g className="floating-floors"><g stroke="#83ad97" strokeDasharray="3 6"><path d="M70 187v120m205-206v120m175-49v120m-205-36v120"/></g>
    {[120,60,0].map((dy,i) => <g key={dy} transform={"translate(0 "+dy+")"}>
      <path d="M70 175l205-86 175 70-205 89z" className="floor-surface" fill={incident && i === 1 ? "#ffb570" : i===2?"#e0eccf":"#91ac95"} stroke="#d3e5c6"/>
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
  {
    name: "Residents & Guards",
    icon: Smartphone,
    title: "Report a fault from your phone",
    body: "Capture a photo (plus an optional 3-second sound sample), pick the nearest zone, and submit the incident to your facility team.",
    src: phonePreview,
    width: 1281, height: 2856,
    alt: "Resident phone report capture screen",
    cropClass: "persona-crop-phone",
  },
  {
    name: "Facility Managers",
    icon: Building2,
    title: "Coordinate the response across floors",
    body: "Report incidents, review evidence, configure blocks and teams, and track response deadlines across floors.",
    src: twinPreview,
    width: 1554, height: 981,
    alt: "Live Digital Twin floorplan across facility floors",
    cropClass: "persona-crop-floorplan",
  },
  {
    name: "Technicians",
    icon: Wrench,
    title: "Take an assigned repair into the field",
    body: "Open the work order, check the repair instructions and zone, and acknowledge the job.",
    src: technicianPreview,
    width: 1000, height: 726,
    alt: "Assigned terrace water tank job with the field repair brief and Acknowledge button",
    cropClass: "persona-crop-drawer",
  },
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
      <div className="persona-copy">
        <h3>{persona.title}</h3>
        <p>{persona.body}</p>
      </div>
      <div className="persona-visual">
        <Image src={persona.src} width={persona.width} height={persona.height} className={"persona-img " + persona.cropClass}
          unoptimized={persona.cropClass === "persona-crop-drawer"} sizes="(max-width: 900px) 100vw, 540px" alt={persona.alt}/>
      </div>
    </article>
  </div>;
}

const workflow = [
  {icon: Smartphone, title: "Capture in the field", body: "Take a photo, add an optional sound sample, and mark the location."},
  {icon: BookOpenCheck, title: "Get a checked diagnosis", body: "SiteTwin checks the evidence against your building’s repair procedures and flags uncertain findings for review."},
  {icon: Layers3, title: "Dispatch and track", body: "The right technician is assigned automatically. Follow the repair and its response deadline on a live floorplan."},
];
const telemetry = [
  "Electrical arcing → technician assigned automatically",
  "Terrace tank overflow → SOP-PLUMB-01 cited",
  "HVAC compressor vibration → auto-dispatched",
  "Structural crack → SLA escalated",
];
const domains = [
  {icon: Zap, name: "Electrical & Motor"}, {icon: Droplets, name: "Plumbing & Water"},
  {icon: Fan, name: "HVAC & AC"}, {icon: Building2, name: "Civil & Safety"},
];
const phases = ["Floor 2 · Electrical fault detected", "Technician assigned", "Response deadline started"];
const subscribeOrigin = () => () => {};
const getOrigin = () => window.location.origin;
const getServerOrigin = () => "";

const workOrderSlides = [
  {image: workOrderPreview, alt: "Manager’s work order beside the building floorplan"},
  {image: workOrderEvidencePreview, alt: "Work order with the fault photo, acoustic signature, and diagnosis"},
];

function DesktopPreview() {
  const [selection, setSelection] = useState({slide:0});
  const {slide} = selection;
  useEffect(() => {
    const desktop = window.matchMedia?.("(width > 800px)");
    if (!desktop) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const showOriginalOnMobile = () => { if (!desktop.matches) setSelection({slide:0}); };
    desktop.addEventListener("change", showOriginalOnMobile);
    const timer = window.setInterval(() => {
      if (desktop.matches && !reducedMotion.matches) {
        setSelection(current => ({slide:(current.slide + 1) % workOrderSlides.length}));
      }
    }, 3000);
    return () => {
      desktop.removeEventListener("change", showOriginalOnMobile);
      window.clearInterval(timer);
    };
  }, [selection]);

  return <figure className="preview-desktop">
    <div className="preview-frame">
      <div className="preview-slides" data-slide={slide}>
        {workOrderSlides.map(({image,alt}, index) =>
          <Image key={alt} src={image} width={1554} height={981} sizes="(max-width: 800px) 100vw, 704px"
            alt={alt} aria-hidden={slide !== index}/>)}
      </div>
      <div className="preview-dots" role="group" aria-label="Desktop work order previews">
        {workOrderSlides.map(({alt}, index) =>
          <button key={alt} type="button" aria-label={`Show desktop preview ${index + 1}`}
            aria-pressed={slide === index} onClick={() => setSelection({slide:index})}/>)}
      </div>
    </div>
    <figcaption>2. Checked work order and live floorplan</figcaption>
  </figure>;
}

export function Landing({demoRole}: {demoRole?: Role}) {
  const demo = useDemoEntry(demoRole);
  const pending = <PendingLabel label="Opening demo..."/>;
  const [phase, setPhase] = useState(0);
  const [replay, setReplay] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const origin = useSyncExternalStore(subscribeOrigin, getOrigin, getServerOrigin);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setPhase(current => (current + 1) % phases.length), 3000);
    return () => window.clearInterval(timer);
  }, [replay]);

  function demoAction(id: string, className = "button button-primary") {
    return <button className={className} {...demo.buttonProps(id)}>
      {demo.opening === id ? pending : "Try the demo"}</button>;
  }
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
    setMenuOpen(false);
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

  const navLinks = <>
    <a href="#how-it-works" onClick={scrollToSection}>How it works</a>
    <a href="#preview" onClick={scrollToSection}>Preview</a>
    <a href="#domains" onClick={scrollToSection}>Domains</a>
    <a href="#mobile-app" onClick={scrollToSection}>Mobile app</a>
    <Link href="/judges" onClick={() => setMenuOpen(false)}>For judges</Link>
  </>;

  return <main className="public-shell">
    <header className="public-nav">
      <Wordmark onClick={event => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        cancelAnimationFrame(scrollFrame.current);
        const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        window.scrollTo({top: 0, behavior: reducedMotion ? "instant" : "smooth"});
      }}/>
      <nav aria-label="Page sections">{navLinks}</nav>
      <div className="nav-actions">
        <Link className="button button-ghost" href="/login">Sign In</Link>
        {demoAction("nav")}
        <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <Dialog.Trigger className="public-menu-trigger" aria-label="Open menu">
            <Menu size={18} aria-hidden="true"/>Menu
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="workspace-menu-scrim"/>
            <Dialog.Content className="public-menu-drawer" aria-describedby={undefined}>
              <header>
                <Dialog.Title>Navigation</Dialog.Title>
                <Dialog.Close className="dialog-close" aria-label="Close menu"><X size={20}/></Dialog.Close>
              </header>
              <nav aria-label="Mobile sections">{navLinks}</nav>
              <div className="public-drawer-actions">
                <Link className="button button-outline" href="/login" onClick={() => setMenuOpen(false)}>Sign In</Link>
                {demoAction("drawer")}
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </header>
    {demo.message && <aside className="demo-notice" role="status">{demo.message}</aside>}
    <section className="landing-hero"><div><h1>From field report<br className="hero-break"/> to <em>assigned repair.</em></h1>
      <p>For housing societies, apartment complexes, and campuses. Residents snap a photo of a fault. SiteTwin checks it against your building’s repair procedures and assigns the right technician.</p>
      <div className="button-row">{demoAction("hero")}
        <Link className="button button-outline" href="/register">Create Your Facility Account</Link></div>
      <DemoVideo className="hero-video">
        <Play size={22} fill="currentColor" aria-hidden="true"/>Watch 5-min demo
      </DemoVideo>
    </div>
      <figure className="drawing-panel"><figcaption><BadgeIcon icon={Layers3}/> Live floorplan <small>Section view</small></figcaption>
        <div className="hero-plan"><BuildingDrawing incident={phase === 0}/><span className="drawing-label">DEMO BUILDING</span></div>
        <div className="simulation"><button className="replay-button" type="button" onClick={() => {
          setPhase(0); setReplay(value => value + 1);
        }}>Replay incident</button><span className="incident-toast" key={phase}>{phases[phase]}</span>
        </div></figure>
    </section>
    <div id="how-it-works" className="how-it-works-block" tabIndex={-1}>
      <aside className="telemetry" aria-label="Sample activity from Demo building">
        <span className="ticker-label"><span className="status-dot" aria-hidden="true"/>Sample activity · Demo building</span>
        <div className="ticker-window" tabIndex={0}><div className="ticker-track">{[false, true].map(copy =>
          <ul key={String(copy)} aria-hidden={copy || undefined}>{telemetry.map(event => <li key={event}>{event}</li>)}</ul>)}</div></div>
      </aside>
      <section className="workflow-section" aria-label="How SiteTwin works">
        <div className="workflow-intro">
          <p className="eyebrow">The problem</p>
          <p className="problem-copy">A resident calls about a leak and someone forwards a message—by the next shift nobody knows who picked it up, so SiteTwin gives each fault an owner and keeps its repair history in one place.</p>
          <h2 className="section-heading">How SiteTwin fixes it</h2>
        </div>
        <div className="workflow">{workflow.map(({icon,title,body}, index) =>
          <article key={title}><span className="step-number">{String(index + 1).padStart(2, "0")}</span><BadgeIcon icon={icon}/><h3>{title}</h3><p>{body}</p></article>)}</div>
      </section>
    </div>
    <section id="preview" className="product-preview" tabIndex={-1}><h2>See a fault become a work order</h2>
      <div className="preview-pair">
        <figure className="preview-phone">
          <div className="preview-frame"><Image src={phonePreview} width={1281} height={2856} sizes="220px" alt="Resident report form on a phone"/></div>
          <figcaption>1. Resident captures photo and sound</figcaption>
        </figure>
        <DesktopPreview/>
      </div>
    </section>
    <section id="domains" className="facility-use" tabIndex={-1}><div><h2>Four fault domains,<br/> one facility team</h2>
      <ul className="domain-list">{domains.map(({name,icon}) => <li key={name}><BadgeIcon icon={icon}/>{name}</li>)}</ul></div>
      <PersonaPreview/></section>
    <section id="mobile-app" className="mobile-app-section" tabIndex={-1}>
      <div className="mobile-app-copy">
        <h2>Use it on your phone</h2>
        <p>Scan the QR code to open SiteTwin on mobile, or install the Android package directly.</p>
        <div className="button-row">
          <MobileApp className="button button-outline"/>
          <a className="button button-primary" href={apkUrl}>Download Android APK ({apkVersion})</a>
        </div>
      </div>
      <div className="mobile-app-qr">
        <QRCodeSVG value={mobileAppUrl(origin)} size={148} level="M" marginSize={4} shapeRendering="crispEdges" role="img" title="QR code to open SiteTwin on your phone"/>
      </div>
    </section>
    <footer className="public-footer">
      <div className="footer-brand">
        <Wordmark/>
        <p>Built by SK Faizanuddin</p>
        <a href="mailto:faizanuddinsk56@gmail.com">faizanuddinsk56@gmail.com</a>
        <p className="footer-privacy">Photos auto-purge after 24 hours. We store no raw audio.</p>
      </div>
      <div className="footer-right">
        <div className="footer-groups">
          <div className="footer-group">
            <h3>Product</h3>
            <ul className="footer-links">
              <li><a href="#how-it-works" onClick={scrollToSection}>How it works</a></li>
              <li><a href="#preview" onClick={scrollToSection}>Preview</a></li>
              <li><a href="#domains" onClick={scrollToSection}>Domains</a></li>
              <li><a href="#mobile-app" onClick={scrollToSection}>Mobile app</a></li>
            </ul>
          </div>
          <div className="footer-group">
            <h3>Project</h3>
            <ul className="footer-links">
              <li><Link href="/judges">For judges</Link></li>
              <li><a href={repo}>GitHub repository</a></li>
            </ul>
          </div>
        </div>
        <div className="footer-ctas">
          {demoAction("footer", "button cream-cta")}
          <Link className="footer-account-link" href="/register">Create an account <ArrowRight size={15} aria-hidden="true"/></Link>
        </div>
      </div>
    </footer>
  </main>;
}
