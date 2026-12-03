"use client";

import { SelectField } from "./ui/select-field";

import { Activity, Building2, Camera, ClipboardList, MapPinned, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { roleLabels, type Role } from "@/lib/contracts";
import { Button } from "./ui/button";
import { Intake } from "./intake";
import { FacilitySetup } from "./facility-setup";
import { Twin } from "./twin";
import { ChangePassword } from "./change-password";
import { TechnicianOrders } from "./orders";

const technicianTitles: Record<string,string> = {
  electrical_motor: "Electrical Technician", plumbing: "Plumber",
  hvac_ac: "HVAC Technician", civil_safety: "Civil Safety Technician",
};

export function Workspace({initialRole, available, trades=[], initialTrade, accountTrade, facilitySlug, facilityName = "Demo Building", signedIn = false, userName, initialSetup = false}: {
  initialRole: Role; trades?:string[]; initialTrade?:string; accountTrade?:string; userName?: string; initialSetup?: boolean; available: Role[]; facilitySlug?:string; facilityName?: string; signedIn?: boolean;
}) {
  const [role, setRole] = useState(initialRole);
  const [trade,setTrade]=useState(initialTrade);
  const router = useRouter();
  const [view, setView] = useState<"twin"|"intake"|"setup">(initialSetup ? "setup" : "twin");
  const [target,setTarget]=useState<{incident:string;zone:string} | null>(null);
  function navigate(next: typeof view) {
    setTarget(null); setView(next);
    window.history.replaceState(null, "", next === "setup" ? "/setup" : "/workspace");
  }
  const [error, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);
  async function switchRole(choice: string) {
    const [next,nextTrade]=choice.split(":");
    setSwitching(true); setError("");
    try {
      const reply = await fetch("/api/session", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({role: next,trade:nextTrade}),
      });
      if (!reply.ok) throw new Error("Could not switch demo role.");
      setTrade(nextTrade); setRole(next as Role); navigate("twin");
    } catch (err) { setError(err instanceof Error ? err.message : "Role unavailable."); }
    finally { setSwitching(false); }
  }
  async function signOut() {
    setSwitching(true); setError("");
    try {
      const reply = await fetch("/api/session", {method: "DELETE"});
      if (!reply.ok) throw new Error();
      router.replace("/");
      router.refresh();
    } catch { setError("Could not sign out."); }
    finally { setSwitching(false); }
  }
  const twin = role === "manager" && view === "twin";
  const intake = role === "resident" || role === "guard" || (role === "manager" && view === "intake");
  return <div className="workspace">
    <aside className="sidebar">
      <div className="brand"><div className="brand-symbol"><Building2 size={23}/></div><span>SiteTwin<small>Facility operations</small></span></div>
      {role && <div className="site-label"><span className="site-icon"><MapPinned size={17}/></span><span>{facilityName}<small>Facility workspace</small></span></div>}
      {signedIn && <div className="account-profile"><strong>{userName}</strong><small>{role === "technician" && accountTrade ? technicianTitles[accountTrade] : roleLabels[role]}</small></div>}
      <nav aria-label="Workspace navigation">
        {role === "manager" && <>
          <button aria-current={twin ? "page" : undefined} onClick={() => navigate("twin")}><Activity size={18}/>Digital Twin</button>
          <button aria-current={intake ? "page" : undefined} onClick={() => navigate("intake")}><Camera size={18}/>Report Incident</button>
          {signedIn && <button aria-current={view==="setup"?"page":undefined} onClick={()=>navigate("setup")}><Building2 size={18}/>Facility Setup</button>}
        </>}
        {(role === "resident" || role === "guard") && <span aria-current="page"><Camera size={18}/>Report Incident</span>}
        {role === "technician" && <span aria-current="page"><ClipboardList size={18}/>My Assigned Jobs</span>}
      </nav>
      {available.length > 0 && <label className="role-switch"><ShieldCheck size={17}/> Demo role
        <SelectField label="Demo role" disabled={switching} value={role==="technician" && trade ? role+":"+trade : role} onValueChange={(value) => void switchRole(value as Role)}>
          {!role && <option value="" disabled>Choose a role</option>}
          {available.filter(item=>item!=="technician" || !trades.length || (role==="technician" && !trade)).map((item) => <option key={item} value={item}>{roleLabels[item]}</option>)}
          {trades.map(t=><option key={t} value={"technician:"+t}>Technician · {t}</option>)}
        </SelectField>
      </label>}
      <footer className="account-actions">{signedIn && <ChangePassword/>}
      {role && <Button className="sign-out" variant="ghost" onClick={() => void signOut()} disabled={switching}>Sign out</Button>}</footer>
    </aside>
    <main>
      <header className="page-header"><div>
        {role && <div className="breadcrumb">{facilityName} <span>/</span> {view === "setup" ? "Facility Setup" : twin ? "Digital Twin" : intake ? "Report Incident" : "My Assigned Jobs"}</div>}
        <h1>{view === "setup" ? "Facility Setup" : twin ? "Digital Twin" : intake ? "Report an Incident" : role === "technician" ? "My Assigned Jobs" : "SiteTwin Workspace"}</h1>
        <p>{view === "setup" ? "Configure your locations and shared maintenance team." : twin ? "Monitor facility conditions and act on live incidents." : intake ? "Capture evidence and tag the location to begin triage." :
          role === "technician" ? (signedIn ? [userName,accountTrade?.replaceAll("_"," ")].filter(Boolean).join(" · ") : trade ? "Demo "+trade+" Technician · "+trade : "Review your assigned jobs.") : "Sign in to access your facility."}</p>
      </div>
      {twin && <Button variant="outline" onClick={() => navigate("intake")}><Camera size={17}/>Report incident</Button>}
      </header>
      {error && <p role="alert" className="error">{error}</p>}
      {twin && <Twin target={target} onSetup={()=>navigate("setup")} facilityName={facilityName} demo={!signedIn}/>}
      {view==="setup" && role==="manager" && signedIn && <FacilitySetup slug={facilitySlug} onTwin={()=>navigate("twin")}/>}
      {intake && <Intake onViewTwin={role==="manager" ? (incident,zone)=>{navigate("twin");setTarget({incident,zone});} : undefined} key={role} demo={!signedIn}/>}
      {role === "technician" && <TechnicianOrders specialty={signedIn ? accountTrade : trade} key={trade}/>}
    </main>
  </div>;
}
