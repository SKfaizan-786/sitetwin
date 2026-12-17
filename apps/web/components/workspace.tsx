"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { SelectField } from "./ui/select-field";
import { BrandMark, takeDemoOrigin } from "./public-controls";

import { Activity, Building2, Camera, CheckCircle2, ClipboardList, MapPinned, Menu, Settings, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { roleLabels, type Role } from "@/lib/contracts";
import { useDemoReports } from "@/lib/demo-reports";
import { Button, PendingLabel } from "./ui/button";
import { Intake, SampleFaultRow, type IntakeHandle } from "./intake";
import { FacilitySetup } from "./facility-setup";
import { Twin } from "./twin";
import { AccountSettings } from "./change-password";
import { MobileApp } from "./mobile-app";
import { TechnicianOrders } from "./orders";
import { MyReports } from "./my-reports";

const technicianTitles: Record<string,string> = {
  electrical_motor: "Electrical Technician", plumbing: "Plumber",
  hvac_ac: "HVAC Technician", civil_safety: "Civil Safety Technician",
};
const demoRoleOrder: Role[] = ["manager", "resident", "guard", "technician"];

export function Workspace({initialRole, available, trades=[], initialTrade, accountTrade, facilitySlug, facilityName = "Demo Building", signedIn = false, userName, userEmail, initialSetup = false, initialView, settings=false, emailVerified = false}: {
  initialRole: Role; trades?:string[]; initialTrade?:string; accountTrade?:string; userName?: string; userEmail?: string; initialSetup?: boolean; available: Role[]; facilitySlug?:string; facilityName?: string; signedIn?: boolean;
  emailVerified?: boolean; initialView?: "intake" | "trace" | "reports"; settings?:boolean;
}) {
  const [role, setRole] = useState(initialRole);
  const [updatedName, setUpdatedName] = useState<string>();
  const displayName = updatedName ?? userName;
  const [trade,setTrade]=useState(initialTrade);
  const router = useRouter();
  const [setupBusy,setSetupBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!menuOpen || !window.matchMedia) return;
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeOnDesktop = () => { if (desktop.matches) setMenuOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [menuOpen]);
  const content = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<"twin"|"intake"|"setup"|"reports"|"trace">(initialSetup ? "setup" : initialView ?? "twin");
  const [target,setTarget]=useState<{incident:string;zone:string} | null>(null);
  const [showVerification, setShowVerification] = useState(emailVerified);
  useEffect(() => {
    if (!showVerification) return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("verified")) {
      url.searchParams.delete("verified");
      window.history.replaceState(null, "", url);
    }
    const timeout = window.setTimeout(() => setShowVerification(false), 8000);
    return () => window.clearTimeout(timeout);
  }, [showVerification]);

  function navigate(next: typeof view) {
    if (settings) {
      router.push(next === "setup" ? "/setup" : next === "twin" ? "/workspace" : "/workspace?view="+next);
      return;
    }
    if (content.current) content.current.scrollTop = 0;
    setMenuOpen(false);
    setShowVerification(false);
    setTarget(null); setView(next);
    window.history.replaceState(null, "", next === "setup" ? "/setup" : next === "twin" ? "/workspace" : "/workspace?view=" + next);
  }
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"switch" | "sign-out" | null>(null);
  async function switchRole(choice: string) {
    const [next,nextTrade]=choice.split(":");
    setPending("switch"); setError("");
    try {
      const reply = await fetch("/api/session", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({role: next,trade:nextTrade}),
      });
      if (!reply.ok) throw new Error("Could not switch demo role.");
      setTrade(nextTrade); setRole(next as Role); navigate("twin");
    } catch (err) { setError(err instanceof Error ? err.message : "Role unavailable."); }
    finally { setPending(null); }
  }
  async function signOut() {
    setPending("sign-out"); setError("");
    try {
      const reply = await fetch("/api/session", {method: "DELETE"});
      if (!reply.ok) throw new Error();
      const destination = takeDemoOrigin();
      if (!signedIn) useDemoReports.getState().clear();
      router.replace(signedIn ? "/" : destination);
      router.refresh();
    } catch {
      setError("Could not sign out.");
      setPending(null);
    }
  }
  const twin = !settings && role === "manager" && (view === "twin" || view === "trace");
  const intakeRef = useRef<IntakeHandle>(null);
  const [sampleState, setSampleState] = useState({visible: true, disabled: false});
  const reporter = role === "resident" || role === "guard";
  const reports = reporter && view === "reports";
  const intake = (reporter && !reports && !settings) || (role === "manager" && view === "intake");
  const accountControls = <>
      {role && <div className="site-label"><span className="site-icon"><MapPinned size={17}/></span><span>{facilityName}<small>Facility workspace</small></span></div>}
      {signedIn && <div className="account-profile"><strong>{displayName}</strong><small>{role === "technician" && accountTrade ? technicianTitles[accountTrade] : roleLabels[role]}</small></div>}
      {available.length > 0 && <label className="role-switch"><ShieldCheck size={17}/> Demo role
        <SelectField label="Demo role" disabled={pending !== null} value={role==="technician" && trade ? role+":"+trade : role} onValueChange={(value) => void switchRole(value)}>
          {!role && <option value="" disabled>Choose a role</option>}
          {demoRoleOrder.filter(item=>available.includes(item) && (item!=="technician" || !trades.length || (role==="technician" && !trade))).map((item) => <option key={item} value={item}>{roleLabels[item]}</option>)}
          {trades.map(t=><option key={t} value={"technician:"+t}>Technician · {t}</option>)}
        </SelectField>
      </label>}
      <footer className="account-actions"><MobileApp sidebar/>{signedIn && <button type="button" className="settings-link" aria-current={settings ? "page" : undefined}
        onClick={()=>{setMenuOpen(false);if(!settings) router.push("/settings");}}>
        <Settings size={17} aria-hidden="true"/>Account settings
      </button>}
      {role && <Button className="sign-out" variant="ghost" onClick={() => void signOut()} disabled={pending !== null} aria-busy={pending === "sign-out"}>
        {pending === "sign-out" ? <PendingLabel label="Signing out..."/> : "Sign out"}
      </Button>}</footer>
  </>;
  const tabs = [
    {view: "twin", label: "Digital Twin", icon: Activity, allowed: role === "manager", active: twin},
    {view: "intake", label: "Report Incident", short: "Report", icon: Camera, allowed: reporter || role === "manager", active: intake},
    {view: "reports", label: "My Reports", icon: ClipboardList, allowed: reporter, active: reports},
    {view: "setup", label: "Facility Setup", short: "Setup", icon: Building2, allowed: signedIn && role === "manager", active: view === "setup"},
    {view: "twin", label: "My Assigned Jobs", short: "My Jobs", icon: ClipboardList, allowed: role === "technician", active: !settings},
  ] as const;

  return <div className="workspace">
    <aside className="sidebar">
      <div className="workspace-brand-bar">
        {!signedIn && role
          ? <button type="button" className="brand brand-exit" onClick={() => void signOut()} disabled={pending !== null} aria-label="SiteTwin — exit demo">
              <BrandMark size={42}/><span>SiteTwin<small>Facility operations</small></span>
            </button>
          : <div className="brand"><BrandMark size={42}/><span>SiteTwin<small>Facility operations</small></span></div>}
        <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <Dialog.Trigger className="workspace-menu-trigger"><Menu size={18}/>Menu</Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="workspace-menu-scrim"/>
            <Dialog.Content className="workspace-menu" aria-describedby={undefined}>
              <header><Dialog.Title>Menu</Dialog.Title>
                <Dialog.Close className="dialog-close" aria-label="Close menu"><X size={20}/></Dialog.Close></header>
              {accountControls}
              {error && <p role="alert" className="error">{error}</p>}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
      <nav aria-label="Workspace navigation">
        {tabs.filter(tab => tab.allowed).map(tab => <button key={tab.label} aria-label={tab.label}
          aria-current={tab.active ? "page" : undefined} onClick={() => navigate(tab.view)}>
          <tab.icon size={18}/>{"short" in tab
            ? <><span className="nav-long">{tab.label}</span><span className="nav-short">{tab.short}</span></>
            : tab.label}
        </button>)}
      </nav>
      <div className="sidebar-account">{accountControls}</div>
    </aside>
    <main className={intake ? "report-main" : !settings && role === "technician" ? "jobs-main" : undefined}>
      <header className="page-header"><div>
        {role && <div className="breadcrumb">{facilityName} <span>/</span> {settings ? "Account settings" : view === "setup" ? "Facility Setup" : twin ? "Digital Twin" : intake ? "Report Incident" : reports ? "My Reports" : "My Assigned Jobs"}</div>}
        <h1>{settings ? "Account settings" : view === "setup" ? "Facility Setup" : twin ? "Digital Twin" : intake ? "Report an Incident" : reports ? "My Reports" : role === "technician" ? "My Assigned Jobs" : "SiteTwin Workspace"}</h1>
        <p>{settings ? "Review your profile and manage your account security." : view === "setup" ? "Configure your locations and shared maintenance team." : twin ? "Monitor facility conditions and act on live incidents." : intake ? "Capture evidence and tag the location to begin triage." : reports ? "Track the incidents you submitted." :
          role === "technician" ? (signedIn ? [displayName,accountTrade?.replaceAll("_"," ")].filter(Boolean).join(" · ") : trade ? "Demo "+trade+" Technician · "+trade : "Review your assigned jobs.") : "Sign in to access your facility."}</p>
      </div>
      {view==="setup" && signedIn && role==="manager" && <Button variant="outline" disabled={setupBusy} onClick={()=>navigate("twin")}><MapPinned size={17}/>View Digital Twin</Button>}
      {(twin || reports) && <Button variant="outline" onClick={() => {
        if (reports) intakeRef.current?.startNew();
        navigate("intake");
      }}><Camera size={17}/>Report incident</Button>}
      </header>
      {!signedIn && role && <aside className="demo-notice">
        <p>Demo activity and jobs are shared across visitors.{reporter && " My Reports shows what you submitted in this browser tab until you sign out."}</p>
        {intake && sampleState.visible && <SampleFaultRow disabled={sampleState.disabled} onSelect={(slug) => intakeRef.current?.loadSample(slug)}/>}
      </aside>}
      {error && !menuOpen && <p role="alert" className="error">{error}</p>}
      <div className="workspace-content" ref={content}>
        {settings && signedIn && <AccountSettings manager={role==="manager"} onTransferred={()=>{router.replace("/login?transferred=1");router.refresh();}} name={displayName} onNameChanged={setUpdatedName} email={userEmail} role={role === "technician" && accountTrade ? technicianTitles[accountTrade] ?? roleLabels[role] : roleLabels[role]} facility={facilityName} onDeleted={()=>{router.replace("/");router.refresh();}}/>}
        {twin && <Twin target={target} openLatestTrace={view === "trace"} onSetup={()=>navigate("setup")} facilityName={facilityName} demo={!signedIn}/>}
        {view === "setup" && showVerification && <p className="verification-banner" role="status">
          <CheckCircle2 size={19} aria-hidden="true"/>Email verified! Add your first building zone below to activate your Digital Twin.
        </p>}
        {view==="setup" && role==="manager" && signedIn && <FacilitySetup slug={facilitySlug} onBusyChange={setSetupBusy}/>}
        {!settings && (reporter || intake) && <div hidden={reports}><Intake
          key={role}
          ref={intakeRef}
          onViewReports={reporter ? () => navigate("reports") : undefined}
          demo={!signedIn}
          onSubmitted={reporter && !signedIn ? (id, zone) => useDemoReports.getState().remember(role, id, zone) : undefined}
          onConfigure={signedIn && role === "manager" ? () => navigate("setup") : undefined}
          onViewTwin={role === "manager" ? (incident, zone) => {navigate("twin"); setTarget({incident, zone});} : undefined}
          onSampleStateChange={!signedIn ? setSampleState : undefined}
        /></div>}
        {reports && <MyReports demoRole={signedIn ? undefined : role}/>}
        {!settings && role === "technician" && <TechnicianOrders specialty={signedIn ? accountTrade : trade} key={trade}/>}
      </div>
    </main>
  </div>;
}
